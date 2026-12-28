'use strict';
/**
 * player.js - plays a film with FFmpeg into the renderer's frame file, its sound to the speakers.
 *
 * Two ffmpeg processes per stretch played, both started at the same place (-ss before -i: they seek to the key
 * frame before it and decode up to it, so both begin exactly there):
 *
 *   picture  the video stream scaled to the frame size (square pixels, the film's aspect kept), deinterlaced when
 *            the film is, at a constant rate (frame k is at start + k / fps), raw I420 on stdout. Frames wait in a
 *            short queue (the decoder is held back while it is full) and go to the frame file when their time comes.
 *   sound    the chosen audio stream as 48 kHz 16-bit stereo on stdout, at the app's volume to mgu-pcm (audio.js).
 *
 * The clock is the sound: how much of it the speakers played (mgu-pcm's "pos"), since the start, plus the picture
 * shift setting. Without sound (none in the film, sound off, or no way to the speakers) the clock is the wall
 * clock. The sound starts once the first picture is there, so both begin together after a seek.
 * Speed (opts().speed, 1: as filmed): the sound decoder stretches the sound with its pitch kept (atempo), and the clock
 * runs through the film that much faster or slower; the picture follows the clock. Over 1 it brings fewer of the film's
 * frames, so no more of them a second go to the screen than the frame rate setting allows.
 * Pause and seek stop both processes; playing again starts new ones at the place. While paused a seek decodes
 * the one frame there, so the picture follows.
 *
 * Text subtitles: a .srt beside the film (read at once), or a text stream of the film (SubRip from the picture's
 * process, a third pipe: they come as the picture is decoded).
 *
 *   const p = new Player({ bin, log, frames, audio, opts })
 *   p.open(file, pos)   p.play()   p.pause()   p.toggle()   p.seek(t)   p.stop()
 *   p.clock()           p.state   p.info   p.subtitle()   p.on('change' | 'ended' | 'progress')
 */
const fs = require('fs');
const path = require('path');
const { spawn, execFile } = require('child_process');
const { StringDecoder } = require('string_decoder');
const EventEmitter = require('events');
const { RATE, CH } = require('./audio');
const { SrtParser, parseFile, at, sidecars } = require('./subs');

const TEXT_SUBS = new Set(['subrip', 'srt', 'ass', 'ssa', 'mov_text', 'webvtt', 'text']);
const QUEUE_BYTES = 24 * 1024 * 1024;      // decoded frames waiting at most (memory)
const AUDIO_WAIT_MS = 2500;                 // the sound waits this long (twice) for the picture, then goes alone
const SOUND_WAIT_MS = 7000;                 // the picture waits this long for the sound (the car gives the speakers first)
const SOUND_AGAIN_MS = 10000;               // no way to the speakers: tried again at the next start after this
const SHORT = 30;                           // a film that stops this long (s) before its end: is the stick still there?
const KEY_UNKNOWN = 3.5, KEY_MAX = 8;       // seconds between key frames where they cannot be measured; the longest way back
const RAW = /^(h264|hevc|obu)$/;            // bare streams without times: FFmpeg cannot seek in them, it decodes up to the place
const IO_ERROR = /Input\/output error|No such device|No such file|Transport endpoint|Stale file/i;

/** Milliseconds that only go forward (the head unit's own clock is set while it runs, by GPS or the phone). */
const ms = () => { const h = process.hrtime(); return h[0] * 1e3 + h[1] / 1e6; };

/* ---------------- the binaries ---------------- */

/**
 * The folder ffmpeg, ffprobe and mgu-pcm run from. The app's installer leaves its files without the right to run
 * them, so the bundled ones (bin/ of the app) are copied to the app's data folder and made executable there; when
 * that folder may not run programs, a folder in /tmp. MOVIES_BIN (a PC) names a folder of one's own; without any,
 * the ffmpeg on the PATH (a PC, the emulator).
 */
