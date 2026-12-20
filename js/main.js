import { Motion } from './motion.js';
import { Sound } from './audio.js';
import { Net, randomCode, MAX_PLAYERS } from './net.js';
import * as G from './game.js';
import { initHaptics, haptic } from './haptics.js';

const $ = (s) => document.querySelector(s);
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// ---------- settings & learned timing ----------
const DEFAULTS = { difficulty: 'easy', hand: 'R', table: 'normal', flipAim: 'no', visual: 'on', bot: 'normal', name: '' };
let settings = { ...DEFAULTS };
try { settings = { ...DEFAULTS, ...JSON.parse(localStorage.getItem('gp.settings') || '{}') }; } catch { /* defaults */ }
delete settings.strict; delete settings.latency; delete settings.spinRules;
const saveSettings = () => localStorage.setItem('gp.settings', JSON.stringify(settings));

let timing = { offset: 0, hist: [] };
try { timing = { ...timing, ...JSON.parse(localStorage.getItem('gp.timing') || '{}') }; } catch { /* defaults */ }
const saveTiming = () => localStorage.setItem('gp.timing', JSON.stringify(timing));
// Learn whether this player habitually swings early or late (incl. Bluetooth delay).
function learnTiming(rawDt) {
  if (Math.abs(rawDt) > 650) return;
  timing.hist.push(Math.round(rawDt));
  if (timing.hist.length > 12) timing.hist.shift();
  if (timing.hist.length >= 4) timing.offset = clamp(G.median(timing.hist), -250, 350);
  saveTiming();
}

const motion = new Motion();
const sound = new Sound();
motion.flipAim = settings.flipAim === 'yes';
let net = null;
let match = null;
let lobby = null;
let current = 's-start';
let afterCalib = null;

function show(id) {
  current = id;
  document.querySelectorAll('.screen').forEach((s) => s.classList.toggle('active', s.id === id));
}

function flash(kind) {
  document.body.classList.remove('flash-good', 'flash-bad', 'flash-smash');
  void document.body.offsetWidth;
  document.body.classList.add(kind === 'good' ? 'flash-good' : kind === 'smash' ? 'flash-smash' : 'flash-bad');
}

function glowColor(c) {
  for (const el of [$('#glow-left'), $('#glow-right')]) {
    el.classList.toggle('gold', c === 'gold');
    el.classList.toggle('red', c === 'red');
  }
}

function glow(x, amount) {
  const l = $('#glow-left'), r = $('#glow-right');
  if (amount <= 0) { l.style.opacity = 0; r.style.opacity = 0; return; }
  const left = x < -0.25 ? 1 : x > 0.25 ? 0 : 0.5;
  const right = x > 0.25 ? 1 : x < -0.25 ? 0 : 0.5;
  l.style.opacity = (left * amount).toFixed(2);
  r.style.opacity = (right * amount).toFixed(2);
}

// ---------- swing routing ----------
function onSwing(sw) {
  if (current === 's-calib' && !motion.recorder) {
    $('#cal-readout').textContent = G.describeSwing(sw);
    sound.calTick(); haptic();
    return;
  }
  if (match) match.onSwing(sw);
}
motion.onSwing = onSwing;

// Keyboard mode for testing on a computer.
const KEYS = { f: ['fh', 0], r: ['fh', 0.7], v: ['fh', -0.7], j: ['bh', 0], u: ['bh', 0.7], n: ['bh', -0.7] };
let kbAim = 0;
window.addEventListener('keydown', (e) => {
  if (document.activeElement?.tagName === 'INPUT') return;
  if (e.key === '1') kbAim = -0.8; else if (e.key === '2') kbAim = 0; else if (e.key === '3') kbAim = 0.8;
  const k = KEYS[e.key.toLowerCase()];
  if (!k || e.repeat) return;
  const b = match?.ball;
  onSwing({
    t: performance.now(), side: k[0], sideSure: true, spin: k[1], sidespin: 0, aim: kbAim,
    strength: e.shiftKey ? 0.9 : 0.5,
    face: b ? -30 * (b.spin || 0) : 0, path: 0,
  });
});

// ---------- start ----------
$('#btn-start').onclick = async () => {
  $('#start-err').textContent = '';
  const perm = motion.requestPermission();   // must start inside the tap
  let audioOk = true;
  try { await Promise.race([sound.init(), new Promise((r) => setTimeout(r, 800))]); } catch { audioOk = false; }
  try { await perm; } catch {
    $('#start-err').textContent = 'Motion access was blocked. Close this tab, open the link again and tap "Allow" when asked about motion.';
    return;
  }
  initHaptics();
  haptic();
  if (audioOk) sound.serveCue();
  keepAwake();
  show('s-menu');
  updateMenuNote();
  setTimeout(() => { if (!motion.hasSensor) $('#kbd-hint').classList.remove('hidden'); updateMenuNote(); }, 1000);
};

// Any tap anywhere restarts paused audio (iOS only allows that inside a tap).
['touchend', 'click'].forEach((ev) => document.addEventListener(ev, () => sound.resume(), true));
$('#audio-warn').onclick = () => sound.resume();

