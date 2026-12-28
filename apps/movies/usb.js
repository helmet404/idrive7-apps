'use strict';
/**
 * usb.js - where the USB sticks are and what is on them.
 *
 * The head unit mounts a stick (udisks) read-only at /media/<label>, one folder of /media per stick; on
 * other Linux systems /run/media/<user>/<label> and /mnt/usb* are common. They are found in /proc/mounts:
 * a mount point under one of those folders, from a block device (/dev/sd*, /dev/mmcblk*) or a file system
 * sticks use (FAT, exFAT, NTFS). MOVIES_ROOTS (folders, ':' between them) adds folders of its own, for a
 * PC or the emulator; on a Mac the volumes in /Volumes count as sticks.
 *
 *   roots()            -> [{ path, label }]
 *   list(dir)          -> Promise<{ dirs: [{ name, path }], files: [{ name, path, size, mtime }], more }>
 */
const fs = require('fs');
const path = require('path');

/** Video files by their extension. */
const VIDEO = new Set(['mkv', 'mk3d', 'mp4', 'm4v', 'mov', 'qt', 'avi', 'divx', 'xvid', 'webm', 'mpg', 'mpeg', 'mpe', 'm1v', 'm2v',
    'vob', 'ts', 'm2ts', 'mts', 'tp', 'trp', 'wmv', 'asf', 'flv', 'f4v', '3gp', '3g2', 'ogv', 'ogm', 'rm', 'rmvb', 'dv', 'mxf', 'nut',
    'h264', '264', 'h265', '265', 'hevc', 'ivf']);
const FS = new Set(['vfat', 'msdos', 'fat', 'exfat', 'ntfs', 'ntfs3', 'fuseblk', 'texfat', 'tntfs', 'hfsplus', 'ext2', 'ext3', 'ext4', 'iso9660', 'udf']);
const UNDER = ['/media/', '/run/media/', '/mnt/'];
// folders a stick carries that are no one's movies
const SKIP = new Set(['system volume information', '$recycle.bin', 'recycler', 'lost+found', '.trashes', '.spotlight-v100', '.fseventsd']);
const MAX_ENTRIES = 3000;

/** /proc/mounts escapes a space, tab, newline and backslash as \040 \011 \012 \134. */
const unescape = (s) => s.replace(/\\([0-7]{3})/g, (m, o) => String.fromCharCode(parseInt(o, 8)));

function fromMounts(text) {
    const out = [];
    String(text).split('\n').forEach((line) => {
        const f = line.split(' ');
        if (f.length < 3) return;
        const dev = unescape(f[0]), mnt = unescape(f[1]), type = f[2];
        if (!UNDER.some((u) => mnt.indexOf(u) === 0) || mnt.length <= 7) return;
        if (!/^\/dev\/(sd|mmcblk|nvme|vd)/.test(dev) && !FS.has(type)) return;
        if (out.some((r) => r.path === mnt)) return;
        out.push({ path: mnt, label: path.basename(mnt), fs: type });
    });
    return out;
}

function roots() {
    let found = [];
    try { found = fromMounts(fs.readFileSync('/proc/mounts', 'utf8')); } catch (e) { /* not Linux */ }
    String(process.env.MOVIES_ROOTS || '').split(':').filter(Boolean).forEach((p) => {
        try { if (fs.statSync(p).isDirectory() && !found.some((r) => r.path === p)) found.push({ path: p, label: path.basename(p) || p }); } catch (e) { /* gone */ }
    });
    if (process.platform === 'darwin' && !process.env.MOVIES_ROOTS) {
        try {
            fs.readdirSync('/Volumes').forEach((n) => {
                const p = path.join('/Volumes', n);
                // the system disk is a link to /
                try { if (!fs.lstatSync(p).isSymbolicLink() && fs.statSync(p).isDirectory()) found.push({ path: p, label: n }); } catch (e) { /* gone */ }
            });
        } catch (e) { /* none */ }
    }
    return found;
}

function ext(name) {
    const i = name.lastIndexOf('.');
    return i > 0 ? name.slice(i + 1).toLowerCase() : '';
}
const isVideo = (name) => VIDEO.has(ext(name));

/** Natural order: "Episode 2" before "Episode 10", case ignored. */
function natural(a, b) {
    const x = a.toLowerCase(), y = b.toLowerCase();
    const re = /(\d+)|(\D+)/g;
    const ax = x.match(re) || [], bx = y.match(re) || [];
    for (let i = 0; i < Math.min(ax.length, bx.length); i++) {
        const p = ax[i], q = bx[i];
        if (p === q) continue;
        const pn = /^\d/.test(p), qn = /^\d/.test(q);
        if (pn && qn) { const d = Number(p) - Number(q); if (d) return d; continue; }
        return p < q ? -1 : 1;
    }
    return ax.length - bx.length;
}

const stat = (p) => new Promise((res) => fs.stat(p, (e, s) => res(e ? null : s)));

/** The folders and video files in dir (hidden ones and macOS' ._ files left out), each sorted by name. */
function list(dir) {
    return new Promise((resolve, reject) => {
        fs.readdir(dir, (err, names) => {
            if (err) { reject(err); return; }
            names = names.filter((n) => n[0] !== '.' && !SKIP.has(n.toLowerCase()));
            const more = names.length > MAX_ENTRIES;
            // stat only what may be shown: folders (no extension, or any) and video files
            const todo = names.slice(0, MAX_ENTRIES);
            const dirs = [], files = [];
            let i = 0;
            const next = () => {
                if (i >= todo.length) {
                    dirs.sort((a, b) => natural(a.name, b.name));
                    files.sort((a, b) => natural(a.name, b.name));
                    resolve({ dirs, files, more });
                    return;
                }
                // a few at a time: a stick answers slowly, but not much faster with more at once
                const batch = todo.slice(i, i + 16);
                i += batch.length;
                Promise.all(batch.map((n) => {
                    const p = path.join(dir, n);
                    return stat(p).then((s) => {
                        if (!s) return;
                        if (s.isDirectory()) dirs.push({ name: n, path: p });
                        else if (s.isFile() && isVideo(n)) files.push({ name: n, path: p, size: s.size, mtime: s.mtimeMs || +s.mtime });
                    });
                })).then(next, next);
            };
            next();
        });
    });
}

module.exports = { roots, list, isVideo, natural, fromMounts, VIDEO };
