'use strict';
/**
 * test_movies_player.js - the Movies app's player, sound, subtitles and letters without FFmpeg or a car: the programs
 * are stand-ins (their arguments and output are looked at, not the films).
 *
 *   node kit/tools/test_movies_player.js
 */
const assert = require('assert'), fs = require('fs'), os = require('os'), path = require('path'), net = require('net');
const cp = require('child_process'), { PassThrough } = require('stream'), EventEmitter = require('events'), Module = require('module');
const ROOT = path.join(__dirname, '..', '..'), APP = path.join(ROOT, 'apps', 'movies');
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const tests = [], test = (name, fn) => tests.push([name, fn]);

/* the built app has the kit in ./kit and its fonts beside it: here kit/runtime, and fonts.js with apps/movies/fonts */
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'movies-test-'));
fs.mkdirSync(path.join(dir, 'kit'));
fs.copyFileSync(path.join(ROOT, 'kit', 'runtime', 'fonts.js'), path.join(dir, 'kit', 'fonts.js'));
fs.symlinkSync(path.join(ROOT, 'kit', 'runtime', 'fonts'), path.join(dir, 'kit', 'fonts'));
fs.symlinkSync(path.join(APP, 'fonts'), path.join(dir, 'fonts'));
fs.copyFileSync(path.join(APP, 'letters.js'), path.join(dir, 'letters.js'));
process.on('exit', () => { ['kit/fonts.js', 'kit/fonts', 'fonts', 'letters.js'].forEach((f) => fs.unlinkSync(path.join(dir, f))); fs.rmdirSync(path.join(dir, 'kit')); fs.rmdirSync(dir); });

/* ffmpeg and ffprobe: each start is kept, its output is the test's */
const started = [];
let probeJson = '{}', keys = '', onStart = null;
const load = Module._load;
Module._load = function (req) {
    if (req !== 'child_process') return load.apply(this, arguments);
    return {
        execFile: (cmd, args, opt, cb) => { setImmediate(() => cb(null, args.indexOf('-read_intervals') >= 0 ? keys : probeJson, '')); },
        spawn: (cmd, args, o) => {
            const p = new EventEmitter();
            p.cmd = cmd; p.args = args; p.stdout = new PassThrough(); p.stderr = new PassThrough(); p.stdin = new PassThrough();
            p.stdio = [p.stdin, p.stdout, p.stderr].concat(o && o.stdio && o.stdio[3] ? [new PassThrough()] : []);
            p.kill = () => { p.killed = true; p.stdout.end(); };
            p.picture = args.indexOf('rawvideo') >= 0;
            p.over = (code) => { p.stdout.end(); setImmediate(() => p.emit('close', code || 0)); };
            started.push(p);
            if (onStart) onStart(p);
            return p;
        },
    };
};
const { Player, parseProbe, frameRate, frameSize } = require(path.join(APP, 'player'));
const { AudioOut } = require(path.join(APP, 'audio'));
Module._load = load;
const { SrtParser, parseFile, clean } = require(path.join(APP, 'subs'));
const { letters } = require(path.join(dir, 'letters'));

const film = (o) => JSON.stringify({
    format: Object.assign({ format_name: 'matroska,webm', duration: '600', start_time: '0' }, o && o.format),
    streams: (o && o.streams) || [{ index: 0, codec_type: 'video', codec_name: 'h264', width: 1280, height: 720, avg_frame_rate: '25/1', start_time: '0' },
        { index: 1, codec_type: 'audio', codec_name: 'aac', channels: 2, start_time: '0' }],
});
const FILE = path.join(os.tmpdir(), 'movies-test-' + process.pid + '.mkv');
fs.writeFileSync(FILE, Buffer.alloc(200000));
process.on('exit', () => fs.unlinkSync(FILE));

/** A player with films of the stand-ins; sound: played in steps by the test (T.say). */
function player(o) {
    const T = { frames: 0, seen: [], opts: Object.assign({ maxRes: '480', maxFps: 30, device: null, bufMs: 60, shift: 0, volume: 1, speed: 1 }, o) };
    const audio = { start: () => { const s = T.sound = new EventEmitter(); s.stop = () => { s.stopped = true; }; return s; } };
    const p = T.p = new Player({ bin: '', log: { info() {}, warn() {} }, audio, opts: () => T.opts, frames: { size() {}, blank() {}, write() { T.frames++; } } });
    ['ended', 'progress'].forEach((e) => p.on(e, (x) => T.seen.push(e + (x === undefined ? '' : ' ' + Math.round(x)))));
    T.picture = () => started.filter((x) => x.picture).pop();
    T.frame = (n) => { const b = Buffer.alloc(p.sess.v.fsz); for (let i = 0; i < n; i++) T.picture().stdout.write(b); };
    return T;
}
const after = (args, k) => args[args.indexOf(k) + 1];

