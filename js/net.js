// Online play through our own server (Cloudflare): every phone keeps one WebSocket to the
// room for its 4-letter code. No phone-to-phone link, so it works on any Wi-Fi or mobile data.
// Same rules as before: the host is the hub. A message goes to everyone else in the room;
// `private` ones only to the host. Every phone syncs its clock to the server.

export const MAX_PLAYERS = 6;
const SERVER = location.hostname.endsWith('github.io') ? 'https://ghost-pong.maksmalenica.workers.dev' : location.origin;
const WS_BASE = SERVER.replace(/^http/, 'ws');

export function randomCode() {
  const A = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
  return Array.from({ length: 4 }, () => A[Math.floor(Math.random() * A.length)]).join('');
}

export function devicePid() {
  let id = localStorage.getItem('gp.pid');
  if (!id) { id = Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4); localStorage.setItem('gp.pid', id); }
  return id;
}

export class Net {
  constructor() {
    this.ws = null; this.isHost = false; this.myId = null; this.code = null;
    this.players = new Set();        // host: guest pids
    this.offset = 0; this.bestRtt = Infinity; this.rtt = null;
    this.onMessage = null;           // (msg) => void   (msg.from = sender pid)
    this.onPeerLeft = null;          // host: (pid) => void
    this.onClosed = null;            // host gone / connection lost
    this.closed = false;
    this.steps = { server: null, room: null };
  }

  _open(code, role, name) {
    this.code = code; this.isHost = role === 'host';
    // a fresh id per connection, so two tabs on one device are two players
    const pid = devicePid() + '-' + Math.random().toString(36).slice(2, 6);
    return new Promise((resolve, reject) => {
      let done = false;
      const fail = (e) => { if (!done) { done = true; reject(e); try { this.ws?.close(); } catch { /* */ } } };
      let ws;
      try { ws = this.ws = new WebSocket(`${WS_BASE}/ws/${code}?role=${role}&pid=${encodeURIComponent(pid)}&name=${encodeURIComponent(name || '')}`); }
      catch (e) { this.steps.server = false; fail({ type: 'network', message: String(e) }); return; }
      ws.onopen = () => { this.steps.server = true; };
      ws.onmessage = (ev) => {
        let d; try { d = JSON.parse(ev.data); } catch { return; }
        this.seen = performance.now();
        if (d.type === '_welcome') {
          this.myId = d.pid; this.steps.room = true; done = true;
          this._startSync(); resolve(code); return;
        }
        if (d.type === '_error') { if (d.error === 'peer-unavailable') this.steps.room = false; fail({ type: d.error }); return; }
        this._handle(d);
      };
      ws.onerror = () => { if (this.steps.server === null) this.steps.server = false; fail({ type: 'network' }); };
      ws.onclose = () => {
        if (this.steps.server === null) this.steps.server = false;
        fail({ type: 'network' });
        this._lost();
      };
      setTimeout(() => fail({ type: 'timeout' }), 12000);
    });
  }

  host(code, name) { return this._open(code, 'host', name); }
  join(code, name) { return this._open(code, 'guest', name); }

  _handle(d) {
    if (d.type === '_pong') {
      const rtt = performance.now() - d.t0;
      this.rtt = rtt;
      // server time (ms since epoch) vs. this phone's performance.now()
      if (rtt <= this.bestRtt) { this.bestRtt = rtt; this.offset = d.t1 - (d.t0 + rtt / 2); }
      return;
    }
    if (d.type === '_left') { this.players.delete(d.pid); this.onPeerLeft?.(d.pid); return; }
    if (d.type === '_hostgone') { this._lost(); return; }
    if (this.isHost && d.from) this.players.add(d.from);
    this.onMessage?.(d);
  }

  _lost() {
    if (this.closed || !this.myId) return;
    this.closed = true;
    this._stop();
    this.onClosed?.();
  }

  _send(m) { if (this.ws?.readyState === 1) { this.ws.send(JSON.stringify(m)); return true; } return false; }

  _startSync() {
    const ping = () => this._send({ type: '_ping', t0: performance.now() });
    let n = 0;
    ping();
    this.burst = setInterval(() => { ping(); if (++n >= 12) clearInterval(this.burst); }, 120);
    this.syncTimer = setInterval(() => { this.bestRtt *= 1.15; ping(); }, 2000);
    this.seen = performance.now();
    this.watch = setInterval(() => { if (performance.now() - this.seen > 10000) this._lost(); }, 1000);
  }

  _stop() { clearInterval(this.burst); clearInterval(this.syncTimer); clearInterval(this.watch); }

  // Game event to every other phone (NOT delivered to yourself).
  broadcast(msg) { msg.from = this.myId; this._send(msg); }
  // Guest -> host only (e.g. "hello").
  toHost(msg) { msg.private = true; this._send(msg); }
  // A line in the server's log for this room.
  log(what, data) { this._send({ type: '_log', what, data }); }

  get guestCount() { return this.players.size; }
  toShared(local) { return local + this.offset; }
  toLocal(shared) { return shared - this.offset; }

  close() {
    this.closed = true;
    this._stop();
    try { this.ws?.close(1000, 'bye'); } catch { /* ignore */ }
  }
}
