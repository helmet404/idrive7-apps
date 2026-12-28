/*
 * mgu-pcm - sound for the Movies app (apps/movies): 16-bit PCM from a pipe or a socket to the head
 * unit's ALSA device, with the playback position reported back so the app can keep the picture
 * in step with what is heard.
 *
 * libasound is the head unit's own (libasound.so.2, opened with dlopen at run time): its plugins
 * (the SmartX sound bar's "smartx" PCMs) come with it, and this program needs no ALSA headers or
 * libraries to build. Built against glibc 2.27 (Ubuntu 18.04), like the GPU renderer.
 *
 *   mgu-pcm probe DEVICE RATE CHANNELS
 *       opens the device and closes it again: "ok" or "err <text>" on stdout (exit 0 / 2)
 *
 *   mgu-pcm play DEVICE RATE CHANNELS [OUT_CHANNELS [BUFFER_MS]]
 *       interleaved S16LE PCM of CHANNELS channels on stdin -> DEVICE, which gets OUT_CHANNELS
 *       (more than CHANNELS: the stereo pair copied to every pair, as an 8-channel SmartX sink
 *       plays only one of them). Lines on stdout:
 *         open RATE OUT_CHANNELS BUFFER_FRAMES PERIOD_FRAMES   the device is open
 *         pos FRAMES     frames heard so far (written minus the device's delay), every 50 ms
 *         end            stdin ended and everything was played
 *         err TEXT       it failed (exit 2: could not open, 3: the device stopped taking sound)
 *
 *   mgu-pcm serve SOCKET [USER [GROUPS]]
 *       a system service (started as root, see deploy/movies-audio/): listens on the Unix socket
 *       SOCKET (mode 0666), then runs as USER (default nobody) with the supplementary GROUPS
 *       (default mgu_alsa,audio: those that may open the SmartX PCMs). A client sends one line
 *       "play DEVICE RATE CHANNELS OUT_CHANNELS BUFFER_MS\n" (or "probe ..."), then PCM; the lines
 *       above come back on the socket. DEVICE is a SmartX sink by its name ("plug:smartx:NAME") or
 *       "default", nothing else: any program on the unit can connect, and ALSA's device names can
 *       carry settings of their own, one that runs a command among them. A new client takes over from
 *       the one playing; a client that closes its socket is not played on. It never
 *       exits on its own: on this head unit a service that stops can reboot the unit.
 *
 * MIT licence, as this repository.
 */
#define _GNU_SOURCE
#include <dlfcn.h>
#include <errno.h>
#include <fcntl.h>
#include <grp.h>
#include <poll.h>
#include <pwd.h>
#include <signal.h>
#include <stdarg.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/socket.h>
#include <sys/stat.h>
#include <sys/time.h>
#include <sys/types.h>
#include <sys/un.h>
#include <time.h>
#include <unistd.h>

/* ---------- the part of ALSA's API used, opened at run time ---------- */
typedef struct snd_pcm snd_pcm_t;
typedef long snd_pcm_sframes_t;
typedef unsigned long snd_pcm_uframes_t;
#define SND_PCM_STREAM_PLAYBACK 0
#define SND_PCM_NONBLOCK 1
#define SND_PCM_FORMAT_S16_LE 2
#define SND_PCM_ACCESS_RW_INTERLEAVED 3

static struct {
    void *lib;
    int (*open)(snd_pcm_t **, const char *, int, int);
    int (*set_params)(snd_pcm_t *, int, int, unsigned, unsigned, int, unsigned);
    int (*get_params)(snd_pcm_t *, snd_pcm_uframes_t *, snd_pcm_uframes_t *);
    snd_pcm_sframes_t (*writei)(snd_pcm_t *, const void *, snd_pcm_uframes_t);
    int (*recover)(snd_pcm_t *, int, int);
    int (*delay)(snd_pcm_t *, snd_pcm_sframes_t *);
    int (*drop)(snd_pcm_t *);
    int (*close)(snd_pcm_t *);
    const char *(*strerror)(int);
} A;

static const char *load_alsa(void) {
    if (A.lib) return NULL;
    const char *names[] = { "libasound.so.2", "/usr/lib/libasound.so.2", "/usr/lib64/libasound.so.2", "/lib/libasound.so.2", NULL };
    for (int i = 0; names[i] && !A.lib; i++) A.lib = dlopen(names[i], RTLD_NOW | RTLD_GLOBAL);
    if (!A.lib) return dlerror();
#define SYM(f, n) if (!(*(void **)&A.f = dlsym(A.lib, n))) return "libasound lacks " n
    SYM(open, "snd_pcm_open"); SYM(set_params, "snd_pcm_set_params"); SYM(get_params, "snd_pcm_get_params");
    SYM(writei, "snd_pcm_writei"); SYM(recover, "snd_pcm_recover"); SYM(delay, "snd_pcm_delay");
    SYM(drop, "snd_pcm_drop"); SYM(close, "snd_pcm_close"); SYM(strerror, "snd_strerror");
#undef SYM
    return NULL;
}

