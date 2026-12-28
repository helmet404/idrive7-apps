'use strict';
/**
 * subs.js - text subtitles: SubRip (.srt) read into cues, and the cue for a moment.
 *
 *   const p = new SrtParser(); p.push(text); p.cues   // [{ a, b, lines }] seconds, as they come (a stream)
 *   parseFile(path) -> Promise<[{ a, b, lines }]>     // a .srt beside the film (UTF-8, UTF-16 with its mark, else Windows-1252)
 *   at(cues, t) -> lines | null
 *   sidecars(file) -> [path]                          // film.srt, film.en.srt, ...
 */
const fs = require('fs');
const path = require('path');

const TIME = /(\d+):(\d\d):(\d\d)[,.](\d{1,3})\s*-->\s*(\d+):(\d\d):(\d\d)[,.](\d{1,3})/;
const sec = (h, m, s, ms) => Number(h) * 3600 + Number(m) * 60 + Number(s) + Number((ms + '00').slice(0, 3)) / 1000;

// ASS drawings: {\p1} commands {\p0}, or what a converter leaves of them ("m 0 0 l 100 0 100 50 0 50")
const DRAWN = /\{[^}]*\\p[1-9][^}]*\}.*?(\{[^}]*\\p0[^}]*\}|$)/g;
const SHAPE = /^\s*m(\s+-?[\d.]+){2}(\s+([mnlbspc]|-?[\d.]+))*\s*$/;

/** A subtitle's text as plain lines: no HTML tags, no ASS overrides ({\an8}...) or drawings, at most 3 lines. */
function clean(lines) {
    return lines.map((l) => l.replace(DRAWN, '').replace(/<[^>]*>/g, '').replace(/\{\\[^}]*\}/g, '').replace(/\\[Nnh]/g, ' ').replace(/&amp;/g, '&')
        .replace(/&lt;/g, '<').replace(/&gt;/g, '>').trim()).filter((l) => l && !SHAPE.test(l)).slice(0, 3);
}

class SrtParser {
    constructor(offset) { this.buf = ''; this.cues = []; this.offset = offset || 0; }
    /** More text; complete cues (a blank line after them) are added. */
    push(text) {
        this.buf += String(text).replace(/\r/g, '').replace(/^[ \t]+$/gm, '');       // (a line of spaces is a blank line)
        let i;
        while ((i = this.buf.indexOf('\n\n')) >= 0) {
            const block = this.buf.slice(0, i);
            this.buf = this.buf.slice(i + 2);
            this._block(block);
        }
    }
    end() { if (this.buf.trim()) this._block(this.buf); this.buf = ''; }
    _block(block) {
        const lines = block.split('\n').map((l) => l.slice(0, 1000));       // (a broken file's endless line would take seconds)
        const k = lines.findIndex((l) => TIME.test(l));
        if (k < 0) {
            // a blank line within a subtitle: the text after it belongs to it too (a number alone is the next one's)
            const c = this.cues[this.cues.length - 1], more = clean(lines);
            if (c && !/^\d*$/.test(more.join(''))) c.lines = c.lines.concat(more).slice(0, 3);
            return;
        }
        const m = TIME.exec(lines[k]);
        const text = clean(lines.slice(k + 1));
        if (!text.length) return;
        this.cues.push({ a: sec(m[1], m[2], m[3], m[4]) + this.offset, b: sec(m[5], m[6], m[7], m[8]) + this.offset, lines: text });
    }
}

// Windows-1252's 0x80 to 0x9f, where it is not Latin-1
const CP1252 = '\u20ac\u0081\u201a\u0192\u201e\u2026\u2020\u2021\u02c6\u2030\u0160\u2039\u0152\u008d\u017d\u008f'
    + '\u0090\u2018\u2019\u201c\u201d\u2022\u2013\u2014\u02dc\u2122\u0161\u203a\u0153\u009d\u017e\u0178';

/** buf as text: UTF-16 where its mark says so, UTF-8 if it is (its mark dropped), else Windows-1252. */
function decode(buf) {
    if (buf.length > 1 && buf[0] === 0xff && buf[1] === 0xfe) return buf.toString('utf16le', 2);
    if (buf.length > 1 && buf[0] === 0xfe && buf[1] === 0xff) return Buffer.from(buf.slice(2, buf.length & ~1)).swap16().toString('utf16le');
    let s = buf.toString('utf8');
    // (a stray byte or two in a UTF-8 file: still UTF-8)
    if ((s.match(/\ufffd/g) || []).length > (s.match(/[^\x00-\x7f\ufffd]/g) || []).length) s = buf.toString('latin1').replace(/[\x80-\x9f]/g, (c) => CP1252[c.charCodeAt(0) - 128]);
    return s.replace(/^\ufeff/, '');
}

function parseFile(file) {
    return new Promise((resolve) => {
        fs.readFile(file, (err, buf) => {
            if (err || buf.length > 8 * 1024 * 1024) { resolve([]); return; }
            const p = new SrtParser();
            p.push(decode(buf) + '\n\n');
            p.end();
            resolve(p.cues.sort((x, y) => x.a - y.a));
        });
    });
}

/** The lines showing at t (s), or null. cues sorted by start. */
function at(cues, t) {
    if (!cues || !cues.length) return null;
    // the last cue starting at or before t (binary search), then back over overlapping ones
    let lo = 0, hi = cues.length - 1, k = -1;
    while (lo <= hi) { const m = (lo + hi) >> 1; if (cues[m].a <= t) { k = m; lo = m + 1; } else hi = m - 1; }
    for (let i = k; i >= 0 && i > k - 4; i--) if (cues[i].b > t) return cues[i].lines;
    return null;
}

/** Subtitle files beside a film: same name with .srt, or with a language before it (film.en.srt). */
function sidecars(file, names) {
    const dir = path.dirname(file), base = path.basename(file).replace(/\.[^.]+$/, '').toLowerCase();
    const list = names || (() => { try { return fs.readdirSync(dir); } catch (e) { return []; } })();
    return list.filter((n) => {
        const l = n.toLowerCase();
        return l.slice(-4) === '.srt' && (l === base + '.srt' || (l.indexOf(base + '.') === 0 && l.length - base.length <= 14));
    }).sort().map((n) => path.join(dir, n));
}

module.exports = { SrtParser, parseFile, at, sidecars, clean };