test('a file read: codec without a name, cropping, when streams begin', () => {
    const i = parseProbe(JSON.parse(film({ format: { format_name: 'mpegts', start_time: '1.4' }, streams: [
        { index: 0, codec_type: 'video', width: 1920, height: 1080, avg_frame_rate: '1/3000', codec_tag_string: 'drmi', start_time: '1.5', side_data_list: [{ side_data_type: 'Frame Cropping', crop_top: 140, crop_bottom: 140, crop_left: 0, crop_right: 0 }] },
        { index: 1, codec_type: 'audio', start_time: '1.4' }] })), 'x');
    const v = i.video[0];
    assert.strictEqual(v.codec, 'unknown'); assert.strictEqual(v.tag, 'drmi'); assert.strictEqual(i.audio[0].codec, 'unknown');
    assert.deepStrictEqual([v.dw, v.dh], [1920, 800]); assert.deepStrictEqual(frameSize(v, '720'), [1280, 534]);
    assert.strictEqual(i.discont, true); assert.strictEqual(i.start, 1.4); assert.strictEqual(v.start, 1.5);
    assert.strictEqual(frameRate(v, 30), 1);          // (never "-r 0")
});

test('FFmpeg is asked for the right place, by the film\'s own time', async () => {
    probeJson = film({ format: { format_name: 'mpegts', start_time: '1.4' }, streams: [
        { index: 0, codec_type: 'video', codec_name: 'h264', width: 1280, height: 720, avg_frame_rate: '25/1', start_time: '1.5' },
        { index: 1, codec_type: 'audio', codec_name: 'aac', start_time: '1.4' }] });
    // the picture begins at a key frame before the place (measured: 2 s apart here), what comes before the place is dropped
    keys = '15.000,14.900,K__\n15.040,14.940,___\n17.000,16.900,K__\nN/A,19.000,K__\n';
    const T = player(); await T.p.open(FILE, 20, {}); keys = '';
    let a = T.picture().args;
    assert.strictEqual(after(a, '-ss'), '18.900'); assert.strictEqual(after(a, '-itsoffset'), '-2.500'); assert(/^trim=start=0,/.test(after(a, '-vf')));
    T.p.info.keyGap = 0; T.p.seek(20); await wait(350); a = T.picture().args;
    assert.strictEqual(after(a, '-ss'), '21.400'); assert.strictEqual(after(a, '-seek_timestamp'), '1'); assert(a.indexOf('-ss') < a.indexOf('-i'));
    assert(a.indexOf('-itsoffset') < 0);
    await T.p.open(FILE, 0, {}); a = T.picture().args;
    assert(a.indexOf('-ss') < 0); assert.strictEqual(after(a, '-itsoffset'), '0.100');
    // a bare stream: no seeking in it, decoded up to the place
    probeJson = film({ format: { format_name: 'h264', duration: undefined } });
    await T.p.open(FILE, 20, {}); a = T.picture().args;
    assert(a.indexOf('-ss') > a.indexOf('-i')); assert.strictEqual(after(a, '-ss'), '20.000');
    T.p.stop();
});

test('faster decoding uses names FFmpeg knows', async () => {
    probeJson = film(); const T = player({ fast: true }); await T.p.open(FILE, 0, {});
    assert.strictEqual(after(T.picture().args, '-skip_loop_filter'), 'nokey');
    T.p._video(5, false, false, true); assert.strictEqual(after(T.picture().args, '-skip_frame'), 'noref'); T.p.stop();
    const sh = fs.readFileSync(path.join(ROOT, 'third_party', 'ffmpeg', 'build.sh'), 'utf8');
    assert(/^SDEC=.*\bmovtext\b/m.test(sh) && !/^SDEC=.*mov_text/m.test(sh), 'the MP4 subtitles\' decoder by the name configure knows');
});

test('a film of unknown length goes on where it was paused', async () => {
    probeJson = film({ format: { duration: undefined } }); const T = player(); await T.p.open(FILE, 42, {});
    assert.strictEqual(T.p.pos, 42); T.frame(3); await wait(120); T.p.pause(); const at = T.p.pos; assert(at > 42);
    T.p.play(); assert.strictEqual(T.p.sess.start, at); T.p.stop();
});

test('the unit\'s clock set while a film plays does not move it', async () => {
    probeJson = film(); const T = player(), real = Date.now; await T.p.open(FILE, 100, {}); T.frame(2); await wait(60);
    const a = T.p.clock(); Date.now = () => real() + 3600000; const b = T.p.clock(); Date.now = real;
    assert(b - a < 1, a + ' -> ' + b); T.p.stop();
});