/* ---------- small helpers ---------- */
static double now_s(void) { struct timespec t; clock_gettime(CLOCK_MONOTONIC, &t); return t.tv_sec + t.tv_nsec / 1e9; }

static int out_fd = 1;
static void say(const char *fmt, ...) {
    char line[512];
    va_list ap; va_start(ap, fmt);
    int n = vsnprintf(line, sizeof line - 1, fmt, ap);
    va_end(ap);
    if (n < 0) return;
    if (n > (int)sizeof line - 2) n = sizeof line - 2;
    line[n++] = '\n';
    for (int off = 0; off < n;) {
        ssize_t w = write(out_fd, line + off, n - off);
        if (w < 0 && errno == EINTR) continue;
        if (w <= 0) return;                 /* the app went: its pipe or socket is closed */
        off += w;
    }
}
static void logf_(const char *fmt, ...) {
    va_list ap; va_start(ap, fmt);
    fprintf(stderr, "mgu-pcm: "); vfprintf(stderr, fmt, ap); fprintf(stderr, "\n");
    va_end(ap);
}

typedef struct { const char *dev; unsigned rate, ch, outch, buf_ms; } Params;

static int open_pcm(const Params *p, snd_pcm_t **pcm, snd_pcm_uframes_t *bufsz, snd_pcm_uframes_t *persz) {
    const char *e = load_alsa();
    if (e) { say("err %s", e); return -1; }
    int r = A.open(pcm, p->dev, SND_PCM_STREAM_PLAYBACK, SND_PCM_NONBLOCK);
    if (r < 0) { say("err open %s: %s", p->dev, A.strerror(r)); return -1; }
    r = A.set_params(*pcm, SND_PCM_FORMAT_S16_LE, SND_PCM_ACCESS_RW_INTERLEAVED, p->outch, p->rate, 1, p->buf_ms * 1000);
    if (r < 0) { say("err params %s (%u Hz, %u ch): %s", p->dev, p->rate, p->outch, A.strerror(r)); A.close(*pcm); return -1; }
    *bufsz = 0; *persz = 0;
    A.get_params(*pcm, bufsz, persz);
    return 0;
}

/*
 * PCM from in (interleaved S16LE, p->ch channels) to the device until in ends, the device stops taking
 * sound, or (serving) a new client waits on listen_fd or this one has gone. Returns 0 at the end of the input, 3 when
 * the device stalled or failed, 4 when a new client came, 5 when the client went.
 */
