'use strict';
/**
 * speakers.js - the way from the sound device to the car's speakers (iDrive 7).
 *
 * mgu-pcm writes a film's sound into the head unit's SmartX input for CarLife. That input is heard only while the
 * car's audio manager (GENIVI, over SOME/IP) has its source connected to the main speakers: without that the device
 * takes one buffer and no more. CarLife itself is not used in most countries, so its source is marked unavailable
 * until a player asks for it. What a film needs, in order: the source marked available, one connection
 * 287 -> 1024, and that connection ended after the film (the car then has its own source back).
 *
 *   const sp = new Speakers({ signals: ctx.signals, log, file });   // file: keeps the connection's id over a crash
 *   await sp.use(4000)     // true: connected (at most that long; it goes on connecting after)
 *   sp.release()           // the film stopped
 *   sp.on('lost')          // the car gave the speakers to another source (the radio picked in the car's menu)
 *   sp.wanted, sp.connected, sp.error
 *
 * Source, sink and the calls: as the community's players use them on iDrive 7 (README, Sources).
 */
const fs = require('fs');
const EventEmitter = require('events');

const COMMAND = 'org.genivi.am.commandinterface.CommandControl';
const ROUTING = 'org.genivi.am.routinginterface.RoutingControlObserver';
const SOURCE = 287, SINK = 1024;
const FIND_MS = 5000;          // a new proxy finds the audio manager within this
const LOOK_MS = 2000;          // how often the connection is looked for while it is ours

const ok = (r) => !!r && (r.amError === 'E_OK' || r.amError === 0 || (r.amError && r.amError.value === 0)) && r.mainConnectionID != null;
const readBoot = () => { try { return fs.readFileSync('/proc/sys/kernel/random/boot_id', 'utf8').trim(); } catch (e) { return ''; } };

class Speakers extends EventEmitter {
    constructor(o) {
        super();
        this.signals = o.signals; this.log = o.log; this.file = o.file;
        this.lookMs = o.lookMs || LOOK_MS; this.findMs = o.findMs || FIND_MS;
        this.boot = o.boot !== undefined ? o.boot : readBoot();
        this.id = null;              // our connection
        this.wanted = false;
        this.error = null;
        this.command = null; this.routing = null;
        this.q = Promise.resolve();  // one thing at a time, in order
        this.timer = null;
    }
    get connected() { return this.id !== null; }

    /** Connects (or finds itself connected). true once the speakers are ours, false when not within ms. */
    use(ms) {
        this.wanted = true;
        const job = this._do(() => this._connect()).then(() => this.connected);
        return Promise.race([job, new Promise((res) => { const t = setTimeout(() => res(false), ms); job.then(() => clearTimeout(t)); })]);
    }
    release() {
        this.wanted = false;
        return this._do(() => this._disconnect());
    }

    /** At the app's start: ends a connection a crash left (the car would stay silent with it). */
    tidy() { return this._saved() === null ? Promise.resolve() : this._do(() => this._ready()); }

    _do(fn) {
        this.q = this.q.then(fn).catch((e) => {
            this.error = e && e.message ? e.message : String(e);
            this.log.warn('movies: speakers: ' + this.error);
        });
        return this.q;
    }

    async _proxy(iface) {
        const p = await this.signals.proxy(iface, '1');
        // calls fail until the provider is found
        await new Promise((res, rej) => {
            const t = setTimeout(() => rej(new Error('the car\'s audio manager does not answer')), this.findMs);
            Promise.resolve(this.signals.onAvailable(p, (a) => { if (a) { clearTimeout(t); res(); } })).catch(rej);
        });
        return p;
    }
    async _ready() {
        if (this.command && this.routing) return;
        const c = await this._proxy(COMMAND), r = await this._proxy(ROUTING);
        this.command = c; this.routing = r;
        // a connection a crash of this app left. Only of this start of the head unit: the audio manager numbers its
        // connections anew at every start
        const left = this._saved();
        if (left !== null) {
            if ((await this._list()).some((x) => x.mainConnectionID === left)) await this._end(left);
            this._save(null);
        }
    }
    _call(p, method, args) { return this.signals.call(p, method, args); }
    async _list() {
        const r = await this._call(this.command, 'getListMainConnections', {});
        const l = Array.isArray(r) ? r : Object.keys(r || {}).map((k) => r[k]).find(Array.isArray) || [];
        return l.filter((x) => x && x.sourceID === SOURCE);
    }
    async _end(id) {
        const r = await this._call(this.command, 'disconnect', { mainConnectionID: id });
        this.log.info('movies: speakers: connection ' + id + ' ended ' + JSON.stringify(r));
    }
    _available(on) {
        return this._call(this.routing, 'hookSourceAvailablityStatusChange',      // (the interface's own spelling)
            { sourceID: SOURCE, availability: { availability: on ? 'A_AVAILABLE' : 'A_UNAVAILABLE', availabilityReason: 0 } });
    }

    async _connect() {
        if (!this.wanted) return;
        this.error = null;
        await this._ready();
        const there = await this._list();
        if (this.id !== null && there.some((x) => x.mainConnectionID === this.id)) return;
        this.id = null;
        // another connection of the source: the car's own (it brings its last source back at a start; the device is
        // not heard through that one) or another player's. The film just started is what the driver wants to hear
        for (const x of there) await this._end(x.mainConnectionID);
        await this._available(true);
        const r = await this._call(this.command, 'connect', { sourceID: SOURCE, sinkID: SINK });
        this.log.info('movies: speakers: connect ' + JSON.stringify(r));
        if (!ok(r)) {
            await this._available(false);
            throw new Error('the car did not give the speakers (' + JSON.stringify(r) + ')');
        }
        this.id = r.mainConnectionID;
        this._save(this.id);
        clearInterval(this.timer);
        this.timer = setInterval(() => this._do(() => this._look()), this.lookMs);
    }
    async _disconnect() {
        if (this.wanted || this.id === null) return;
        clearInterval(this.timer); this.timer = null;
        const id = this.id;
        this.id = null;
        await this._end(id);
        this._save(null);
        if (!(await this._list()).some((x) => x.mainConnectionID !== id)) await this._available(false);
    }
    /** Ours gone: the car connected something else. Not taken back until the next use(). */
    async _look() {
        if (this.id === null) return;
        if ((await this._list()).some((x) => x.mainConnectionID === this.id)) return;
        this.log.info('movies: speakers: connection ' + this.id + ' is gone: the car plays another source');
        clearInterval(this.timer); this.timer = null;
        this.id = null; this.wanted = false;
        this._save(null);
        this.emit('lost');
    }

    _saved() {
        try {
            const j = JSON.parse(fs.readFileSync(this.file, 'utf8'));
            return j.boot && j.boot === this.boot && j.id != null ? j.id : null;
        } catch (e) { return null; }
    }
    _save(id) {
        if (!this.file) return;
        try { if (id === null) fs.unlinkSync(this.file); else fs.writeFileSync(this.file, JSON.stringify({ id, boot: this.boot })); } catch (e) { /* none there, or not writable */ }
    }
}

module.exports = { Speakers, COMMAND, ROUTING, SOURCE, SINK };
