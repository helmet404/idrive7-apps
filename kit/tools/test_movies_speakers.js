'use strict';
// apps/movies/speakers.js against a small audio manager: node kit/tools/test_movies_speakers.js
const assert = require('assert'), fs = require('fs'), os = require('os'), path = require('path');
const { Speakers, COMMAND, ROUTING, SOURCE, SINK } = require('../../apps/movies/speakers');
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const log = { info() {}, warn() {} };

function manager(o) {
    const am = Object.assign({ next: 10, list: [], calls: [], available: false, refuse: false, up: true }, o);
    am.signals = {
        proxy: async (iface) => ({ iface }),
        onAvailable: async (p, fn) => { if (am.up) fn(true); },
        call: async (p, m, a) => {
            am.calls.push(m + (a.mainConnectionID !== undefined ? ' ' + a.mainConnectionID : a.availability ? ' ' + a.availability.availability : ''));
            if (m === 'getListMainConnections') { assert.strictEqual(p.iface, COMMAND); return { error: 'E_OK', listConnections: am.list.slice() }; }
            if (m === 'connect') {
                assert.deepStrictEqual(a, { sourceID: SOURCE, sinkID: SINK });
                if (am.refuse || !am.available) return { amError: 'E_NOT_POSSIBLE', mainConnectionID: 0 };
                const id = am.next++;
                am.list.push({ mainConnectionID: id, sourceID: SOURCE, sinkID: SINK });
                return { amError: 'E_OK', mainConnectionID: id };
            }
            if (m === 'disconnect') { am.list = am.list.filter((x) => x.mainConnectionID !== a.mainConnectionID); return { amError: 'E_OK' }; }
            assert.strictEqual(p.iface, ROUTING);
            am.available = a.availability.availability === 'A_AVAILABLE';
            return {};
        },
    };
    return am;
}
const file = path.join(os.tmpdir(), 'movies-speakers-' + process.pid + '.json');
const make = (am, o) => new Speakers(Object.assign({ signals: am.signals, log, file, boot: 'b1', lookMs: 20, findMs: 60 }, o));
const radio = { mainConnectionID: 3, sourceID: 5, sinkID: SINK };

(async () => {
    // a film: connected once, kept over a seek, the source as it was after it; the radio's connection untouched
    let am = manager({ list: [radio] }), sp = make(am);
    assert.strictEqual(await sp.use(500), true);
    assert.ok(am.available && am.list.some((x) => x.sourceID === SOURCE) && fs.existsSync(file));
    assert.strictEqual(await sp.use(500), true);
    assert.strictEqual(am.calls.filter((c) => c === 'connect').length, 1);
    await sp.release();
    assert.deepStrictEqual(am.list, [radio]);
    assert.ok(!am.available && !sp.connected && !fs.existsSync(file));

    // stop and play at once: still ours, and still looked after
    await sp.use(500);
    sp.release(); await sp.use(500);
    assert.ok(sp.connected);
    let lost = 0; sp.on('lost', () => { lost++; });
    // the driver picks the radio: told once, not taken back, taken again at the next play
    am.list = [radio];
    await wait(80);
    assert.strictEqual(lost, 1);
    assert.ok(!sp.connected && !sp.wanted);
    await wait(60);
    assert.deepStrictEqual(am.list, [radio]);
    assert.strictEqual(await sp.use(500), true);
    await sp.release();

    // a connection already on the source is replaced
    am = manager({ list: [{ mainConnectionID: 7, sourceID: SOURCE, sinkID: SINK }] }); sp = make(am);
    assert.strictEqual(await sp.use(500), true);
    assert.deepStrictEqual(am.list.map((x) => x.mainConnectionID), [10]);

    // the app crashed there (its file stays): the next start ends the connection; not one of an earlier start of the unit
    clearInterval(sp.timer);
    await make(am, { boot: 'b2' }).tidy();
    assert.strictEqual(am.list.length, 1);
    await make(am).tidy();
    assert.strictEqual(am.list.length, 0);
    assert.ok(!fs.existsSync(file));

    // refused: false, the source unavailable again, the reason kept, the next try works
    am = manager({ refuse: true }); sp = make(am);
    assert.strictEqual(await sp.use(500), false);
    assert.ok(/did not give/.test(sp.error) && !am.available);
    am.refuse = false;
    assert.strictEqual(await sp.use(500), true);
    await sp.release();

    // no audio manager: false in time, no exception; found later: works
    am = manager({ up: false }); sp = make(am);
    const t = Date.now();
    assert.strictEqual(await sp.use(30), false);
    assert.ok(Date.now() - t < 55);
    await wait(80); am.up = true;
    assert.strictEqual(await sp.use(500), true);
    await sp.release();
    console.log('movies speakers: ok');
})().catch((e) => { console.error(e); process.exit(1); });