static int play(const Params *p, int in, int listen_fd) {
    snd_pcm_t *pcm;
    snd_pcm_uframes_t bufsz, persz;
    if (open_pcm(p, &pcm, &bufsz, &persz) < 0) return 2;
    say("open %u %u %lu %lu", p->rate, p->outch, (unsigned long)bufsz, (unsigned long)persz);
    const unsigned inframe = p->ch * 2, outframe = p->outch * 2;
    enum { CAP = 1 << 16 };
    static uint8_t inbuf[CAP], outbuf[CAP * 4];
    size_t have = 0;                       /* bytes of input waiting */
    unsigned long long written = 0;        /* frames handed to the device */
    int eof = 0, rc = 0;
    double last_pos = 0, last_progress = now_s();
    long long last_reported = -1;
    for (;;) {
        /* read what fits */
        struct pollfd fds[2]; int nf = 0;
        const int serving = listen_fd >= 0;
        if (serving || (!eof && have < CAP)) { fds[nf].fd = in; fds[nf].events = !eof && have < CAP ? POLLIN : 0; nf++; }
        if (listen_fd >= 0) { fds[nf].fd = listen_fd; fds[nf].events = POLLIN; nf++; }
        size_t frames = have / inframe;
        int wait_ms = frames ? 0 : 20;
        if (nf && poll(fds, nf, wait_ms) > 0) {
            for (int i = 0; i < nf; i++) {
                if (fds[i].fd == listen_fd && (fds[i].revents & POLLIN)) { rc = 4; goto out; }
                /* the client closed its socket (a pause, a seek): what it sent before is not wanted any more */
                if (serving && fds[i].fd == in && (fds[i].revents & (POLLHUP | POLLERR))) { rc = 5; goto out; }
                if (fds[i].fd == in && !eof && have < CAP && (fds[i].revents & (POLLIN | POLLHUP | POLLERR))) {
                    ssize_t r = read(in, inbuf + have, CAP - have);
                    if (r > 0) have += r;
                    else if (r == 0 || (errno != EINTR && errno != EAGAIN)) eof = 1;
                }
            }
            frames = have / inframe;
        } else if (!nf && !frames) usleep(10000);     /* (input ended: waiting for the device to play the rest) */
        if (frames > sizeof outbuf / outframe) frames = sizeof outbuf / outframe;
        if (!frames && !eof) last_progress = now_s();       /* nothing to play: the device is not what is late */
        /* write as much as the device takes */
        if (frames) {
            const uint8_t *src = inbuf;
            if (p->outch != p->ch) {
                /* every output pair gets the input's pair (stereo in; a mono input goes to both sides) */
                for (size_t f = 0; f < frames; f++) {
                    const int16_t *s = (const int16_t *)(inbuf + f * inframe);
                    int16_t *d = (int16_t *)(outbuf + f * outframe);
                    for (unsigned c = 0; c < p->outch; c++) d[c] = s[p->ch == 1 ? 0 : c % 2];
                }
                src = outbuf;
            }
            snd_pcm_sframes_t n = A.writei(pcm, src, frames);
            if (n == -EAGAIN) {
                usleep(4000);
            } else if (n < 0) {
                if (A.recover(pcm, (int)n, 1) < 0) { say("err write: %s", A.strerror((int)n)); rc = 3; goto out; }
            } else if (n > 0) {
                written += n;
                last_progress = now_s();
                size_t used = n * inframe;
                memmove(inbuf, inbuf + used, have - used);
                have -= used;
            }
        }
        /* where the sound is */
        double t = now_s();
        if (t - last_pos >= 0.05) {
            last_pos = t;
            snd_pcm_sframes_t d = 0;
            if (A.delay(pcm, &d) < 0 || d < 0) d = 0;
            long long heard = (long long)written - d;
            if (heard < 0) heard = 0;
            if (heard != last_reported) { say("pos %lld", heard); last_reported = heard; }
            /* end of the input: done once the device has played it all (or after its buffer's time) */
            if (eof && have < inframe && (d == 0 || t - last_progress > 1.0 + p->buf_ms / 1000.0)) { say("end"); rc = 0; goto out; }
        }
        /* sound to play and the device takes none for 3 s: it stalls (no audio route for this source) */
        if (frames && t - last_progress > 3.0) { say("err stalled: the device takes no sound"); rc = 3; goto out; }
    }
out:
    A.drop(pcm);
    A.close(pcm);
    return rc;
}

static int parse(int argc, char **argv, Params *p) {
    if (argc < 3) return -1;
    p->dev = argv[0];
    p->rate = (unsigned)atoi(argv[1]);
    p->ch = (unsigned)atoi(argv[2]);
    p->outch = argc > 3 ? (unsigned)atoi(argv[3]) : p->ch;
    p->buf_ms = argc > 4 ? (unsigned)atoi(argv[4]) : 120;
    if (p->rate < 8000 || p->rate > 192000 || p->ch < 1 || p->ch > 2 || p->outch < p->ch || p->outch > 16 || p->buf_ms < 20 || p->buf_ms > 2000) return -1;
    return 0;
}

static int probe(const Params *p) {
    snd_pcm_t *pcm; snd_pcm_uframes_t b, q;
    if (open_pcm(p, &pcm, &b, &q) < 0) return 2;
    A.close(pcm);
    say("ok");
    return 0;
}

/* ---------- the service ---------- */
static int gid_of(const char *name) {
    struct group *g = getgrnam(name);
    if (g) return (int)g->gr_gid;
    /* no NSS: read /etc/group ourselves */
    FILE *f = fopen("/etc/group", "r");
    if (!f) return -1;
    char line[1024]; int gid = -1; size_t n = strlen(name);
    while (fgets(line, sizeof line, f)) {
        if (!strncmp(line, name, n) && line[n] == ':') {
            char *c = strchr(line + n + 1, ':');
            if (c) gid = atoi(c + 1);
            break;
        }
    }
    fclose(f);
    return gid;
}

static void drop_to(const char *user, const char *groups) {
    struct passwd *pw = getpwnam(user);
    uid_t uid = pw ? pw->pw_uid : 65534;
    gid_t gid = pw ? pw->pw_gid : 65534;
    if (!pw && strcmp(user, "nobody")) { logf_("no user %s: staying root", user); return; }
    gid_t list[16]; int n = 0;
    char buf[256]; snprintf(buf, sizeof buf, "%s", groups);
    for (char *s = strtok(buf, ","); s && n < 16; s = strtok(NULL, ",")) {
        int g = gid_of(s);
        if (g >= 0) list[n++] = (gid_t)g; else logf_("no group %s", s);
    }
    if (setgroups(n, list) < 0 || setgid(gid) < 0 || setuid(uid) < 0) { logf_("dropping to %s failed: %s - staying root", user, strerror(errno)); return; }
    logf_("running as %s (uid %d) with %d groups (%s)", user, (int)uid, n, groups);
}