if (/FBAN|FBAV|Instagram|Messenger|Line\/|Snapchat|LinkedInApp|GSA\//i.test(navigator.userAgent)) {
  $('#inapp-warn').classList.remove('hidden');
}

let wakeLock = null;
async function keepAwake() {
  try { wakeLock = await navigator.wakeLock?.request('screen'); } catch { /* not supported */ }
}
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') { sound.resume(); if (wakeLock) keepAwake(); }
});

const needsCalibration = () => motion.hasSensor && (!motion.calib || (motion.calib.v || 1) < 2);

function updateMenuNote() {
  $('#menu-note').textContent = !motion.hasSensor ? 'No motion sensor found: keyboard mode (see the bottom of the screen).'
    : needsCalibration() ? 'First: calibrate your swing (20 seconds).' : 'Swing calibrated ✓';
}

// ---------- menu ----------
function gated(fn) {
  return () => { if (needsCalibration()) { afterCalib = fn; startCalibration(); } else fn(); };
}
$('#btn-training').onclick = gated(() => startLocal('train'));
$('#btn-practice').onclick = gated(() => startLocal('bot'));
$('#btn-host').onclick = gated(hostLobby);
$('#btn-join').onclick = gated(() => {
  show('s-join');
  $('#join-status').textContent = ''; $('#join-code').value = ''; $('#join-players').innerHTML = ''; $('#join-seat').textContent = '';
  $('#join-name').value = settings.name;
  $('#btn-join-go').disabled = false;
});
$('#btn-calib').onclick = () => { afterCalib = null; startCalibration(); };
$('#btn-lab').onclick = gated(startLab);
$('#btn-settings').onclick = () => { renderSettings(); show('s-settings'); };
$('#btn-howto').onclick = () => show('s-howto');
$('#btn-test').onclick = () => show('s-test');
document.querySelectorAll('.back').forEach((b) => b.onclick = () => {
  motion.recorder = null;
  if (net && !match) { net.close(); net = null; lobby = null; }
  show('s-menu'); updateMenuNote();
});

// ---------- settings ----------
function renderSettings() {
  document.querySelectorAll('.seg').forEach((seg) => {
    const key = seg.dataset.setting;
    seg.querySelectorAll('button').forEach((b) => {
      b.classList.toggle('on', b.dataset.value === String(settings[key]));
      b.onclick = () => {
        settings[key] = b.dataset.value; saveSettings();
        motion.flipAim = settings.flipAim === 'yes';
        renderSettings();
      };
    });
  });
  const o = Math.round(timing.offset);
  $('#timing-info').textContent = timing.hist.length < 4 ? 'Learning… play a few balls.'
    : Math.abs(o) < 30 ? 'Your timing is spot on.'
    : `You swing ~${Math.abs(o)}ms ${o > 0 ? 'late' : 'early'}: corrected automatically.`;
}
$('#timing-reset').onclick = () => { timing = { offset: 0, hist: [] }; saveTiming(); renderSettings(); };

// ---------- sound & sensor test ----------
$('#test-left').onclick = () => sound.testBall(-1);
$('#test-right').onclick = () => sound.testBall(1);
$('#test-top').onclick = () => sound.testBall(0, 0.8);
$('#test-back').onclick = () => sound.testBall(0, -0.8);
$('#test-sitter').onclick = () => sound.testBall(0, 0, { sitter: true });
$('#test-smash').onclick = () => sound.testBall(0, 0, { smash: true });
let lastCount = 0;
setInterval(() => {
  const c = motion.count || 0, rate = c - lastCount; lastCount = c;
  $('#audio-warn').classList.toggle('hidden', !(current === 's-game' && sound.ctx && !sound.running));
  if (current !== 's-test') return;
  const ok = (b) => (b ? '✅' : '❌');
  const inapp = !$('#inapp-warn').classList.contains('hidden');
  $('#diag').innerHTML = [
    `${ok(sound.running)} Audio: ${sound.ctx ? sound.ctx.state : 'not started'}${sound.running ? '' : ' (tap anywhere)'}`,
    `${ok(rate > 20)} Motion sensor: ${rate} readings/sec`,
    `${ok(!needsCalibration())} Swing calibrated`,
    `${ok(!inapp)} Browser: ${inapp ? 'in-app browser, open in Safari' : 'OK'}`,
    `Timing correction: ${Math.round(timing.offset)}ms`,
  ].join('<br>');
}, 1000);

