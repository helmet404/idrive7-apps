'use strict';
/**
 * mgvf.js - the frame file the renderer shows a video from (kit/renderd/PROTOCOL.md "Video").
 *
 * /dev/shm/mgu-video-<name>: a 64-byte header, then NSLOT frames of w*h*3/2 bytes, I420. A frame goes to slot
 * (slot + 1) % NSLOT, then the header's slot is set, then seq + 1: the renderer reads seq and slot, then that slot,
 * so with 3 slots it never reads the one being written. The renderer opens the file when the app names it
 * (ctx.video.show) and keeps it open: it must be there first, and it stays (a new size is a new header).
 *
 *   const f = new FrameFile('movies');    // f.path
 *   f.size(w, h, { matrix: 1, full: 0 }); // before the first frame of a new size
 *   f.write(buf);                         // one I420 frame of w*h*3/2 bytes
 *   f.blank();                            // a black frame (nothing to show)
 *   f.close();                            // and the file is gone
 */
const fs = require('fs');
const os = require('os');
const path = require('path');

const MAGIC = 0x4656474d, HEAD = 64, NSLOT = 3;

/** Where frame files go: /dev/shm on the head unit (the renderer takes no other); elsewhere (a PC) the temp folder. */
function dir() {
    try { if (fs.statSync('/dev/shm').isDirectory()) return '/dev/shm'; } catch (e) { /* none */ }
    return os.tmpdir();
}

class FrameFile {
    constructor(name) {
        this.path = path.join(dir(), 'mgu-video-' + name);
        this.w = 0; this.h = 0; this.seq = 0; this.slot = 0; this.matrix = 0; this.full = 0;
        this.head = Buffer.alloc(HEAD);
        try { fs.unlinkSync(this.path); } catch (e) { /* none there */ }
        // 0644: the renderer (root) reads it; no one else needs to write it
        this.fd = fs.openSync(this.path, 'w+', 0o644);
        this.size(16, 16, {});
        this.blank();
    }
    get frameBytes() { return this.w * this.h * 3 / 2; }
    _head() {
        const b = this.head;
        b.fill(0);
        b.writeUInt32LE(MAGIC, 0); b.writeUInt32LE(1, 4);
        b.writeUInt32LE(this.w, 8); b.writeUInt32LE(this.h, 12);
        b.writeUInt32LE(this.seq >>> 0, 16); b.writeUInt32LE(this.slot, 20); b.writeUInt32LE(NSLOT, 24);
        b.writeUInt32LE(this.matrix, 28); b.writeUInt32LE(this.full, 32);
        fs.writeSync(this.fd, b, 0, HEAD, 0);
    }
    /** w x h frames from now on (even, 16..2048); colours: opts.matrix 1 BT.709 / 0 BT.601, opts.full 1 full range. */
    size(w, h, opts) {
        if (this.fd === null) return;
        const o = opts || {};
        w = Math.max(16, Math.min(2048, w & ~1)); h = Math.max(16, Math.min(2048, h & ~1));
        const matrix = o.matrix ? 1 : 0, full = o.full ? 1 : 0;
        if (w === this.w && h === this.h && matrix === this.matrix && full === this.full) return;
        const grow = w * h > this.w * this.h;
        this.w = w; this.h = h; this.matrix = matrix; this.full = full;
        // the slots first (a header with the new size over a short file would be read as a cut frame)
        if (grow) fs.ftruncateSync(this.fd, HEAD + NSLOT * this.frameBytes);
        this._head();
        if (!grow) fs.ftruncateSync(this.fd, HEAD + NSLOT * this.frameBytes);
    }
    /** One frame (buf: at least w*h*3/2 bytes of I420); off: where it starts in buf. */
    write(buf, off) {
        if (this.fd === null) return;
        const n = this.frameBytes, slot = (this.slot + 1) % NSLOT;
        fs.writeSync(this.fd, buf, off || 0, n, HEAD + slot * n);
        this.slot = slot;
        const b = this.head;
        b.writeUInt32LE(slot, 20);
        fs.writeSync(this.fd, b, 20, 4, 20);
        this.seq = (this.seq + 1) >>> 0;
        b.writeUInt32LE(this.seq, 16);
        fs.writeSync(this.fd, b, 16, 4, 16);
    }
    /** A black frame of the current size (Y 16, U and V 128: limited range black). */
    blank() {
        const ys = this.w * this.h, b = Buffer.alloc(this.frameBytes, 128);
        b.fill(this.full ? 0 : 16, 0, ys);
        this.write(b, 0);
    }
    close() {
        if (this.fd === null) return;
        try { fs.closeSync(this.fd); } catch (e) { /* gone */ }
        this.fd = null;
        try { fs.unlinkSync(this.path); } catch (e) { /* gone */ }
    }
}

module.exports = { FrameFile, NSLOT, HEAD };