/* A device a client may name: the SmartX sinks and ALSA's default. Never settings ("{", "=", ",", quotes). */
static int allowed(const char *dev) {
    static const char pre[] = "plug:smartx:";
    if (!strcmp(dev, "default")) return 1;
    if (strncmp(dev, pre, sizeof pre - 1)) return 0;
    dev += sizeof pre - 1;
    return *dev && strspn(dev, "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789_") == strlen(dev);
}

static int read_line(int fd, char *line, size_t cap) {
    size_t n = 0;
    double t0 = now_s();
    while (n + 1 < cap) {
        struct pollfd pf = { fd, POLLIN, 0 };
        if (now_s() - t0 > 5) return -1;
        if (poll(&pf, 1, 500) <= 0) continue;
        char c; ssize_t r = read(fd, &c, 1);
        if (r <= 0) return -1;
        if (c == '\n') break;
        line[n++] = c;
    }
    line[n] = 0;
    return (int)n;
}

static void serve(const char *path, const char *user, const char *groups) {
    signal(SIGPIPE, SIG_IGN);
    int ls = -1;
    for (;;) {
        if (ls < 0) {
            ls = socket(AF_UNIX, SOCK_STREAM | SOCK_CLOEXEC, 0);
            struct sockaddr_un sa; memset(&sa, 0, sizeof sa); sa.sun_family = AF_UNIX;
            snprintf(sa.sun_path, sizeof sa.sun_path, "%s", path);
            char dir[sizeof sa.sun_path]; snprintf(dir, sizeof dir, "%s", path);
            char *slash = strrchr(dir, '/');
            if (slash && slash != dir) { *slash = 0; mkdir(dir, 0755); chmod(dir, 0755); }
            unlink(path);
            if (ls < 0 || bind(ls, (struct sockaddr *)&sa, sizeof sa) < 0 || listen(ls, 4) < 0) {
                logf_("cannot listen on %s: %s (again in 10 s)", path, strerror(errno));
                if (ls >= 0) close(ls);
                ls = -1; sleep(10); continue;
            }
            chmod(path, 0666);
            logf_("listening on %s", path);
            if (getuid() == 0) drop_to(user, groups);
        }
        int c = accept4(ls, NULL, NULL, SOCK_CLOEXEC);
        while (c >= 0) {
            char line[512];
            struct timeval tv = { 1, 0 };
            setsockopt(c, SOL_SOCKET, SO_SNDTIMEO, &tv, sizeof tv);      /* a client that never reads holds no one up */
            out_fd = c;
            int next = -1;
            if (read_line(c, line, sizeof line) > 0) {
                char *argv[8]; int argc = 0;
                for (char *s = strtok(line, " "); s && argc < 8; s = strtok(NULL, " ")) argv[argc++] = s;
                Params p;
                const int ok = argc >= 1 && !parse(argc - 1, argv + 1, &p) && allowed(p.dev);
                if (ok && !strcmp(argv[0], "probe")) probe(&p);
                else if (ok && !strcmp(argv[0], "play")) {
                    logf_("playing to %s, %u Hz, %u -> %u ch", p.dev, p.rate, p.ch, p.outch);
                    if (play(&p, c, ls) == 4) next = accept4(ls, NULL, NULL, SOCK_CLOEXEC);
                } else say("err bad request");
            }
            close(c);
            out_fd = 1;
            c = next;
        }
    }
}

int main(int argc, char **argv) {
    signal(SIGPIPE, SIG_IGN);
    Params p;
    if (argc >= 2 && !strcmp(argv[1], "serve") && argc >= 3) {
        serve(argv[2], argc > 3 ? argv[3] : "nobody", argc > 4 ? argv[4] : "mgu_alsa,audio");
        return 0;
    }
    if (argc >= 2 && !strcmp(argv[1], "probe") && !parse(argc - 2, argv + 2, &p)) return probe(&p);
    if (argc >= 2 && !strcmp(argv[1], "play") && !parse(argc - 2, argv + 2, &p)) {
        int fl = fcntl(0, F_GETFL);
        if (fl >= 0) fcntl(0, F_SETFL, fl | O_NONBLOCK);
        return play(&p, 0, -1);
    }
    fprintf(stderr, "usage: mgu-pcm probe|play DEVICE RATE CHANNELS [OUT_CHANNELS [BUFFER_MS]]\n"
                    "       mgu-pcm serve SOCKET [USER [GROUPS]]\n");
    return 1;
}