// ---------- calibration ----------
let cal = null;
function startCalibration() {
  cal = { stage: 'fh', fh: [], bh: [] };
  show('s-calib');
  $('#cal-readout').textContent = '';
  renderCal();
  motion.recorder = (f) => {
    if (!cal || (cal.stage !== 'fh' && cal.stage !== 'bh')) return;
    cal[cal.stage].push(f);
    sound.calTick(); haptic();
    if (cal.stage === 'fh' && cal.fh.length >= 3) cal.stage = 'bh';
    else if (cal.stage === 'bh' && cal.bh.length >= 3) {
      const res = motion.buildCalibration(cal.fh, cal.bh);
      motion.recorder = null;
      cal.stage = res.ok ? 'done' : 'fail';
      cal.reason = res.reason;
      if (res.ok) sound.win(); else sound.lose();
    }
    renderCal();
  };
}
function renderCal() {
  const i = $('#cal-instr'), c = $('#cal-count');
  const prog = (n) => '●'.repeat(n) + '○'.repeat(3 - n);
  if (!motion.hasSensor) { i.textContent = 'No motion sensor on this device. Keyboard mode needs no calibration.'; c.textContent = ''; return; }
  if (cal.stage === 'fh') { i.textContent = 'Do 3 normal FOREHAND swings (flat, tip pointing straight up)'; c.textContent = prog(cal.fh.length); }
  else if (cal.stage === 'bh') { i.textContent = 'Now 3 normal BACKHAND swings'; c.textContent = prog(cal.bh.length); }
  else if (cal.stage === 'done') {
    i.textContent = 'Calibrated ✓ Try it: lean the tip left/right to aim, brush up for topspin, chop down for backspin.';
    c.textContent = '✓';
  } else { i.textContent = cal.reason + ' Tap Redo.'; c.textContent = '✕'; }
}
$('#cal-redo').onclick = () => startCalibration();
$('#cal-done').onclick = () => {
  motion.recorder = null;
  const next = afterCalib; afterCalib = null;
  if (next && !needsCalibration()) next(); else { show('s-menu'); updateMenuNote(); }
};

// ---------- swing lab ----------
const LAB_TASKS = [
  ['fh-flat', 'FOREHAND, flat, tip straight up'], ['fh-top', 'FOREHAND TOPSPIN (brush upward)'], ['fh-back', 'FOREHAND BACKSPIN (chop downward)'],
  ['bh-flat', 'BACKHAND, flat'], ['bh-top', 'BACKHAND TOPSPIN'], ['bh-back', 'BACKHAND BACKSPIN'],
  ['fh-aimL', 'FOREHAND, lean the tip LEFT'], ['fh-aimR', 'FOREHAND, lean the tip RIGHT'],
  ['bh-aimL', 'BACKHAND, lean the tip LEFT'], ['bh-aimR', 'BACKHAND, lean the tip RIGHT'],
  ['fh-hard', 'FOREHAND, as HARD as you can (grip tight!)'], ['fh-soft', 'FOREHAND, very soft'],
];
let lab = null;
function labCheck(label, r) {
  if (!r) return false;
  const [side, kind] = label.split('-');
  if (r.side !== side) return false;
  if (kind === 'flat') return Math.abs(r.spin) <= 0.05;
  if (kind === 'top') return r.spin > 0.05;
  if (kind === 'back') return r.spin < -0.05;
  if (kind === 'aimL') return r.aim < -0.25;
  if (kind === 'aimR') return r.aim > 0.25;
  if (kind === 'hard') return r.strength > 0.6;
  if (kind === 'soft') return r.strength < 0.3;
  return true;
}
function startLab() {
  lab = { i: 0, n: 0, data: [] };
  show('s-lab');
  $('#lab-summary').classList.add('hidden');
  $('#lab-read').textContent = '';
  renderLab();
  motion.recorder = (f) => {
    if (!lab || lab.i >= LAB_TASKS.length) return;
    const [label] = LAB_TASKS[lab.i];
    const r = motion.calib ? motion.analyse(f) : null;
    const { raw, ...feat } = f;
    const ok = labCheck(label, r);
    lab.data.push({ label, ok, reading: r, feat, raw });
    sound.calTick(); haptic();
    $('#lab-read').textContent = `${ok ? '✅' : '❌'} ${r ? G.describeSwing(r) : ''}`;
    if (++lab.n >= 3) { lab.i++; lab.n = 0; }
    renderLab();
  };
}
function renderLab() {
  if (lab.i >= LAB_TASKS.length) {
    motion.recorder = null;
    $('#lab-task').textContent = 'All done! Tap "Share data" and send the file over.';
    $('#lab-count').textContent = '✓';
    const rows = LAB_TASKS.map(([l, txt]) => {
      const d = lab.data.filter((x) => x.label === l);
      return d.length ? `${d.filter((x) => x.ok).length}/${d.length} ${esc(txt)}` : `skipped: ${esc(txt)}`;
    });
    const total = lab.data.length, good = lab.data.filter((x) => x.ok).length;
    $('#lab-summary').innerHTML = `<b>Read correctly: ${good}/${total}</b><br>` + rows.join('<br>');
    $('#lab-summary').classList.remove('hidden');
    return;
  }
  $('#lab-task').textContent = `${lab.i + 1}/${LAB_TASKS.length}: ${LAB_TASKS[lab.i][1]}`;
  $('#lab-count').textContent = '●'.repeat(lab.n) + '○'.repeat(3 - lab.n);
}
$('#lab-skip').onclick = () => { if (lab && lab.i < LAB_TASKS.length) { lab.i++; lab.n = 0; renderLab(); } };
$('#lab-share').onclick = async () => {
  if (!lab || !lab.data.length) { $('#lab-read').textContent = 'Record some swings first.'; return; }
  const payload = {
    app: 'ghost-pong', v: 2, when: new Date().toISOString(), ua: navigator.userAgent,
    hand: settings.hand, flipAim: settings.flipAim, calib: motion.calib, timing, swings: lab.data,
  };
  const name = `ghostpong-swings-${Date.now()}.json`;
  const blob = new Blob([JSON.stringify(payload)], { type: 'application/json' });
  const file = new File([blob], name, { type: 'application/json' });
  try {
    if (navigator.canShare?.({ files: [file] })) { await navigator.share({ files: [file], title: 'Ghost Pong swing data' }); return; }
  } catch (e) { if (e?.name === 'AbortError') return; }
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob); a.download = name;
  document.body.appendChild(a); a.click(); a.remove();
};