async function prepareBins(appDir, dataDir, log) {
    if (process.env.MOVIES_BIN) return { dir: process.env.MOVIES_BIN, how: 'MOVIES_BIN' };
    const src = path.join(appDir, 'bin');
    const names = ['ffmpeg', 'ffprobe', 'mgu-pcm'];
    const places = [path.join(dataDir, 'bin'), '/tmp/movies-bin-' + (process.getuid ? process.getuid() : 0)];
    if (fs.existsSync(path.join(src, 'ffmpeg'))) {
        for (const dir of places) {
            try { fs.mkdirSync(dir, 0o755); } catch (e) { if (e.code !== 'EEXIST') continue; }
            try {
                for (const n of names) {
                    const a = path.join(src, n), b = path.join(dir, n);
                    if (!fs.existsSync(a)) continue;
                    const sa = fs.statSync(a);
                    let sb = null;
                    try { sb = fs.statSync(b); } catch (e) { /* not there yet */ }
                    // a copy carries its original's date: any other date is another build's copy (even of the same size)
                    if (!sb || sb.size !== sa.size || Math.floor(sb.mtimeMs / 1000) !== Math.floor(sa.mtimeMs / 1000)) {
                        log.info('movies: copying ' + n + ' (' + Math.round(sa.size / 1024) + ' KiB) to ' + dir);
                        if (fs.copyFileSync) fs.copyFileSync(a, b + '.part');
                        else fs.writeFileSync(b + '.part', fs.readFileSync(a));
                        fs.utimesSync(b + '.part', Math.floor(sa.mtimeMs / 1000), Math.floor(sa.mtimeMs / 1000));
                        fs.renameSync(b + '.part', b);
                    }
                    fs.chmodSync(b, 0o755);
                }
                if (await runs(path.join(dir, 'ffmpeg'))) return { dir, how: 'bundled' };
                log.warn('movies: ffmpeg does not run from ' + dir + ': ' + runs.why);
            } catch (e) { log.warn('movies: binaries to ' + dir + ': ' + e.message); }
        }
    }
    // a PC: ffmpeg and ffprobe from the PATH
    if (await runs('ffmpeg')) return { dir: '', how: 'PATH' };
    return null;
}

/** cmd -version runs; why not goes to runs.why (the log says it: noexec mount, a missing library, ...). */
function runs(cmd) {
    return new Promise((res) => {
        try {
            execFile(cmd, ['-hide_banner', '-version'], { timeout: 8000 }, (err, out, errOut) => {
                runs.why = err ? (err.code || '') + ' ' + err.message.split('\n')[0] + ' ' + String(errOut || '').trim().slice(0, 300) : '';
                res(!err);
            });
        } catch (e) { runs.why = e.message; res(false); }
    });
}
const exe = (dir, n) => (dir ? path.join(dir, n) : n);

/* ---------------- what is in a film ---------------- */

const num = (v) => { const n = Number(v); return isFinite(n) ? n : 0; };
const ratio = (s) => { const m = /^(\d+)[:/](\d+)$/.exec(String(s || '')); return m && Number(m[2]) ? Number(m[1]) / Number(m[2]) : 0; };

/** ffprobe's JSON as { duration, title, video[], audio[], subs[] }. */
function parseProbe(j, file) {
    const f = j.format || {}, streams = j.streams || [];
    const tags = (s) => s.tags || {};
    const lang = (s) => { const l = tags(s).language || tags(s).LANGUAGE || ''; return l === 'und' ? '' : l; };
    // start: the time the file begins at. discont: formats FFmpeg moves to 0 its own way when it starts inside (see _from)
    const info = { file, duration: num(f.duration), format: f.format_name || '', title: (f.tags && (f.tags.title || f.tags.TITLE)) || '',
        start: num(f.start_time), discont: /^(mpegts|mpeg|ogg)$/.test(f.format_name || ''), bitrate: num(f.bit_rate), video: [], audio: [], subs: [] };
    streams.forEach((s) => {
        const disp = s.disposition || {};
        if (s.codec_type === 'video' && !disp.attached_pic && s.width && s.height) {
            let rot = 0;
            (s.side_data_list || []).forEach((d) => { if (typeof d.rotation === 'number') rot = d.rotation; });
            if (!rot && tags(s).rotate) rot = num(tags(s).rotate);
            const sar = ratio(s.sample_aspect_ratio) || 1;
            // edges the file says to leave out (FFmpeg does)
            const cr = (s.side_data_list || []).find((d) => d.crop_top !== undefined) || {};
            let dw = (s.width - num(cr.crop_left) - num(cr.crop_right)) * sar, dh = s.height - num(cr.crop_top) - num(cr.crop_bottom);
            if (!(dw > 0 && dh > 0)) { dw = s.width * sar; dh = s.height; }
            if (Math.abs(Math.round(rot / 90)) % 2 === 1) { const x = dw; dw = dh; dh = x; }
            const fps = ratio(s.avg_frame_rate) || ratio(s.r_frame_rate) || 25;
            const fo = s.field_order || '';
            info.video.push({ index: s.index, start: num(s.start_time), codec: s.codec_name || 'unknown', tag: /^[\w .-]+$/.test(s.codec_tag_string || '') ? s.codec_tag_string : '', profile: s.profile || '', w: s.width, h: s.height, dw, dh, rot, fps,
                interlaced: /^(tt|bb|tb|bt)$/.test(fo), matrix: s.color_space === 'bt709' ? 1 : /^(smpte170m|bt470bg|fcc)$/.test(s.color_space || '') ? 0 : (s.height >= 700 ? 1 : 0),
                pix: s.pix_fmt || '', def: !!disp.default });
            if (!info.duration) info.duration = num(s.duration);
        } else if (s.codec_type === 'audio') {
            info.audio.push({ index: s.index, start: num(s.start_time), codec: s.codec_name || 'unknown', ch: s.channels || 0, layout: s.channel_layout || '', rate: num(s.sample_rate),
                lang: lang(s), title: tags(s).title || '', def: !!disp.default });
            if (!info.duration) info.duration = num(s.duration);
        } else if (s.codec_type === 'subtitle') {
            info.subs.push({ index: s.index, codec: s.codec_name || 'unknown', lang: lang(s), title: tags(s).title || '', def: !!disp.default,
                forced: !!disp.forced, text: TEXT_SUBS.has(s.codec_name) });
        }
    });
    return info;
}

