// Phone-to-phone link via WebRTC (PeerJS). The free PeerJS cloud server only introduces
// the phones; game data then flows directly between them.
// Star layout: every guest connects to the host; the host relays game events to everyone,
// so all phones see the same events in the same order. Guests sync their clock to the host.

const PREFIX = 'ghostpong-v2-';
export const MAX_PLAYERS = 6;

export function randomCode() {
  const A = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
  return Array.from({ length: 4 }, () => A[Math.floor(Math.random() * A.length)]).join('');
}

export class Net {
  constructor() {
    this.peer = null; this.isHost = false; this.myId = null;
    this.conns = new Map();          // host: pid -> connection
    this.lastSeen = new Map();       // host: pid -> last message time
    this.hostConn = null;            // guest: connection to host
    this.offset = 0; this.bestRtt = Infinity; this.rtt = null;
    this.onMessage = null;           // (msg) => void   (msg.from = sender pid)
    this.onPeerLeft = null;          // host: (pid) => void
    this.onClosed = null;            // guest: host gone
    this.closed = false;
  }

  host(code) {
    this.isHost = true;
    return new Promise((resolve, reject) => {
      this.peer = new window.Peer(PREFIX + code);
      this.peer.on('open', (id) => { this.myId = id; resolve(code); });
      this.peer.on('error', (e) => { if (!this.myId) reject(e); });
      this.peer.on('connection', (c) => {
        c.on('open', () => {
          if (this.conns.size >= MAX_PLAYERS - 1) { c.send({ type: 'full' }); setTimeout(() => c.close(), 300); return; }
          this.conns.set(c.peer, c);
          this.lastSeen.set(c.peer, performance.now());
        });
        c.on('data', (d) => { this.lastSeen.set(c.peer, performance.now()); this._fromGuest(c.peer, d); });
        c.on('close', () => this._drop(c.peer));
        c.on('error', () => this._drop(c.peer));
      });
      // Heartbeat: guests ping every 2s. WebRTC itself can take 30s+ to notice a vanished phone.
      this.watch = setInterval(() => {
        const now = performance.now();
        for (const [pid, t] of this.lastSeen) if (now - t > 10000) this._drop(pid);
      }, 1000);
    });
  }

  join(code) {
    this.isHost = false;
    return new Promise((resolve, reject) => {
      let done = false;
      const fail = (e) => { if (!done) { done = true; reject(e); } };
      this.steps = { server: null, room: null, link: null, ice: '' };
      this.peer = new window.Peer();
      this.peer.on('error', (e) => { if (e?.type === 'peer-unavailable') this.steps.room = false; if (this.steps.server === null) this.steps.server = false; fail(e); });
      this.peer.on('open', (id) => {
        this.myId = id;
        this.steps.server = true;
        const c = this.peer.connect(PREFIX + code, { reliable: true });
        // watch the direct phone-to-phone link (this is what fails on some mobile networks)
        const watchIce = () => {
          const pc = c.peerConnection;
          if (!pc) { setTimeout(watchIce, 200); return; }
          pc.addEventListener('iceconnectionstatechange', () => {
            this.steps.ice = pc.iceConnectionState;
            if (pc.iceConnectionState !== 'new') this.steps.room = true;   // the host answered: the room exists
            if (pc.iceConnectionState === 'failed') { this.steps.link = false; fail({ type: 'link-failed' }); }
          });
        };
        watchIce();
        c.on('open', () => { this.steps.room = true; this.steps.link = true; this.hostConn = c; this._startSync(); done = true; resolve(); });
        c.on('data', (d) => this._fromHost(d));
        const gone = () => { if (!this.closed) { this.closed = true; this.onClosed?.(); } };
        c.on('close', gone);
        c.on('error', gone);
      });
      setTimeout(() => fail(new Error('timeout')), 15000);
    });
  }

  _drop(pid) {
    this.lastSeen.delete(pid);
    const c = this.conns.get(pid);
    if (!c) return;
    this.conns.delete(pid);
    try { c.close(); } catch { /* ignore */ }
    this.onPeerLeft?.(pid);
  }

  _fromGuest(pid, d) {
    if (!d || typeof d !== 'object') return;
    if (d.type === '_ping') { this._sendTo(pid, { type: '_pong', t0: d.t0, t1: performance.now() }); return; }
    d.from = pid;
    if (!d.private) for (const [id, c] of this.conns) if (id !== pid && c.open) c.send(d);
    this.onMessage?.(d);
  }

  _fromHost(d) {
    if (!d || typeof d !== 'object') return;
    this.hostSeen = performance.now();
    if (d.type === '_pong') {
      const rtt = performance.now() - d.t0;
      this.rtt = rtt;
      if (rtt <= this.bestRtt) { this.bestRtt = rtt; this.offset = d.t1 - (d.t0 + rtt / 2); }
      return;
    }
    this.onMessage?.(d);
  }

  _startSync() {
    const ping = () => this.hostConn?.open && this.hostConn.send({ type: '_ping', t0: performance.now() });
    let n = 0;
    const burst = setInterval(() => { ping(); if (++n >= 12) clearInterval(burst); }, 120);
    this.syncTimer = setInterval(() => { this.bestRtt *= 1.15; ping(); }, 2000);
    this.hostSeen = performance.now();
    this.watch = setInterval(() => {
      if (!this.closed && performance.now() - this.hostSeen > 10000) { this.closed = true; this.onClosed?.(); }
    }, 1000);
  }

  // Game event to every other phone (NOT delivered to yourself).
  broadcast(msg) {
    msg.from = this.myId;
    if (this.isHost) { for (const c of this.conns.values()) if (c.open) c.send(msg); }
    else if (this.hostConn?.open) this.hostConn.send(msg);
  }

  // Guest -> host only (e.g. "hello").
  toHost(msg) { msg.private = true; if (this.hostConn?.open) this.hostConn.send(msg); }
  _sendTo(pid, m) { const c = this.conns.get(pid); if (c?.open) c.send(m); }

  get guestCount() { return this.conns.size; }
  toShared(local) { return local + (this.isHost ? 0 : this.offset); }
  toLocal(shared) { return shared - (this.isHost ? 0 : this.offset); }

  close() {
    this.closed = true;
    clearInterval(this.syncTimer);
    clearInterval(this.watch);
    try { this.hostConn?.close(); } catch { /* ignore */ }
    for (const c of this.conns.values()) { try { c.close(); } catch { /* ignore */ } }
    try { this.peer?.destroy(); } catch { /* ignore */ }
  }
}