// ---------- multiplayer lobby ----------
const myName = (el) => (el.value.trim() || 'Player').slice(0, 12);
$('#host-name').addEventListener('input', () => {
  settings.name = $('#host-name').value.trim(); saveSettings();
  if (lobby && net?.isHost && !match) { lobby.players[0].name = myName($('#host-name')); broadcastLobby(); }
});
$('#join-name').addEventListener('input', () => { settings.name = $('#join-name').value.trim(); saveSettings(); });

function seatingText(players) {
  if (players.length < 3) return '';
  return 'Sit around the table in this order. The next name sits on your RIGHT: ' + players.map((p) => p.name).join(' → ') + ' → back to ' + players[0].name;
}
function renderLobby() {
  if (!lobby) return;
  const host = net?.isHost;
  const html = lobby.players.map((p) => `<span class="${p.pid === net?.myId ? 'me' : ''}">${esc(p.name)}</span>`).join('');
  $(host ? '#host-players' : '#join-players').innerHTML = html;
  $(host ? '#host-seat' : '#join-seat').textContent = seatingText(lobby.players);
  if (host) {
    const n = lobby.players.length;
    $('#btn-host-start').disabled = n < 2;
    $('#host-status').textContent = n < 2 ? 'Waiting for players to join…' : `${n} players. Start when everyone's in (max ${MAX_PLAYERS}).`;
  }
}
function broadcastLobby() { net.broadcast({ type: 'lobby', players: lobby.players }); renderLobby(); }

async function hostLobby() {
  show('s-host');
  $('#host-name').value = settings.name;
  $('#host-status').textContent = 'Creating room…';
  $('#host-code').textContent = '····';
  $('#host-players').innerHTML = ''; $('#host-seat').textContent = '';
  $('#btn-host-start').disabled = true;
  net?.close();
  net = new Net();
  let ok = false;
  for (let tries = 0; tries < 3 && !ok; tries++) {
    const code = randomCode();
    try { await net.host(code); $('#host-code').textContent = code; ok = true; }
    catch (e) {
      if (e?.type !== 'unavailable-id' || tries === 2) {
        $('#host-status').textContent = 'Could not create a room (' + (e?.type || e?.message || 'error') + '). Check the internet connection.';
        return;
      }
      net.close(); net = new Net();
    }
  }
  const n = net;
  lobby = { players: [{ pid: n.myId, name: myName($('#host-name')) }] };
  renderLobby();
  n.onMessage = (m) => {
    if (net !== n) return;
    if (m.type === 'hello') {
      if (match) return;
      const p = lobby.players.find((x) => x.pid === m.from);
      if (p) p.name = String(m.name).slice(0, 12); else lobby.players.push({ pid: m.from, name: String(m.name || 'Player').slice(0, 12) });
      broadcastLobby();
    } else if (match) match.onNet(m);
  };
  n.onPeerLeft = (pid) => {
    if (net !== n) return;
    if (match) { n.broadcast({ type: 'left', pid }); match.playerLeft(pid); }
    else { lobby.players = lobby.players.filter((p) => p.pid !== pid); broadcastLobby(); }
  };
}
$('#btn-host-start').onclick = () => {
  if (!lobby || lobby.players.length < 2) return;
  const msg = { type: 'start', players: lobby.players, table: settings.table, difficulty: settings.difficulty };
  net.broadcast(msg);
  startNet(msg);
};