function probe(bin, file) {
    return new Promise((resolve, reject) => {
        execFile(exe(bin, 'ffprobe'), ['-v', 'error', '-of', 'json', '-show_format', '-show_streams', file],
            { timeout: 20000, maxBuffer: 8 * 1024 * 1024 }, (err, out, errText) => {
                if (err) { reject(new Error(String(errText || err.message).trim().split('\n').pop() || 'cannot read the file')); return; }
                try { resolve(parseProbe(JSON.parse(out), file)); } catch (e) { reject(new Error('cannot read the file: ' + e.message)); }
            });
    });
}

/**
 * How far (s) before a place FFmpeg has to begin so that the picture is whole there, for the formats without an index
 * (info.discont): it begins anywhere in those, and shows nothing (or stands still) up to the next key frame. Measured
 * where the film is opened: a recording has a key frame every second, a download maybe every 5.
 */
function keyGap(bin, file, info, pos) {
    const v = info.video[0];
    if (!v || !info.discont) return Promise.resolve(0);
    return new Promise((resolve) => {
        execFile(exe(bin, 'ffprobe'), ['-v', 'error', '-of', 'csv=p=0', '-select_streams', String(v.index), '-show_entries', 'packet=pts_time,dts_time,flags',
            '-read_intervals', (info.start + Math.max(0, pos - 6)).toFixed(3) + '%+8', file], { timeout: 3000, maxBuffer: 8 * 1024 * 1024 }, (err, out) => {
            // (stopped by the time limit, a slow stick: what came so far)
            let gap = 0, last = null;
            String(out || '').split('\n').forEach((l) => {
                const f = l.split(','), t = isFinite(parseFloat(f[0])) ? parseFloat(f[0]) : parseFloat(f[1]);
                if (!/K/.test(f[2] || '') || !isFinite(t)) return;
                if (last !== null) gap = Math.max(gap, t - last);
                last = t;
            });
            resolve(Math.min(KEY_MAX, (gap || KEY_UNKNOWN) + 0.5));
        });
    });
}

/* ---------------- sizes ---------------- */

const SIZES = { 480: [854, 480], 720: [1280, 720], 1080: [1920, 1080], source: [2048, 2048] };

/** The frame size for video v: its display size (aspect with square pixels) fitted into the setting's box, even. */
function frameSize(v, maxRes) {
    const box = SIZES[maxRes] || SIZES[720];
    const k = Math.min(1, box[0] / v.dw, box[1] / v.dh);
    let w = Math.max(16, Math.round(v.dw * k / 2) * 2), h = Math.max(16, Math.round(v.dh * k / 2) * 2);
    // the renderer's limits: 2048 a side, 12 MiB (w*h*3) per app
    while (w * h * 3 > 12 * 1024 * 1024) { w = Math.round(w * 0.9 / 2) * 2; h = Math.round(h * 0.9 / 2) * 2; }
    return [Math.min(w, 2048), Math.min(h, 2048)];
}

/**
 * The picture's rate: the film's, or half of it (50 to 25, 59.94 to 29.97) or the cap when it is over the cap; one
 * a second at least (a film of a few still pictures has nearly none).
 */
function frameRate(v, cap) {
    const f = v.fps > 0 && v.fps < 200 ? Math.max(1, v.fps) : 25;
    if (f <= cap + 0.5) return f;
    if (f / 2 <= cap + 0.5) return f / 2;
    return cap;
}

/** The speed asked for: 1.5 at most (at 2 the unit would have to decode twice as fast). */
function speedOf(o) { const r = Number(o.speed); return r >= 0.5 ? Math.min(r, 1.5) : 1; }

/** Whether file can still be read after the part `at` (0..1) of it: cb(true or false). */
function readable(file, at, cb) {
    fs.open(file, 'r', (err, fd) => {
        if (err) { cb(false); return; }
        const end = (ok) => fs.close(fd, () => cb(ok));
        fs.fstat(fd, (e, st) => {
            if (e) { end(false); return; }
            const buf = Buffer.allocUnsafe(65536), places = [at, (1 + at) / 2, 1].map((k) => Math.max(0, Math.floor((st.size - buf.length) * Math.min(1, k))));
            const next = () => {
                if (!places.length) { end(true); return; }
                fs.read(fd, buf, 0, buf.length, places.shift(), (e2) => { if (e2) end(false); else next(); });
            };
            next();
        });
    });
}

/* ---------------- the player ---------------- */

