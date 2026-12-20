// Ghost Pong server.
//   /ws/CODE?role=host|guest&pid=..&name=..  -> WebSocket into that room's Durable Object
//   /api/log  (POST JSON)                     -> play data into D1
//   everything else                           -> the static site
import { DurableObject } from 'cloudflare:workers';

const MAX_PLAYERS = 6;
const SILENT_MS = 10000;          // a phone that says nothing for this long is gone

const clip = (v, n) => (v == null ? null : String(v).slice(0, n));

async function logRows(env, rows) {
  if (!rows.length) return;
  const st = env.DB.prepare('INSERT INTO events (ts, src, pid, name, room, type, data) VALUES (?, ?, ?, ?, ?, ?, ?)');
  await env.DB.batch(rows.map((r) => st.bind(r.ts, r.src, r.pid, r.name, r.room, r.type, r.data)));
}

export default {
  async fetch(req, env, ctx) {
    const url = new URL(req.url);
    const ws = url.pathname.match(/^\/ws\/([A-Z]{4})$/);
    if (ws) {
      if (req.headers.get('Upgrade') !== 'websocket') return new Response('websocket only', { status: 426 });
      return env.ROOMS.get(env.ROOMS.idFromName(ws[1])).fetch(req);
    }
    if (url.pathname === '/api/log' && req.method === 'POST') {
      const body = await req.text();
      if (body.length > 1500000) return new Response('too big', { status: 413 });
      let j;
      try { j = JSON.parse(body); } catch { return new Response('bad json', { status: 400 }); }
      const evs = Array.isArray(j.events) ? j.events.slice(0, 300) : [];
      const rows = evs.map((e) => ({
        ts: Number(e.ts) || Date.now(), src: 'client',
        pid: clip(j.pid, 40), name: clip(j.name, 24), room: clip(e.room, 8),
        type: clip(e.type, 40) || 'unknown', data: e.data == null ? null : (() => { const d = JSON.stringify(e.data); return d.length > 300000 ? JSON.stringify({ truncated: true, len: d.length }) : d; })(),
      }));
      ctx.waitUntil(logRows(env, rows));
      return new Response('ok');
    }
    if (url.pathname === '/api/health') return new Response('ok');
    return env.ASSETS.fetch(req);
  },
};

// One game room. Same rules as the old phone-to-phone version: the host is the hub.
// A message from anyone goes to everyone else, except `private` ones, which only go to the host.
export class Room extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.env = env;
    this.code = null;
    this.host = null;               // { ws, pid, name, seen }
    this.guests = new Map();        // pid -> { ws, pid, name, seen }
    this.timer = null;
  }

  log(type, pid, name, data) {
    this.ctx.waitUntil(logRows(this.env, [{
      ts: Date.now(), src: 'room', pid, name, room: this.code, type, data: data ? JSON.stringify(data) : null,
    }]).catch(() => {}));
  }

  async fetch(req) {
    const url = new URL(req.url);
    this.code = url.pathname.slice(4);
    const role = url.searchParams.get('role');
    const pid = clip(url.searchParams.get('pid'), 40) || crypto.randomUUID();
    const name = clip(url.searchParams.get('name'), 24) || '';
    const ua = clip(req.headers.get('User-Agent'), 200);
    const cf = req.cf || {};
    const net = { country: cf.country, colo: cf.colo, asn: cf.asn, org: clip(cf.asOrganization, 60), ua };

    const [client, server] = Object.values(new WebSocketPair());
    server.accept();
    const send = (m) => { try { server.send(JSON.stringify(m)); } catch { /* closed */ } };
    const refuse = (type, why) => { send({ type: '_error', error: type }); this.log('room_refused', pid, name, { role, why, ...net }); setTimeout(() => { try { server.close(1000, type); } catch {} }, 200); };

    if (role === 'host') {
      if (this.host && this._alive(this.host)) refuse('unavailable-id', 'code taken');
      else {
        this._clear();
        this.host = { ws: server, pid, name, seen: Date.now() };
        send({ type: '_welcome', pid, t: Date.now() });
        this.log('room_host', pid, name, net);
        this._attach(this.host, true);
      }
    } else {
      if (!this.host || !this._alive(this.host)) refuse('peer-unavailable', 'no room');
      else if (this.guests.size >= MAX_PLAYERS - 1) { send({ type: 'full' }); refuse('full', 'room full'); }
      else {
        const old = this.guests.get(pid);
        if (old) { try { old.ws.close(1000, 'replaced'); } catch {} }
        const g = { ws: server, pid, name, seen: Date.now() };
        this.guests.set(pid, g);
        send({ type: '_welcome', pid, t: Date.now() });
        this.log('room_join', pid, name, { ...net, players: this.guests.size + 1 });
        this._attach(g, false);
      }
    }
    if (!this.timer) this.timer = setInterval(() => this._sweep(), 2000);
    return new Response(null, { status: 101, webSocket: client });
  }

  _alive(p) { return p && Date.now() - p.seen < SILENT_MS; }

  _attach(p, isHost) {
    p.ws.addEventListener('message', (ev) => {
      p.seen = Date.now();
      let d;
      try { d = JSON.parse(ev.data); } catch { return; }
      if (!d || typeof d !== 'object') return;
      if (d.type === '_ping') { this._send(p, { type: '_pong', t0: d.t0, t1: Date.now() }); return; }
      if (d.type === '_log') { this.log(clip(d.what, 40) || 'client', p.pid, p.name, d.data); return; }
      d.from = p.pid;
      const s = JSON.stringify(d);
      if (!isHost && this.host?.ws !== p.ws && this.guests.get(p.pid)?.ws !== p.ws) return; // stale socket
      if (d.private) { if (!isHost && this.host) this._raw(this.host, s); return; }
      if (this.host && this.host.ws !== p.ws) this._raw(this.host, s);
      for (const g of this.guests.values()) if (g.ws !== p.ws) this._raw(g, s);
    });
    const gone = (why) => {
      if (isHost) { if (this.host?.ws === p.ws) this._hostGone(why); }
      else if (this.guests.get(p.pid)?.ws === p.ws) this._guestGone(p, why);
    };
    p.ws.addEventListener('close', () => gone('closed'));
    p.ws.addEventListener('error', () => gone('error'));
  }

  _send(p, m) { this._raw(p, JSON.stringify(m)); }
  _raw(p, s) { try { p.ws.send(s); } catch { /* closed */ } }

  _guestGone(p, why) {
    this.guests.delete(p.pid);
    try { p.ws.close(1000, 'bye'); } catch {}
    this.log('room_leave', p.pid, p.name, { why });
    if (this.host) this._send(this.host, { type: '_left', pid: p.pid });
  }

  _hostGone(why) {
    const h = this.host;
    this.host = null;
    try { h.ws.close(1000, 'bye'); } catch {}
    this.log('room_host_gone', h.pid, h.name, { why, guests: this.guests.size });
    for (const g of this.guests.values()) { this._send(g, { type: '_hostgone' }); try { g.ws.close(1000, 'host left'); } catch {} }
    this.guests.clear();
    this._stopTimer();
  }

  _clear() {
    for (const g of this.guests.values()) { try { g.ws.close(1000, 'reset'); } catch {} }
    this.guests.clear();
  }

  _sweep() {
    for (const g of [...this.guests.values()]) if (!this._alive(g)) this._guestGone(g, 'silent');
    if (this.host && !this._alive(this.host)) this._hostGone('silent');
    if (!this.host && !this.guests.size) this._stopTimer();
  }

  _stopTimer() { clearInterval(this.timer); this.timer = null; }
}