$('#join-code').addEventListener('input', (e) => { e.target.value = e.target.value.toUpperCase().replace(/[^A-Z]/g, ''); });
$('#btn-join-go').onclick = async () => {
  const code = $('#join-code').value.trim().toUpperCase();
  if (code.length !== 4) { $('#join-status').textContent = 'The code has 4 letters.'; return; }
  $('#join-status').textContent = 'Connecting…';
  $('#btn-join-go').disabled = true;
  net?.close();
  const n = net = new Net();
  n.onMessage = (m) => {
    if (net !== n) return;
    if (m.type === 'lobby') { lobby = { players: m.players }; if (!match) renderLobby(); }
    else if (m.type === 'start') { if (!match) startNet(m); }
    else if (m.type === 'full') $('#join-status').textContent = 'That room is full.';
    else if (match) match.onNet(m);
  };
  n.onClosed = () => {
    if (net !== n) return;
    if (match) match.hostGone();
    else { $('#join-status').textContent = 'The host left.'; $('#btn-join-go').disabled = false; }
  };
  try {
    await n.join(code);
    n.toHost({ type: 'hello', name: myName($('#join-name')) });
    $('#join-status').textContent = 'Joined! Waiting for the host to start…';
  } catch (e) {
    $('#join-status').textContent = e?.type === 'peer-unavailable' ? 'No room with that code.' : 'Could not connect. Try the same Wi-Fi or a hotspot.';
    $('#btn-join-go').disabled = false;
    n.close(); if (net === n) net = null;
  }
};

// ---------- starting / leaving ----------
function startLocal(kind) {
  match?.destroy();
  const other = kind === 'train' ? 'COACH' : 'BOT';
  match = new Match({ kind, players: [{ name: 'YOU' }, { name: other }], meIdx: 0, cfg: settings });
  show('s-game');
}
function startNet(m) {
  match?.destroy();
  const meIdx = m.players.findIndex((p) => p.pid === net.myId);
  if (meIdx < 0) { $('#join-status').textContent = 'The game started without you. Join again for the next one.'; return; }
  match = new Match({ kind: 'net', players: m.players, meIdx, cfg: { table: m.table, difficulty: m.difficulty } });
  show('s-game');
}
function leave() {
  match?.destroy(); match = null;
  net?.close(); net = null; lobby = null;
  glow(0, 0);
  show('s-menu'); updateMenuNote();
}
$('#btn-leave').onclick = leave;
$('#btn-over-menu').onclick = leave;
$('#btn-rematch').onclick = () => {
  if (!match) return;
  if (match.kind === 'net') net?.broadcast({ type: 'rematch' });
  match.reset();
};

// ---------- the match ----------
// One engine for everything: kind 'train' (endless, coach serves), 'bot' (1v1 vs bot),
// 'net' with 2 players (classic to 11) or 3-6 players (aim at people, 3 lives each).
class Match {
  constructor({ kind, players, meIdx, cfg }) {
    this.kind = kind;
    this.players = players;
    this.n = players.length;
    this.me = meIdx;
    this.cfg = { table: cfg.table || 'normal', difficulty: cfg.difficulty || 'easy' };
    this.group = this.n >= 3;
    this.tableF = G.TABLE_F[this.cfg.table] || 1;
    sound.distance = 3.5 * this.tableF;
    sound.latency = 0;
    this.timers = [];
    this.best = Number(localStorage.getItem('gp.best') || 0);
    try { this.rec = { rally: 0, speed: 0, ...JSON.parse(localStorage.getItem('gp.records') || '{}') }; } catch { this.rec = { rally: 0, speed: 0 }; }
    this.tick = setInterval(() => this.update(), 25);
    this.reset();
  }

  reset() {
    this.clearTimers();
    sound.stopIncoming();
    this.score = Array(this.n).fill(0);
    this.lives = Array(this.n).fill(3);
    this.alive = Array(this.n).fill(true);
    this.groupServer = 0;
    this.streak = 0;
    this.ball = null;
    this.topSpeed = 0; this.longest = 0;
    $('#over').classList.add('hidden');
    $('#readout').textContent = '';
    if (this.group) this.status('GET IN POSITION', seatingText(this.players));
    this.startPoint(this.group ? 4000 : 1200);
  }

  name(i) { return i === this.me ? 'YOU' : this.players[i].name; }
  idx(pid) { return this.players.findIndex((p) => p.pid === pid); }
  later(fn, ms) { this.timers.push(setTimeout(fn, ms)); }
  clearTimers() { this.timers.forEach(clearTimeout); this.timers = []; }
  nextAlive(i) { for (let k = 1; k <= this.n; k++) { const j = (i + k) % this.n; if (this.alive[j]) return j; } return i; }

  get server() {
    if (this.kind === 'train') return 1;
    if (this.group) return this.groupServer;
    return G.server1v1(this.score[0], this.score[1]);
  }

  status(big, small = '', cls = '') {
    const b = $('#status-big');
    b.textContent = big; b.className = cls;
    $('#status-small').textContent = small;
  }

  // Live speed + rally length, and personal records.
  renderSpeed() {
    const b = this.ball;
    const sp = b ? b.speed : null;
    $('#speedo').innerHTML = this.rally || b
      ? `SPEED <b>${sp == null ? '–' : G.speedText(sp)}</b> · RALLY <b>${this.rally}</b>`
      : `RECORDS: rally <b>${this.rec.rally}</b> · speed <b>${this.rec.speed}</b>`;
  }

  // Track rally/speed records after every successful hit.
  noteHit(speed) {
    this.topSpeed = Math.max(this.topSpeed, speed);
    this.longest = Math.max(this.longest, this.rally);
    let changed = false;
    if (this.rally > this.rec.rally) { this.rec.rally = this.rally; changed = true; }
    if (speed > this.rec.speed) { this.rec.speed = Math.round(speed); changed = true; }
    if (changed) localStorage.setItem('gp.records', JSON.stringify(this.rec));
  }