class Player extends EventEmitter {
    /**
     * o: { bin (folder of the binaries, '' for the PATH), log, frames (mgvf FrameFile), audio (AudioOut),
     *      opts() -> { maxRes, maxFps, fast, threads, deint, device ({ dev, outch } or null), bufMs, shift (s), night, volume (0..2),
     *      speed (0.5..1.5) } }
     */
    constructor(o) {
        super();
        this.bin = o.bin; this.log = o.log; this.frames = o.frames; this.audio = o.audio; this.opts = o.opts;
        this.state = 'idle';        // idle, probing, playing, paused, ended, error
        this.file = null; this.info = null; this.error = null;
        this.pos = 0;                // where it is when no stretch plays (paused, seeking)
        this.sess = null; this.gen = 0;
        this.pool = []; this.poolBytes = 0;
        this.atrack = null;          // the chosen audio stream (info.audio[i]) or null
        this.strack = null;          // subtitles: null, { kind: 'file', path } or { kind: 'stream', s }
        this.cues = [];
        this.soundNote = '';         // why there is no sound, when there is none
        this.soundBroken = null;     // the reason the last try found no way to the speakers (not tried again for a while)
        this.soundBrokenAt = 0;
        this.late = 0;               // how late frames came lately (s), smoothed
        this.stats = { shown: 0, dropped: 0 };
        this.timer = null;
    }

    _change() { this.emit('change'); }

    /** Open file and play it from pos (s). */
    async open(file, pos, prefs) {
        this.stop();
        const gen = ++this.gen;
        this.file = file; this.state = 'probing'; this.error = null; this.info = null; this.cues = [];
        this.soundNote = '';
        this._change();
        let info;
        try { info = await probe(this.bin, file); } catch (e) {
            if (gen !== this.gen) return;
            this.state = 'error'; this.error = e.message; this._change(); return;
        }
        if (gen !== this.gen) return;
        if (!info.video.length && !info.audio.length) { this.state = 'error'; this.error = 'Nothing in this file can be played'; this._change(); return; }
        this.info = info;
        const p = prefs || {};
        // sound: the language asked for, else the stream marked default, else the first
        const au = info.audio;
        this.atrack = (p.audioLang && au.find((a) => a.lang === p.audioLang)) || au.find((a) => a.def) || au[0] || null;
        this.sidecars = sidecars(file);
        this.strack = p.subs !== 'off' ? this._autoSubs() : null;
        if (this.strack && this.strack.kind === 'file') this.cues = await parseFile(this.strack.path);
        if (gen !== this.gen) return;
        const at = Math.max(0, info.duration ? Math.min(pos || 0, info.duration - 2) : pos || 0);
        info.keyGap = await keyGap(this.bin, file, info, at);
        if (gen !== this.gen) return;
        this.pos = at;
        this._size();
        this.state = 'paused';
        this.play();
    }

    /** The subtitles a film starts with: a .srt beside it, else a text stream marked default or forced, else none. */
    _autoSubs() {
        if (this.sidecars.length) return { kind: 'file', path: this.sidecars[0] };
        const s = this.info.subs.find((x) => x.text && (x.def || x.forced));
        return s ? { kind: 'stream', s } : null;
    }

    /** The frame file's size for the picture (a black frame of it until the first one comes). */
    _size() {
        const v = this.info && this.info.video[0];
        if (!v) { this.frames.size(64, 36, {}); this.frames.blank(); this.fsize = null; return; }
        const [w, h] = frameSize(v, this.opts().maxRes);
        this.fsize = [w, h];
        this.frames.size(w, h, { matrix: v.matrix, full: 0 });
        this.frames.blank();                            // not the last film's picture (nor a cut one) meanwhile
    }

    get duration() { return this.info ? this.info.duration : 0; }
    get video() { return this.info && this.info.video[0]; }

    play() {
        if (!this.info || this.state === 'playing' || this.state === 'probing') return;
        if (this.state === 'ended' || (this.duration && this.pos >= this.duration - 0.5)) this.pos = 0;
        this.state = 'playing';
        this._start(this.pos);
        this._change();
    }
    pause() {
        if (this.state !== 'playing') return;
        this.pos = this.clock();
        this._kill();
        this.state = 'paused';
        this._change();
        this.emit('progress', this.pos);
    }
    toggle() { if (this.state === 'playing') this.pause(); else this.play(); }

    /** Go to t (s). Seeks close together restart the decoders once, after the last. */
    seek(t) {
        if (!this.info) return;
        const d = this.duration;
        this.pos = Math.max(0, Math.min(d ? d - 1 : t, t));
        const playing = this.state === 'playing' || this.state === 'ended';
        if (this.state === 'ended') this.state = 'playing';
        this._kill();
        clearTimeout(this.seekTimer);
        this.seekTimer = setTimeout(() => {
            this.seekTimer = null;
            if (!this.info) return;
            if (this.state === 'playing') this._start(this.pos);
            else this._preview(this.pos);
        }, playing ? 300 : 200);
        this._change();
        this.emit('progress', this.pos);
    }
    /** The speed (opts().speed) changed: playing on from here at it, once after the last of several changes. */
    respeed() { if (this.state === 'playing') this.seek(this.clock()); }
    skip(dt) { this.seek(this.clock() + dt); }

