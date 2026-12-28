'use strict';
/**
 * letters.js - names and texts of the user's own (film and folder names, subtitles) in letters the app has: its own
 * atlases (fonts/: Latin with its accents, Greek, Cyrillic, typographic quotes) as they are; an accent they have not
 * (Vietnamese) is left off; anything else stays, and shows as "?".
 */
const fonts = require('./kit/fonts');

const LIKE = { '\u00a0': ' ', '\u2002': ' ', '\u2003': ' ', '\u2009': ' ', '\u200a': ' ', '\u202f': ' ', '\u3000': ' ', '\t': ' ',
    '\u2010': '-', '\u2011': '-', '\u2012': '–', '\u2212': '-', '\u2032': "'", '\u2033': '"', '\u201b': "'", '\u201f': '"', '\u02bc': "'",
    '\u266c': '\u266b', '\u2044': '/', '\ufb01': 'fi', '\ufb02': 'fl' };
// marks that take no room: joiners, writing directions, a byte order mark, a soft hyphen
const NONE = /[\u00ad\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufe0e\ufe0f\ufeff]/g;
const known = new Map();             // character -> what is drawn

function one(ch) {
    let to = known.get(ch);
    if (to !== undefined) return to;
    if (fonts.covers('label', ch)) to = ch;
    else if (LIKE[ch] !== undefined) to = LIKE[ch];
    else {
        const bare = ch.normalize('NFD').replace(/[\u0300-\u036f]/g, '');
        to = bare !== ch && fonts.covers('label', bare) ? bare : ch;
    }
    known.set(ch, to);
    return to;
}

/** s as it can be drawn. */
function letters(s) {
    s = String(s);
    if (/^[\x20-\x7e]*$/.test(s)) return s;
    // (NFC: a Mac writes "é" on a stick as "e" and an accent)
    return Array.from(s.normalize('NFC').replace(NONE, '')).map(one).join('');
}

module.exports = { letters };