test('the end, a stick pulled out, a picture that ends before its sound', async () => {
    probeJson = film(); const T = player(); await T.p.open(FILE, 590, {}); T.frame(2); await wait(150);
    T.picture().over(); await wait(80); assert.strictEqual(T.p.state, 'ended'); assert.strictEqual(T.p.pos, 600);
    // read error half way: the place is kept, it did not end
    T.seen = []; await T.p.open(FILE, 300, {}); T.frame(2); await wait(150);
    T.picture().stderr.write('x: Input/output error'); T.picture().over(); await wait(80);
    assert.strictEqual(T.p.state, 'error'); assert(T.p.broke); assert(Math.abs(T.p.pos - 300) < 2); assert.deepStrictEqual(T.seen.filter((x) => x === 'ended'), []); assert.strictEqual(T.seen[0], 'progress 300');
    T.p.play(); assert.strictEqual(T.p.state, 'playing'); assert(Math.abs(T.p.sess.start - 300) < 2);
    // the file gone without a word from FFmpeg
    const away = FILE + '.away'; T.frame(2); await wait(60); fs.renameSync(FILE, away); T.picture().over(); await wait(150); fs.renameSync(away, FILE);
    assert.strictEqual(T.p.state, 'error');
    // the length in the file is wrong, but it can be read to its end: ended
    await T.p.open(FILE, 300, {}); T.frame(2); await wait(150); T.picture().over(); await wait(150); assert.strictEqual(T.p.state, 'ended');
    // no picture from here on, but sound
    T.opts.device = { dev: 'x', outch: 2 }; await T.p.open(FILE, 300, {}); T.picture().over(); await wait(80);
    assert.strictEqual(T.p.state, 'playing'); assert(T.sound, 'the sound started'); T.p.stop();
});

test('subtitles in the film: its own times, the line showing now stays', async () => {
    probeJson = film({ streams: JSON.parse(film()).streams.concat([{ index: 2, codec_type: 'subtitle', codec_name: 'subrip', disposition: { default: 1 } }]) });
    const T = player(); await T.p.open(FILE, 0, { subs: 'auto' }); const w = (s) => T.picture().stdio[3].write(s);
    w('1\n00:00:07,000 --> 00:00:30,000\nh\u00e9 lo\n\n'); await wait(30); T.p.seek(20); await wait(350);
    assert.strictEqual(after(T.picture().args, '-output_ts_offset'), '20.000');
    assert.deepStrictEqual(T.p.subtitle(), ['h\u00e9 lo']);
    w('1\n00:00:07,000 --> 00:00:30,000\nh\u00e9 lo\n\n2\n00:00:40,000 --> 00:00:41,000\nnext\n\n'); await wait(30);
    assert.deepStrictEqual(T.p.cues.map((c) => c.a), [7, 40]);
    await T.p.setSubs('off'); assert.strictEqual(T.p.subtitle(), null); await T.p.setSubs('auto'); assert.strictEqual(T.p.strack.kind, 'stream'); T.p.stop();
});

test('the sound\'s layout may change in the film', async () => {
    probeJson = film(); const T = player({ device: { dev: 'x', outch: 2 } }); await T.p.open(FILE, 0, {}); T.frame(1); await wait(30);
    const a = () => after(started.filter((x) => !x.picture).pop().args, '-af');
    assert.strictEqual(a(), 'aresample=async=1');
    const s = JSON.parse(film()).streams; s[1].start_time = '12'; probeJson = film({ streams: s });
    await T.p.open(FILE, 0, {}); T.frame(1); await wait(30); assert.strictEqual(a(), 'aresample=async=1:first_pts=0'); T.p.stop();
});

test('sound: little of it on its way, the volume at once, nothing left behind', async () => {
    started.length = 0; let vol = 1; const src = new PassThrough({ highWaterMark: 1 << 20 }), out = new AudioOut({ bin: '/x', log: { info() {} } });
    out.route = 'direct'; const s = out.start({ dev: 'd', outch: 2 }, src, 60, () => vol); await wait(20);
    const pcm = started.pop(), got = []; pcm.stdin.on('data', (d) => got.push(d)); const n = () => got.reduce((x, d) => x + d.length, 0) / 4;
    const b = Buffer.alloc(48000 * 4 + 3); for (let i = 0; i + 1 < b.length; i += 2) b.writeInt16LE(30000, i); src.write(b); src.write(b.slice(0, 1));
    pcm.stdout.write('open 48000 2 3072 1024\n'); await wait(30);
    assert(n() >= 14400 && n() <= 14400 + 2400, 'about 0.3 s sent: ' + n());
    vol = 2; pcm.stdout.write('pos 9600\n'); await wait(30); const all = Buffer.concat(got);
    assert(n() <= 24000 + 2400); assert.strictEqual(all.readInt16LE(0), 30000); assert.strictEqual(all.readInt16LE(all.length - 2), 32767);
    s.stop(); src.write(b); src.end(); let ended = false; src.on('end', () => { ended = true; }); await wait(30); assert(ended, 'the decoder\'s pipe is read to its end');
});