    stop() {
        if (this.file && this.info && (this.state === 'playing' || this.state === 'paused')) this.emit('progress', this.clock());
        this.gen++;
        this._kill();
        clearTimeout(this.seekTimer); this.seekTimer = null;
        this.state = 'idle'; this.file = null; this.info = null; this.cues = []; this.strack = null; this.sidecars = null;
        this._change();
    }

    /** Settings changed: the picture's size or rate, the sound's way: playing on from where it is with them. */
    restart() {
        if (!this.info) return;
        this.soundBroken = null;
        const playing = this.state === 'playing';
        if (playing) this.pos = this.clock();
        this._kill();
        this._size();
        if (playing) this._start(this.pos); else if (this.state === 'paused') this._preview(this.pos);
        this._change();
    }

    /** The sound: the next audio stream (and none after the last, where there is more than one). */
    nextAudio() {
        const au = this.info ? this.info.audio : [];
        if (!au.length) return;
        const i = this.atrack ? au.indexOf(this.atrack) : -1;
        this.atrack = au[(i + 1) % au.length];
        this.soundBroken = null;
        this.restart();
    }
    /** Subtitles: off, each .srt beside the film, each text stream in it, then off again. */
    async nextSubs() {
        if (!this.info) return;
        const all = [null].concat((this.sidecars || []).map((p) => ({ kind: 'file', path: p })), this.info.subs.filter((s) => s.text).map((s) => ({ kind: 'stream', s })));
        const same = (a, b) => (!a && !b) || (a && b && a.kind === b.kind && (a.kind === 'file' ? a.path === b.path : a.s === b.s));
        const i = all.findIndex((x) => same(x, this.strack));
        await this._useSubs(all[(i + 1) % all.length]);
    }
    /** The Subtitles setting changed while a film is open: 'off', or 'auto' (what a film starts with). */
    async setSubs(v) {
        if (!this.info || !this.sidecars) return;          // (still opening: open() has the setting)
        if (v === 'off' ? this.strack : !this.strack) await this._useSubs(v === 'off' ? null : this._autoSubs());
    }
    async _useSubs(st) {
        this.strack = st;
        this.cues = [];
        this._change();
        if (st && st.kind === 'file') {
            const cues = await parseFile(st.path);
            if (this.strack !== st) return;                // another film or choice meanwhile
            this.cues = cues;
        }
        if (st && st.kind === 'stream') this.restart();    // read from the film from here on
        this._change();
    }
    subsName() {
        const s = this.strack;
        if (!s) return 'Off';
        if (s.kind === 'file') return path.basename(s.path);
        return (s.s.lang || 'Track ' + (this.info.subs.indexOf(s.s) + 1)) + (s.s.title ? ' ' + s.s.title : '');
    }
    audioName() {
        const a = this.atrack;
        if (!a) return 'None';
        const ch = a.ch === 1 ? 'mono' : a.ch === 2 ? 'stereo' : a.ch === 6 ? '5.1' : a.ch === 8 ? '7.1' : a.ch + ' ch';
        return [a.lang ? a.lang.toUpperCase() : 'Track ' + (this.info.audio.indexOf(a) + 1), a.codec, ch].join(' ') + (a.title ? ', ' + a.title : '');
    }
    /** The subtitle lines showing now, or null. */
    subtitle() { return this.strack ? at(this.cues, this.clock()) : null; }

    /** Where the film is now (s). */
    clock() {
        const s = this.sess;
        if (!s) return this.pos;
        const o = this.opts();
        if (s.sound && !s.soundDead && s.posAt) return s.start + (s.posFrames / RATE + Math.min(ms() - s.posAt, 120) / 1000 + o.shift) * s.speed;
        // waiting for the first picture, or the sound to start
        if (s.sound && !s.soundDead) return s.start;
        if (!s.wall) {
            if (!s.firstAt) return s.start;              // no picture yet: the clock starts with it
            s.wall = { t: ms(), at: s.start };
        }
        return s.wall.at + (ms() - s.wall.t) / 1000 * s.speed;
    }

    /* ---------- the processes ---------- */

    _kill() {
        const s = this.sess;
        this.sess = null;
        clearTimeout(this.timer); this.timer = null;
        if (this.prev) { this._killVideo(this.prev); this.prev = null; }
        if (!s) return;
        s.dead = true;
        if (s.v) this._killVideo(s.v);
        if (s.sound) { try { s.sound.stop(); } catch (e) { /* gone */ } }
        if (s.aproc) { try { s.aproc.kill('SIGKILL'); } catch (e) { /* gone */ } }
        clearTimeout(s.waitTimer);
    }
    _killVideo(v) {
        v.dead = true;
        try { v.proc.kill('SIGKILL'); } catch (e) { /* gone */ }
        v.queue.forEach((f) => this._free(f.buf));
        v.queue = [];
        if (v.cur) { this._free(v.cur); v.cur = null; }
    }
    _buf(n) {
        while (this.pool.length && this.pool[this.pool.length - 1].length !== n) this.pool.pop();
        return this.pool.pop() || Buffer.allocUnsafe(n);
    }
    _free(b) { if (this.pool.length < 16) this.pool.push(b); }

