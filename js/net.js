// Phone-to-phone link via WebRTC (PeerJS). The free PeerJS cloud server is only used to
// introduce the two phones; game data then flows directly between them.
// Includes a simple clock sync so both phones agree on when the ball lands.

const PREFIX = 'ghostpong-v1-';

export function randomCode() {
  const A = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
  return Array.from({ length: 4 }, () => A[Math.floor(Math.random() * A.length)]).join('');
}

export class Net {
  constructor() {
    this.peer = null; this.conn = null; this.isHost = false;
    this.offset = 0; this.bestRtt = Infinity; this.rtt = null;
    this.onMessage = null; this.onOpen = null; this.onClose = null;
    this.closed = false;
  }

  host(code) {
    this.isHost = true;
    return new Promise((resolve, reject) => {
      this.peer = new window.Peer(PREFIX + code);
      this.peer.on('open', () => resolve(code));
      this.peer.on('error', (e) => { if (!this.conn) reject(e); });
      this.peer.on('connection', (c) => {
        if (this.conn) { c.close(); return; }
        this._setup(c);
      });
    });
  }

  join(code) {
    this.isHost = false;
    return new Promise((resolve, reject) => {
      let done = false;
      const fail = (e) => { if (!done) { done = true; reject(e); } };
      this.peer = new window.Peer();
      this.peer.on('error', fail);
      this.peer.on('open', () => {
        const c = this.peer.connect(PREFIX + code, { reliable: true });
        this._setup(c, () => { done = true; resolve(); });
      });
      setTimeout(() => fail(new Error('timeout')), 15000);
    });
  }

  _setup(c, onReady) {
    this.conn = c;
    c.on('open', () => { this._startSync(); onReady?.(); this.onOpen?.(); });
    c.on('data', (d) => this._data(d));
    const closed = () => { if (!this.closed) { this.closed = true; this.onClose?.(); } };
    c.on('close', closed);
    c.on('error', closed);
  }

  _startSync() {
    if (this.isHost) return;                  // host clock is the reference
    const ping = () => this.send({ type: '_ping', t0: performance.now() });
    let n = 0;
    const burst = setInterval(() => { ping(); if (++n >= 12) clearInterval(burst); }, 120);
    this.syncTimer = setInterval(() => { this.bestRtt *= 1.15; ping(); }, 2000);
  }

  _data(d) {
    if (!d || typeof d !== 'object') return;
    if (d.type === '_ping') { this.send({ type: '_pong', t0: d.t0, t1: performance.now() }); return; }
    if (d.type === '_pong') {
      const rtt = performance.now() - d.t0;
      this.rtt = rtt;
      if (rtt <= this.bestRtt) { this.bestRtt = rtt; this.offset = d.t1 - (d.t0 + rtt / 2); }
      return;
    }
    this.onMessage?.(d);
  }

  send(o) { if (this.conn && this.conn.open) this.conn.send(o); }
  toShared(local) { return local + (this.isHost ? 0 : this.offset); }
  toLocal(shared) { return shared - (this.isHost ? 0 : this.offset); }

  close() {
    this.closed = true;
    clearInterval(this.syncTimer);
    try { this.conn?.close(); } catch { /* ignore */ }
    try { this.peer?.destroy(); } catch { /* ignore */ }
  }
}