  render() {
    const board = $('#board');
    const srv = this.phase === 'over' ? -1 : this.server;
    this.renderSpeed();
    if (this.kind === 'train') {
      board.className = 'board two';
      board.innerHTML = `<div class="p me"><div class="lbl">STREAK</div><div class="num">${this.streak}</div></div>`
        + `<div class="p"><div class="lbl">BEST</div><div class="num">${this.best}</div></div>`;
      return;
    }
    const order = this.group ? [...Array(this.n).keys()] : [this.me, 1 - this.me];
    board.className = 'board' + (this.group ? '' : ' two');
    board.innerHTML = order.map((i) => {
      const cls = ['p', i === this.me ? 'me' : '', this.ball && !this.ball.done && this.ball.to === i ? 'ball' : '', this.alive[i] ? '' : 'out'].join(' ');
      const val = this.group
        ? `<div class="lives">${'♥'.repeat(Math.max(0, this.lives[i]))}${'♡'.repeat(3 - Math.max(0, this.lives[i]))}</div>`
        : `<div class="num">${this.score[i]}</div>`;
      return `<div class="${cls}"><div class="lbl">${esc(this.name(i))}</div>${val}<div class="srv ${srv === i ? 'on' : ''}"></div></div>`;
    }).join('');
  }

  startPoint(delay) {
    this.phase = 'between';
    this.ball = null;
    this.rally = 0;
    this.render();
    this.later(() => {
      if (this.phase !== 'between') return;
      this.phase = 'serve';
      this.render();
      const s = this.server;
      if (s === this.me) {
        this.status('YOUR SERVE', this.group ? 'Point the tip at someone, then swing' : 'Swing to serve');
        sound.serveCue(); haptic();
      } else {
        this.status(this.group ? `${this.name(s)} SERVES` : this.kind === 'train' ? 'GET READY' : 'THEIR SERVE', this.alive[this.me] ? 'Listen…' : "You're out. Watch the others");
        if (this.kind !== 'net') this.later(() => this.botServe(), 1000 + Math.random() * 900);
      }
    }, delay);
  }

  pickTarget(sw) {
    if (!this.group) return 1 - this.me;
    return G.pickTarget(this.me, this.n, sw.aim || 0, this.alive);
  }

  onSwing(sw) {
    const why = this.phase === 'between' ? ' · (wait, next point is starting)'
      : this.phase === 'serve' && this.server !== this.me ? ' · (not your serve, listen for theirs)' : '';
    $('#readout').textContent = G.describeSwing(sw) + why;
    if (!this.alive[this.me]) return;
    if (this.phase === 'serve' && this.server === this.me) {
      const to = this.pickTarget(sw);
      if (to == null) return;
      this.launch(G.nextShot(sw, null, 'good', { tableF: this.tableF, serve: true, difficulty: this.cfg.difficulty }), to, sw.t, null);
      return;
    }
    const b = this.ball;
    if (this.phase === 'rally' && b && b.to === this.me && !b.done) {
      const hw = G.halfWindow(b, this.cfg.difficulty);
      if (sw.t < b.arrive + timing.offset - hw - 450) return;   // a warm-up swing, ignore
      const j = G.judge(b, sw, { hand: settings.hand, difficulty: this.cfg.difficulty, offset: timing.offset });
      learnTiming(sw.t - b.arrive);
      b.done = true;
      if (!j.ok) {
        sound.stopIncoming(); sound.whiff();
        this.iLost(j.msg, G.describeBall(b, settings.hand));
        return;
      }
      this.rally++;
      if (this.kind === 'train') {
        this.streak++;
        if (this.streak > this.best) { this.best = this.streak; localStorage.setItem('gp.best', String(this.best)); }
      }
      const shot = G.nextShot(sw, b, j.grade, { tableF: this.tableF, difficulty: this.cfg.difficulty });
      this.noteHit(shot.speed);
      this.launch(shot, this.pickTarget(sw), sw.t, b);
    }
  }

  // I hit the ball towards player `to`. inc = the ball I returned (null on a serve).
  launch(shot, to, tLocal, inc) {
    this.phase = 'rally';
    const now = performance.now();
    const hit = Number.isFinite(tLocal) ? Math.min(now, Math.max(tLocal, now - 60)) : now;
    const out = { ...shot, hit, arrive: hit + shot.flight };
    if (this.group) out.outPan = G.sideFrom(this.me, to, this.n);
    // sound must never be able to stop the ball from flying
    try { sound.stopIncoming(); sound.myHit(shot); sound.playOutgoing(out); } catch (e) { console.warn('sound', e); }
    haptic(); flash(shot.smash ? 'smash' : 'good');
    this.ball = { ...shot, from: this.me, to, hit, arrive: hit + shot.flight, done: false };
    let t = G.shotText(shot, inc || shot);
    if (inc && inc.smash && !shot.smash) { sound.retrieved(); t = { big: 'RETRIEVED!', small: t.small, cls: 'good' }; }
    this.status(t.big, this.group ? `→ ${this.name(to)} · ${t.small}` : t.small, t.cls);
    this.render();
    if (this.kind === 'net') {
      net.broadcast({ type: 'shot', to: this.players[to].pid, shot, hit: net.toShared(hit), rally: this.rally });
    } else this.botRespond(this.ball);
  }