    _common() { return ['-hide_banner', '-nostdin', '-loglevel', 'error']; }

    /**
     * What makes FFmpeg begin at t (s, from the film's start) for stream st, before its -i. By the file's own time: with
     * a plain -ss it moves the times of MPEG streams and discs (TS, VOB, OGG) by when their first packet after the place
     * comes, seconds off for the picture. In those a stream beginning later than t (or than the others) is told so.
     * lead: begin this much before t, with the times still counted from t (what comes before it is under 0).
     */
    _from(t, st, lead) {
        const i = this.info, at = t - (lead || 0), late = i.discont ? Math.max(0, st.start - i.start - at) : 0, off = late - (lead || 0);
        if (RAW.test(i.format)) return [];
        return (at > 0 ? ['-seek_timestamp', '1', '-ss', (i.start + at).toFixed(3)] : []).concat(off ? ['-itsoffset', off.toFixed(3)] : []);
    }

    /**
     * The picture from t: a process writing raw frames; one: one frame alone (a seek while paused); lean: without the
     * frames no other needs (a unit that did not keep up at a speed over 1).
     */
    _video(t, one, withSubs, lean) {
        const v0 = this.video, o = this.opts();
        const [w, h] = this.fsize;
        const fps = frameRate(v0, (Number(o.maxFps) || 30) / Math.max(1, speedOf(o)));
        const vf = [];
        // from a key frame before the place, where FFmpeg does not find one by itself: the frames up to it are dropped
        const lead = Math.min(t, this.info.keyGap || 0);
        if (lead > 0) vf.push('trim=start=0');            // (the place is 0: see _from)
        if (v0.interlaced && o.deint !== false) vf.push('yadif=0:-1:1');
        // fewer frames than the film has: picked by their time before they are scaled (-r alone keeps the picture 0.1 s late)
        if (!one && fps < v0.fps - 0.01) vf.push('fps=' + Math.round(fps * 1000) / 1000);
        vf.push('scale=' + w + ':' + h + ':flags=' + (o.fast ? 'fast_bilinear' : 'bilinear') + ':out_range=tv', 'format=yuv420p', 'setsar=1');
        const args = this._common().concat(['-threads', String(o.threads || 4)],
            o.fast || lean ? ['-skip_loop_filter', 'nokey', '-flags2', '+fast'] : [], lean ? ['-skip_frame', 'noref'] : [],
            this._from(t, v0, lead), ['-i', this.file], t > 0 && RAW.test(this.info.format) ? ['-ss', t.toFixed(3)] : [],
            ['-map', '0:' + v0.index, '-an', '-sn', '-dn', '-vf', vf.join(',')],
            one ? ['-frames:v', '1'] : ['-fps_mode', 'cfr', '-r', String(Math.round(fps * 1000) / 1000)],
            ['-pix_fmt', 'yuv420p', '-f', 'rawvideo', 'pipe:1']);
        const sub = withSubs && this.strack && this.strack.kind === 'stream' ? this.strack.s : null;
        if (sub) args.push('-map', '0:' + sub.index, '-c:s', 'subrip', '-output_ts_offset', t.toFixed(3), '-flush_packets', '1', '-f', 'srt', 'pipe:3');
        const proc = spawn(exe(this.bin, 'ffmpeg'), args, { stdio: ['ignore', 'pipe', 'pipe'].concat(sub ? ['pipe'] : []) });
        const fsz = w * h * 3 / 2;
        const v = { proc, start: t, fps, k: 0, queue: [], cur: null, curN: 0, fsz, ended: false, held: false, errText: '', maxq: Math.max(3, Math.min(12, Math.floor(QUEUE_BYTES / fsz))) };
        proc.stdout.on('data', (chunk) => {
            if (v.dead) return;
            let off = 0;
            while (off < chunk.length) {
                if (!v.cur) { v.cur = this._buf(fsz); v.curN = 0; }
                const n = Math.min(fsz - v.curN, chunk.length - off);
                chunk.copy(v.cur, v.curN, off, off + n);
                v.curN += n; off += n;
                if (v.curN === fsz) {
                    v.queue.push({ buf: v.cur, pts: v.start + v.k / v.fps });
                    v.k++; v.cur = null;
                    if (v.onFrame) v.onFrame();
                }
            }
            if (v.queue.length >= v.maxq && !v.held) { v.held = true; proc.stdout.pause(); }
        });
        proc.stderr.on('data', (d) => { v.errText = (v.errText + d).slice(-400); });
        proc.on('error', (e) => { v.errText = e.message; });
        proc.on('close', (code) => {
            v.ended = true; v.code = code;
            if (v.dead) return;
            if (code && !v.k) {
                v.failed = v0.codec === 'unknown' || /no decoder found|unknown decoder/i.test(v.errText) ? 'Its picture is in a format this app cannot decode (' + (v0.codec !== 'unknown' ? v0.codec : v0.tag || '?') + ')'
                    : v.errText.trim().split('\n').pop() || 'the decoder stopped (' + code + ')';
            }
            if (v.onEnd) v.onEnd();
        });
        if (sub) {
            // the film's own times (-output_ts_offset). What was read before this place stays (a line showing now too:
            // it is not sent again), up to the first one that comes
            const parser = new SrtParser(), text = new StringDecoder('utf8');
            const old = this.cues = this.cues.filter((c) => c.a < t);
            proc.stdio[3].on('data', (d) => {
                if (v.dead) return;
                parser.push(text.write(d));
                const got = parser.cues;
                if (got.length) this.cues = old.filter((c) => c.a < got[0].a - 0.05).concat(got);
            });
            proc.stdio[3].on('error', () => {});
        }
        return v;
    }