test('subtitle files: blank lines, drawings, encodings', async () => {
    const read = async (b) => { const f = FILE + '.srt'; fs.writeFileSync(f, b); const c = await parseFile(f); fs.unlinkSync(f); return c.map((x) => x.lines); };
    const srt = (t) => '1\r\n00:00:01,000 --> 00:00:03,000\r\n' + t + '\r\n\r\n2\r\n00:00:04,000 --> 00:00:05,000\r\nB\r\n';
    assert.deepStrictEqual(await read(srt('A\r\n \r\nmore')), [['A', 'more'], ['B']]);
    assert.deepStrictEqual(await read(Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(srt('caf\u00e9'), 'utf16le')])), [['caf\u00e9'], ['B']]);
    assert.deepStrictEqual(await read(Buffer.concat([Buffer.from([0xfe, 0xff]), Buffer.from(srt('caf\u00e9'), 'utf16le').swap16()])), [['caf\u00e9'], ['B']]);
    assert.deepStrictEqual(await read(Buffer.from(srt('Don\x92t, caf\xe9'), 'latin1')), [['Don\u2019t, caf\u00e9'], ['B']]);
    assert.deepStrictEqual(await read(Buffer.concat([Buffer.from(srt('caf\u00e9 \u00fc')), Buffer.from([0xff])])), [['caf\u00e9 \u00fc'], ['B', '\ufffd']]);
    assert.deepStrictEqual(clean(['{\\p1}m 0 0 l 100 0{\\p0}Sign', 'm 0 0 l 100 0 100 50 0 50', 'a\\hb\\Nc', '{\\pos(1,2)}x', 'my 2 cents']), ['Sign', 'a b c', 'x']);
    const p = new SrtParser(), t = process.hrtime(); p.push('{'.repeat(300000) + '\n\n' + '1'.repeat(300000) + '\n\n'); assert(process.hrtime(t)[0] < 1, 'a broken file does not hold the app up');
});

test('letters: those there are stay, the others come as near as they can', () => {
    assert.strictEqual(letters('Am\u00e9lie \u2013 \u201cDon\u2019t\u201d \u0411\u0440\u0430\u0442 \u0395\u03bb \u266a'), 'Am\u00e9lie \u2013 \u201cDon\u2019t\u201d \u0411\u0440\u0430\u0442 \u0395\u03bb \u266a');
    assert.strictEqual(letters('Ame\u0301lie'), 'Am\u00e9lie');          // as a Mac writes it on a stick
    assert.strictEqual(letters('Ti\u1ebfng\u00a0Vi\u1ec7t\u200b'), 'Tieng Viet');
});

test('the sound service takes no device with settings of its own', async () => {
    const c = fs.readFileSync(path.join(ROOT, 'third_party', 'ffmpeg', 'mgu-pcm.c'), 'utf8');
    assert(/const int ok = [^;]*allowed\(p\.dev\)/.test(c));
    const { DEVICES } = require(path.join(APP, 'audio')); Object.keys(DEVICES).forEach((k) => assert(/^(default|plug:smartx:[A-Za-z0-9_]+)$/.test(DEVICES[k].dev), DEVICES[k].dev));
    const a = fs.readFileSync(path.join(APP, 'bin', 'mgu-pcm')), b = fs.readFileSync(path.join(ROOT, 'kit', 'movies-audio', 'mgu-pcm'));
    assert(a.equals(b), 'the app and the service carry the same program'); assert(a.indexOf('plug:smartx:') > 0, 'built from this source');
    assert(fs.readFileSync(path.join(APP, 'bin', 'ffmpeg')).indexOf('mov_text') > 0);
});

(async () => {
    let bad = 0;
    for (const [name, fn] of tests) {
        try { await fn(); console.log('ok    ' + name); } catch (e) { bad++; console.log('FAIL  ' + name + '\n' + (e && e.stack)); }
    }
    console.log(bad ? 'movies player: ' + bad + ' FAILED' : 'movies player: ok');
    process.exit(bad ? 1 : 0);
})();