  // A ball was hit by `from` towards `to` (me or someone else).
  incomingShot(from, to, shot, hitLocal) {
    this.phase = 'rally';
    let x = shot.x;
    if (this.group) x = clamp(G.sideFrom(to, from, this.n) + 0.3 * (shot.sidespin || 0), -1, 1);
    const ball = { ...shot, x, from, to, hit: hitLocal, arrive: hitLocal + shot.flight, done: false };
    this.ball = ball;
    this.render();
    if (to === this.me) {
      try { sound.playIncoming(ball); } catch (e) { console.warn('sound', e); }
      const who = this.group ? `from ${this.name(from)} · ` : '';
      this.later(() => {
        if (this.ball !== ball || ball.done) return;
        if (ball.sitter) { this.status('SMASH CHANCE!', `${who}wind up… swing HARD on the chord`, 'smash'); haptic(); }
        else if (ball.smash) this.status('INCOMING SMASH!', `${who}hold on!`, 'bad');
        else this.status('●', `${who}speed ${G.speedText(ball.speed)}`, 'incoming');
      }, Math.max(0, hitLocal - performance.now()));
    } else {
      sound.stopIncoming();
      sound.spectateHit(G.sideFrom(this.me, from, this.n));
      this.status(`${this.name(from)} → ${this.name(to)}`, '');
    }
  }

  update() {
    const b = this.ball;
    if (b && !b.done && b.to === this.me) {
      const now = performance.now();
      const u = clamp((now - b.hit) / (b.arrive - b.hit), 0, 1) ** 2;
      glowColor(b.sitter ? 'gold' : b.smash ? 'red' : '');
      if (b.sitter) glow(0, 0.4 + 0.6 * u);            // smash chance: both edges glow gold
      else if (settings.visual === 'on') glow(b.x, u);
      else glow(0, 0);
      // grace period: the swing is only analysed after it finishes
      if (now > b.arrive + timing.offset + G.halfWindow(b, this.cfg.difficulty) + 350) {
        b.done = true;
        sound.stopIncoming();
        this.iLost('MISSED', G.describeBall(b, settings.hand));
      }
    } else glow(0, 0);
  }

  iLost(msg, detail = '') {
    if (this.kind === 'net') net.broadcast({ type: 'lost', msg });
    this.applyLost(this.me, msg, detail);
  }

  applyLost(loser, msg, detail = '') {
    if (loser < 0 || this.phase === 'over') return;
    const b = this.ball;
    this.ball = null;
    this.clearTimers();
    sound.stopIncoming();

    if (this.kind === 'train') {
      sound.lose(); flash('bad');
      this.status(msg, `${detail}${detail ? ' · ' : ''}streak was ${this.streak}`, 'bad');
      this.streak = 0;
      this.startPoint(1800);
      return;
    }

    if (this.group) {
      this.lives[loser]--;
      if (this.lives[loser] <= 0) this.alive[loser] = false;
      this.groupServer = this.alive[loser] ? loser : this.nextAlive(loser);
    } else this.score[1 - loser]++;

    if (loser === this.me) {
      sound.lose(); haptic(60); flash('bad');
      this.status(this.group && !this.alive[this.me] ? "YOU'RE OUT" : msg, detail, 'bad');
    } else {
      if (!this.group || (b && b.from === this.me)) { sound.win(); haptic(); }
      if (this.group) this.status(`${this.name(loser)} ${this.alive[loser] ? 'LOST A LIFE' : 'IS OUT'}`, msg, b && b.from === this.me ? 'good' : '');
      else this.status('YOUR POINT', this.kind === 'bot' ? msg : msg === 'MISSED' ? 'They missed it' : `Them: ${msg}`, 'good');
    }
    if (!this.checkOver()) this.startPoint(2200);
    else this.render();
  }

  checkOver() {
    let w = null;
    if (this.group) {
      const alive = this.alive.map((a, i) => (a ? i : -1)).filter((i) => i >= 0);
      if (alive.length <= 1) w = alive.length ? alive[0] : this.me;
    } else w = G.winner1v1(this.score[0], this.score[1]);
    if (w === null) return false;
    this.phase = 'over';
    this.later(() => {
      $('#over-title').textContent = w === this.me ? 'YOU WIN' : this.group ? `${this.name(w)} WINS` : 'YOU LOSE';
      $('#over-score').textContent = this.group ? '' : `${this.score[this.me]} – ${this.score[1 - this.me]}`;
      $('#over').classList.remove('hidden');
    }, 1200);
    return true;
  }