    /** One frame at t, shown when it comes (paused). */
    _preview(t) {
        if (!this.video || !this.fsize) return;
        const gen = this.gen;
        if (this.prev) this._killVideo(this.prev);
        const v = this.prev = this._video(t, true, false);
        v.onFrame = () => {
            if (gen !== this.gen || v.dead) return;
            const f = v.queue.shift();
            if (f) { this.frames.write(f.buf); this._free(f.buf); this._change(); }
        };
    }

    _start(t) {
        this._kill();
        const o = this.opts();
        const s = this.sess = { start: t, speed: speedOf(o), t0: ms(), v: null, sound: null, aproc: null, posFrames: 0, posAt: 0, wall: null, firstAt: 0 };
        this.stats = { shown: 0, dropped: 0 };
        this.late = 0;
        // the sound: where there is a stream, a way to the speakers, and the last try did not find none
        const dev = o.device;
        if (this.soundBroken && ms() - this.soundBrokenAt > SOUND_AGAIN_MS) this.soundBroken = null;
        this.soundNote = !this.atrack ? (this.info.audio.length ? '' : 'This film has no sound') : !dev ? 'Sound is off (Settings)' : this.soundBroken ? 'No sound: ' + this.soundBroken : '';
        const wantSound = this.atrack && dev && !this.soundBroken;
        if (wantSound) s.sound = { pending: true, stop() {} };
        if (this.video && this.fsize) {
            s.v = this._video(t, false, true);
            this._wireVideo(s, s.v);
        }
        const startSound = () => {
            if (s.dead || !wantSound || s.soundStarted) return;
            s.soundStarted = true;
            this._sound(s, t, dev);
        };
        if (!s.v) startSound();
        else {
            s.v.onFrame0 = startSound;
            // a picture that does not come: the sound goes alone
            s.waitTimer = setTimeout(startSound, AUDIO_WAIT_MS * 2);
        }
        this._pump();
    }

    _wireVideo(s, v) {
        v.onFrame = () => {
            if (s.dead || v.dead) return;
            if (v.k === 1) {
                if (!s.firstAt) s.firstAt = ms();
                if (v.onFrame0) v.onFrame0();
            }
            if (!this.timer) this._pump();
        };
        v.onEnd = () => {
            if (s.dead || v.dead) return;
            if (v.failed && !s.firstAt) { this._fail(v.failed); return; }
            // no picture from here (it ends before the sound does): the sound goes on alone
            if (!v.k && v.onFrame0) v.onFrame0();
            this._pump();
        };
    }

    _sound(s, t, dev) {
        const o = this.opts();
        // silence up to a sound that begins later than this place. (Only then: FFmpeg would put it in again where the
        // sound's layout changes within the film)
        const af = ['aresample=async=1' + (this.atrack.start - this.info.start > t ? ':first_pts=0' : '')];
        if (o.night) af.push('acompressor=threshold=0.05:ratio=6:attack=10:release=300:makeup=5');
        if (s.speed !== 1) af.push('atempo=' + s.speed);
        const args = this._common().concat(this._from(t, this.atrack), ['-i', this.file, '-map', '0:' + this.atrack.index, '-vn', '-sn', '-dn',
            '-af', af.join(','), '-ac', String(CH), '-ar', String(RATE), '-c:a', 'pcm_s16le', '-f', 's16le', 'pipe:1']);
        const proc = s.aproc = spawn(exe(this.bin, 'ffmpeg'), args, { stdio: ['ignore', 'pipe', 'pipe'] });
        let errText = '';
        proc.stderr.on('data', (d) => { errText = s.aerr = (errText + d).slice(-400); });
        proc.on('error', (e) => { errText = e.message; });
        const out = s.sound = this.audio.start(dev, proc.stdout, o.bufMs, () => this.opts().volume);
        // the picture waits for the sound only so long
        s.waitTimer = setTimeout(() => {
            if (s.dead || out.opened || s.soundDead) return;
            this._soundGone(s, 'the speakers did not answer');
        }, SOUND_WAIT_MS);
        out.on('open', () => { if (!s.dead) this._change(); });
        out.on('pos', (f) => {
            if (s.dead) return;
            s.posFrames = f; s.posAt = ms();
        });
        out.on('err', (e) => { if (!s.dead) this._soundGone(s, e, true); });
        // the sound ended (a sound stream shorter than the picture): the wall clock goes on from there
        out.on('end', () => {
            if (s.dead) return;
            const at = this.clock();
            s.soundEnded = s.soundDead = true;
            s.wall = { t: ms(), at };
            this._pump();
        });
        proc.on('close', (code) => {
            if (s.dead) return;
            if (code && !out.opened) this._soundGone(s, errText.trim().split('\n').pop() || 'the sound decoder stopped');
        });
    }

