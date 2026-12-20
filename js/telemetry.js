// Play data -> our server (/api/log), batched. Turned off with Settings -> Share play data.
// Logged: sessions, connection results, every swing during a game (with its raw sensor
// window) and how it was judged, points, and errors. Each phone gets a random id.
import { devicePid } from './net.js';

const SERVER = location.hostname.endsWith('github.io') ? 'https://ghost-pong.maksmalenica.workers.dev' : location.origin;
const URL_LOG = SERVER + '/api/log';
const VERSION = '2026-12-20b';

let queue = [];
let enabled = () => true;
let nameFn = () => '';
let room = null;

export function initTelemetry({ isEnabled, getName }) {
  enabled = isEnabled; nameFn = getName;
  setInterval(flush, 5000);
  addEventListener('pagehide', () => flush(true));
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') flush(true); });
  addEventListener('error', (e) => track('error', { msg: String(e.message).slice(0, 300), at: `${e.filename}:${e.lineno}` }));
  addEventListener('unhandledrejection', (e) => track('error', { msg: String(e.reason?.message || e.reason).slice(0, 300) }));
  track('session', {
    v: VERSION, ua: navigator.userAgent, w: screen.width, h: screen.height,
    standalone: !!navigator.standalone, lang: navigator.language, host: location.host,
  });
}

export function setRoom(code) { room = code || null; }

export function track(type, data) {
  if (!enabled()) return;
  queue.push({ ts: Date.now(), type, room, data });
  if (queue.length > 250) queue.splice(0, queue.length - 250);
}

function flush(final = false) {
  if (!queue.length || !enabled()) { if (!enabled()) queue = []; return; }
  const body = JSON.stringify({ pid: devicePid(), name: nameFn(), events: queue.splice(0, 120) });
  try {
    if (final && navigator.sendBeacon) navigator.sendBeacon(URL_LOG, new Blob([body], { type: 'text/plain' }));
    else fetch(URL_LOG, { method: 'POST', body, keepalive: body.length < 60000, headers: { 'content-type': 'text/plain' } }).catch(() => {});
  } catch { /* offline: drop */ }
}