  // ---- bot / coach (player 1 in local games) ----
  // A swing for the bot/coach. inc = the ball it is returning (null on a serve).
  botSwing(inc, { hard = false } = {}) {
    const train = this.kind === 'train';
    const skill = train ? 0.5 : ({ easy: 0.6, normal: 0.8, hard: 1 }[settings.bot] || 0.8);
    let spin = 0;
    if (inc && Math.abs(inc.spin || 0) > 0.3 && Math.random() < 0.55 + 0.35 * skill) {
      spin = -Math.sign(inc.spin) * (0.4 + Math.random() * 0.4);         // counters your spin
    } else if (Math.random() < (train ? 0.3 : 0.45)) {
      spin = (Math.random() < 0.5 ? 1 : -1) * (0.35 + Math.random() * 0.5); // puts its own spin on
    }
    const a = Math.random();
    return { strength: hard ? 0.8 : 0.4, spin, sidespin: 0, aim: a < 0.4 ? -0.8 : a < 0.8 ? 0.8 : 0 };
  }

  botRespond(o) {
    let gr;
    let hard = false;
    if (this.kind === 'train') {
      // The coach never misses and keeps your speed, but now and then sets up a sitter so you can practise smashing.
      gr = Math.random() < 0.2 ? 'scraped' : 'good';
    } else {
      const lvl = { easy: 1.4, normal: 1, hard: 0.7 }[settings.bot] || 1;
      const missP = clamp((0.02 + 0.03 * Math.max(0, o.speed - 2) + (o.smash ? 0.35 : 0)) * lvl, 0, 0.9);
      if (Math.random() < missP) {
        const why = o.smash ? 'Your smash was too much' : o.speed >= 8 ? `Bot cracked at speed ${G.speedText(o.speed)}` : 'Bot missed';
        this.later(() => { if (this.ball === o) this.applyLost(1, why); }, o.flight + 250);
        return;
      }
      const r = Math.random();
      const pPerfect = clamp(0.45 / lvl - 0.02 * o.speed, 0.1, 0.7);
      const pScraped = clamp(0.1 * lvl + 0.012 * o.speed, 0.05, 0.4);
      gr = r < pPerfect ? 'perfect' : r < pPerfect + pScraped ? 'scraped' : 'good';
      hard = o.sitter ? Math.random() < 0.85 / lvl : Math.random() < 0.3;
    }
    const shot = G.nextShot(this.botSwing(o, { hard }), o, gr, { tableF: this.tableF, difficulty: this.cfg.difficulty });
    this.later(() => { if (this.ball === o) this.incomingShot(1, 0, shot, o.arrive); }, Math.max(0, o.arrive - performance.now() - 50));
  }

  botServe() {
    if (this.phase !== 'serve' || this.server !== 1) return;
    const shot = G.nextShot(this.botSwing(null), null, 'good', { tableF: this.tableF, serve: true, difficulty: this.cfg.difficulty });
    this.incomingShot(1, 0, shot, performance.now() + 200);
  }

  // ---- network ----
  onNet(m) {
    switch (m.type) {
      case 'shot': {
        const from = this.idx(m.from), to = this.idx(m.to);
        if (from < 0 || to < 0) return;
        this.clearTimers();
        this.rally = m.rally;
        this.incomingShot(from, to, m.shot, net.toLocal(m.hit));
        break;
      }
      case 'lost': this.applyLost(this.idx(m.from), m.msg); break;
      case 'rematch': this.reset(); break;
      case 'left': this.playerLeft(m.pid); break;
    }
  }

  playerLeft(pid) {
    const i = this.idx(pid);
    if (i < 0 || !this.alive[i]) return;
    if (!this.group) { this.hostGone('Your opponent left'); return; }
    this.alive[i] = false; this.lives[i] = 0;
    const involved = this.ball && (this.ball.to === i || this.ball.from === i);
    if (this.groupServer === i) this.groupServer = this.nextAlive(i);
    this.status(`${this.players[i].name} LEFT`, '');
    if (this.checkOver()) { this.render(); return; }
    if (involved || this.phase === 'serve') { this.clearTimers(); sound.stopIncoming(); this.startPoint(2000); }
    else this.render();
  }

  hostGone(text = 'The host left') {
    if (match !== this) return;
    this.clearTimers();
    sound.stopIncoming();
    this.phase = 'over';
    this.status('DISCONNECTED', text, 'bad');
    setTimeout(() => { if (match === this) leave(); }, 2500);
  }

  destroy() {
    clearInterval(this.tick);
    this.clearTimers();
    sound.stopIncoming();
    glow(0, 0);
  }
}

// debug handle (handy for testing from the console)
window.__gp = { get match() { return match; }, get net() { return net; }, motion, sound, settings, timing };

setInterval(() => {
  const el = $('#link-info');
  if (match?.kind === 'net' && net) el.textContent = net.isHost ? `host · ${match.n} players` : (net.rtt != null ? `link ${Math.round(net.rtt)}ms` : 'syncing…');
  else el.textContent = match ? (match.kind === 'train' ? 'training' : 'vs bot') : '';
}, 1000);