    /** No sound from here: the wall clock goes on from where the sound was. */
    _soundGone(s, why, remember) {
        if (s.soundDead) return;
        const at = this.clock();
        s.soundDead = true;
        s.wall = { t: ms(), at };
        if (!s.firstAt) s.firstAt = ms();
        try { s.sound && s.sound.stop(); } catch (e) { /* gone */ }
        try { s.aproc && s.aproc.kill('SIGKILL'); } catch (e) { /* gone */ }
        this.soundNote = 'No sound: ' + why;
        if (remember) { this.soundBroken = why; this.soundBrokenAt = ms(); }
        this.log.warn('movies: ' + this.soundNote);
        this._change();
    }

    /** broke: it played up to here. */
    _fail(why, broke) {
        this._kill();
        this.state = 'error'; this.broke = !!broke;
        this.error = why;
        this.log.warn('movies: ' + why);
        this._change();
    }

    /** Frames whose time has come to the frame file; the end; when to look again. */
    _pump() {
        clearTimeout(this.timer); this.timer = null;
        const s = this.sess;
        if (!s || this.state !== 'playing') return;
        const v = s.v, now = this.clock();
        if (v) {
            let show = null;
            while (v.queue.length && v.queue[0].pts <= now + 0.008) {
                if (show) { this._free(show.buf); this.stats.dropped++; }
                show = v.queue.shift();
            }
            if (show) {
                this.frames.write(show.buf);
                this._free(show.buf);
                this.stats.shown++;
                this.late = this.late * 0.9 + Math.max(0, now - show.pts) * 0.1;
            }
            if (v.held && v.queue.length <= v.maxq / 2) { v.held = false; v.proc.stdout.resume(); }
            // the decoder far behind the sound: the picture starts again where the sound is (once in 15 s at most)
            if (s.firstAt && !v.ended && this.late > 2 && ms() - (s.resyncAt || s.t0) > 15000) {
                s.resyncAt = ms();
                this.log.info('movies: picture ' + this.late.toFixed(1) + ' s behind, starting it again at ' + now.toFixed(1));
                this._killVideo(v);
                s.v = this._video(now + 0.5 * s.speed, false, true, s.speed > 1);
                this._wireVideo(s, s.v);
                this.late = 0;
            }
        }
        // the end: the picture's last frame shown and the sound played out (or none, or it never came, or it
        // hangs 2 s past the film's length)
        const picDone = !v || (v.ended && !v.queue.length);
        const soundDone = !s.sound || s.soundDead || (s.sound.pending && picDone);
        const d = this.duration;
        if (picDone && (soundDone || (d && now > d + 2))) { this._over(now); return; }
        // the next frame's time (at most 40 ms away: the clock is the sound's, it may move on its own)
        let wait = 20;
        if (v && v.queue.length) wait = Math.max(2, Math.min(40, (v.queue[0].pts - now) * 1000 / s.speed));
        this.timer = setTimeout(() => { this.timer = null; this._pump(); }, wait);
    }

    /** Nothing more comes, at now (s): the film's end, or (well before it) a stick pulled out or not readable there. */
    _over(now) {
        const s = this.sess, gen = this.gen, d = this.duration;
        const bad = IO_ERROR.test((s.v ? s.v.errText : '') + ' ' + (s.aerr || '')), early = d ? now < d - SHORT : bad;
        this._kill();
        this.pos = now;
        if (!early) { this._ended(); return; }
        const broke = () => { this.emit('progress', this.pos); this._fail('The stick cannot be read. Play goes on from here once it can.', true); };
        if (bad) { broke(); return; }
        readable(this.file, now / d, (ok) => {
            if (gen !== this.gen || this.state !== 'playing' || this.sess || this.seekTimer) return;
            if (ok) this._ended(); else broke();
        });
    }

    _ended() {
        this._kill();
        this.pos = this.duration || this.pos;
        this.state = 'ended';
        this._change();
        this.emit('ended');
    }
}

module.exports = { Player, probe, keyGap, parseProbe, frameSize, frameRate, prepareBins, SIZES };
