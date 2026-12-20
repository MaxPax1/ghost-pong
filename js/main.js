import { Motion } from './motion.js';
import { Sound } from './audio.js';
import { Net, randomCode } from './net.js';
import * as G from './game.js';
import { initHaptics, haptic } from './haptics.js';

const $ = (s) => document.querySelector(s);
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

// ---------- settings ----------
const DEFAULTS = { hand: 'R', table: 'normal', latency: '0', strict: 'easy', visual: 'on', bot: 'normal' };
let settings = { ...DEFAULTS };
try { settings = { ...DEFAULTS, ...JSON.parse(localStorage.getItem('gp.settings') || '{}') }; } catch { /* defaults */ }
const saveSettings = () => localStorage.setItem('gp.settings', JSON.stringify(settings));

const motion = new Motion();
const sound = new Sound();
let net = null;
let match = null;
let current = 's-start';
let afterCalib = null;

function show(id) {
  current = id;
  document.querySelectorAll('.screen').forEach((s) => s.classList.toggle('active', s.id === id));
}

function flash(kind) {
  document.body.classList.remove('flash-good', 'flash-bad');
  void document.body.offsetWidth;
  document.body.classList.add(kind === 'good' ? 'flash-good' : 'flash-bad');
}

function glow(x, amount) {
  const l = $('#glow-left'), r = $('#glow-right');
  if (amount <= 0) { l.style.opacity = 0; r.style.opacity = 0; return; }
  const left = x < -0.2 ? 1 : x > 0.2 ? 0 : 0.5;
  const right = x > 0.2 ? 1 : x < -0.2 ? 0 : 0.5;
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
window.addEventListener('keydown', (e) => {
  const k = KEYS[e.key.toLowerCase()];
  if (!k || e.repeat || current === 's-join') return;
  const incoming = match?.incoming;
  onSwing({
    t: performance.now(), side: k[0], spin: k[1], sidespin: 0,
    strength: e.shiftKey ? 0.9 : 0.5,
    face: incoming ? -30 * incoming.spin : 0, path: 0,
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

// In-app browsers (Instagram, Messenger, …) often block motion and audio.
if (/FBAN|FBAV|Instagram|Messenger|Line\/|Snapchat|LinkedInApp|GSA\//i.test(navigator.userAgent)) {
  $('#inapp-warn').classList.remove('hidden');
}

// Sound & sensor test screen
$('#btn-test').onclick = () => show('s-test');
$('#test-left').onclick = () => sound.testBall(-1);
$('#test-right').onclick = () => sound.testBall(1);
$('#test-top').onclick = () => sound.testBall(0, 0.8);
$('#test-back').onclick = () => sound.testBall(0, -0.8);
let lastCount = 0;
setInterval(() => {
  const c = motion.count || 0, rate = c - lastCount; lastCount = c;
  if (current !== 's-test') return;
  const ok = (b) => (b ? '✅' : '❌');
  const st = sound.ctx ? sound.ctx.state : 'not started';
  $('#diag').innerHTML = [
    `${ok(sound.running)} Audio: ${st}${sound.running ? '' : ' (tap anywhere)'}`,
    `${ok(rate > 20)} Motion sensor: ${rate} readings/sec`,
    `${ok(!!motion.calib)} Swing calibrated`,
    `${ok($('#inapp-warn').classList.contains('hidden'))} Browser: ${$('#inapp-warn').classList.contains('hidden') ? 'OK' : 'in-app browser, open in Safari'}`,
    `Audio delay setting: ${settings.latency}ms`,
  ].join('<br>');
}, 1000);

let wakeLock = null;
async function keepAwake() {
  try { wakeLock = await navigator.wakeLock?.request('screen'); } catch { /* not supported */ }
}
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') { sound.resume(); if (wakeLock) keepAwake(); }
});

function needsCalibration() { return motion.hasSensor && !motion.calib; }

function updateMenuNote() {
  $('#menu-note').textContent = !motion.hasSensor ? 'No motion sensor found. Keyboard mode is on (see the bottom of the screen).'
    : motion.calib ? 'Swing calibrated ✓' : 'First: calibrate your swing (20 seconds).';
}

// ---------- menu ----------
function gated(fn) {
  return () => {
    if (needsCalibration()) { afterCalib = fn; startCalibration(); } else fn();
  };
}
$('#btn-practice').onclick = gated(() => startMatch('bot'));
$('#btn-host').onclick = gated(hostGame);
$('#btn-join').onclick = gated(() => { show('s-join'); $('#join-status').textContent = ''; $('#join-code').value = ''; });
$('#btn-calib').onclick = () => { afterCalib = null; startCalibration(); };
$('#btn-settings').onclick = () => { renderSettings(); show('s-settings'); };
$('#btn-howto').onclick = () => show('s-howto');
document.querySelectorAll('.back').forEach((b) => b.onclick = () => { if (net && !match) { net.close(); net = null; } show('s-menu'); updateMenuNote(); });

// ---------- settings ----------
function renderSettings() {
  document.querySelectorAll('.seg').forEach((seg) => {
    const key = seg.dataset.setting;
    seg.querySelectorAll('button').forEach((b) => {
      b.classList.toggle('on', b.dataset.value === String(settings[key]));
      b.onclick = () => { settings[key] = b.dataset.value; saveSettings(); renderSettings(); };
    });
  });
}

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
  if (cal.stage === 'fh') { i.textContent = 'Do 3 normal FOREHAND swings (flat, medium speed)'; c.textContent = prog(cal.fh.length); }
  else if (cal.stage === 'bh') { i.textContent = 'Now 3 normal BACKHAND swings'; c.textContent = prog(cal.bh.length); }
  else if (cal.stage === 'done') {
    i.textContent = 'Calibrated ✓ Now experiment: brush UP for topspin, chop DOWN for backspin, swing harder for power.';
    c.textContent = '✓';
  } else { i.textContent = cal.reason + ' Tap Redo.'; c.textContent = '✕'; }
}
$('#cal-redo').onclick = () => startCalibration();
$('#cal-done').onclick = () => {
  motion.recorder = null;
  const next = afterCalib; afterCalib = null;
  if (next && motion.calib) next(); else { show('s-menu'); updateMenuNote(); }
};

// ---------- multiplayer setup ----------
async function hostGame() {
  show('s-host');
  $('#host-status').textContent = 'Creating room…';
  $('#host-code').textContent = '····';
  net?.close();
  net = new Net();
  for (let tries = 0; tries < 3; tries++) {
    const code = randomCode();
    try {
      await net.host(code);
      $('#host-code').textContent = code;
      $('#host-status').textContent = 'Waiting for your opponent to join…';
      break;
    } catch (e) {
      if (e?.type !== 'unavailable-id' || tries === 2) {
        $('#host-status').textContent = 'Could not create a room (' + (e?.type || e?.message || 'error') + '). Check the internet connection.';
        return;
      }
      net.close(); net = new Net();
    }
  }
  const n = net;
  n.onOpen = () => {
    if (net !== n) return;
    n.send({ type: 'config', table: settings.table });
    startMatch('net');
  };
}

$('#join-code').addEventListener('input', (e) => { e.target.value = e.target.value.toUpperCase().replace(/[^A-Z]/g, ''); });
$('#btn-join-go').onclick = async () => {
  const code = $('#join-code').value.trim().toUpperCase();
  if (code.length !== 4) { $('#join-status').textContent = 'The code has 4 letters.'; return; }
  $('#join-status').textContent = 'Connecting…';
  net?.close();
  net = new Net();
  try {
    await net.join(code);
    startMatch('net');
  } catch (e) {
    $('#join-status').textContent = e?.type === 'peer-unavailable' ? 'No room with that code.' : 'Could not connect. Try the same Wi-Fi or a hotspot.';
    net?.close(); net = null;
  }
};

function startMatch(mode) {
  match?.destroy();
  match = new Match(mode);
  show('s-game');
}

function leave() {
  match?.destroy(); match = null;
  net?.close(); net = null;
  glow(0, 0);
  show('s-menu'); updateMenuNote();
}
$('#btn-leave').onclick = leave;
$('#btn-over-menu').onclick = leave;
$('#btn-rematch').onclick = () => {
  if (!match) return;
  if (match.mode === 'net') net?.send({ type: 'rematch' });
  match.reset();
};

// ---------- the match ----------
class Match {
  constructor(mode) {
    this.mode = mode;
    this.timers = [];
    this.tableF = G.TABLE_F[settings.table] || 1;
    sound.latency = Number(settings.latency) || 0;
    sound.distance = 2.6 * this.tableF;
    $('#opp-name').textContent = mode === 'bot' ? 'BOT' : 'THEM';
    if (mode === 'net') {
      net.onMessage = (m) => this.onNet(m);
      net.onClose = () => this.disconnected();
    }
    this.tick = setInterval(() => this.update(), 25);
    this.reset();
  }

  reset() {
    this.clearTimers();
    sound.stopIncoming();
    this.my = 0; this.opp = 0;
    this.first = this.mode === 'bot' || net?.isHost ? 'me' : 'opp';
    $('#over').classList.add('hidden');
    $('#readout').textContent = '';
    this.startPoint(1200);
  }

  get server() { return G.nextServer(this.my, this.opp, this.first); }
  later(fn, ms) { this.timers.push(setTimeout(fn, ms)); }
  clearTimers() { this.timers.forEach(clearTimeout); this.timers = []; }

  status(big, small = '', cls = '') {
    const b = $('#status-big');
    b.textContent = big; b.className = cls;
    $('#status-small').textContent = small;
  }

  render() {
    $('#score-me').textContent = this.my;
    $('#score-opp').textContent = this.opp;
    const srv = this.phase === 'over' ? null : this.server;
    $('#srv-me').classList.toggle('on', srv === 'me');
    $('#srv-opp').classList.toggle('on', srv === 'opp');
  }

  startPoint(delay) {
    this.phase = 'between';
    this.incoming = null; this.outgoing = null; this.rally = 0;
    this.render();
    this.later(() => {
      if (this.phase !== 'between') return;
      this.phase = 'serve';
      this.render();
      if (this.server === 'me') {
        this.status('YOUR SERVE', 'Swing to serve');
        sound.serveCue(); haptic();
      } else {
        this.status('THEIR SERVE', 'Get ready…');
        if (this.mode === 'bot') this.later(() => this.botServe(), 1300 + Math.random() * 1200);
      }
    }, delay);
  }

  onSwing(sw) {
    $('#readout').textContent = G.describeSwing(sw);
    if (this.phase === 'serve' && this.server === 'me') {
      const shot = G.makeShot(sw, { tableF: this.tableF, serve: true });
      this.sendShot(shot, sw.t, 'Served');
      return;
    }
    const b = this.incoming;
    if (this.phase === 'rally' && b && !b.done) {
      if (sw.t < b.arrive - G.halfWindow(b) - 400) return;   // a warm-up swing, ignore
      const j = G.judge(b, sw, settings);
      b.done = true;
      if (!j.ok) {
        sound.stopIncoming(); sound.whiff();
        this.lose(j.msg, G.describeBall(b, settings.hand));
        return;
      }
      this.rally++;
      const shot = G.makeShot(sw, { q: j.q, rally: this.rally, tableF: this.tableF });
      this.sendShot(shot, sw.t, G.timingText(j.dt));
    }
  }

  sendShot(shot, tLocal, label) {
    this.phase = 'rally';
    this.incoming = null;
    sound.stopIncoming();   // cut the rest of the incoming cue (e.g. PING after an early hit)
    sound.myHit(shot); haptic(); flash('good');
    // the swing peak may have been a moment ago: launch from now so the ball is never "in the past"
    const hit = Math.max(tLocal, performance.now() - 60);
    this.outgoing = { ...shot, hit, arrive: hit + shot.flight };
    sound.playOutgoing(this.outgoing);
    this.status(shot.smash ? 'SMASH!' : 'HIT ✓', label, 'good');
    if (this.mode === 'net') net.send({ type: 'shot', shot, hit: net.toShared(hit), rally: this.rally });
    else this.botRespond(this.outgoing);
  }

  // ---- bot ----
  botSwing() {
    const r = Math.random();
    const lvl = { easy: 0.7, normal: 1, hard: 1.3 }[settings.bot] || 1;
    const spin = r < 0.4 ? 0 : r < 0.7 ? 0.3 + Math.random() * 0.6 : -(0.3 + Math.random() * 0.6);
    return {
      side: Math.random() < 0.5 ? 'fh' : 'bh',
      strength: clamp((0.15 + Math.random() * 0.45) * lvl + this.rally * 0.02, 0, 0.95),
      spin: spin * Math.min(1, lvl),
      sidespin: Math.random() < 0.15 * lvl ? (Math.random() < 0.5 ? -1 : 1) * (0.4 + Math.random() * 0.5) : 0,
    };
  }

  botRespond(o) {
    const lvl = { easy: 1.5, normal: 1, hard: 0.6 }[settings.bot] || 1;
    const missP = clamp((0.04 + 0.22 * o.strength * (o.smash ? 1.6 : 1) + 0.12 * Math.abs(o.spin) + 0.1 * Math.abs(o.sidespin) + 0.012 * this.rally) * lvl, 0, 0.75);
    if (Math.random() < missP) {
      const why = o.smash ? 'Unreturnable smash' : Math.abs(o.spin) > 0.4 ? 'Bot misread your spin' : 'Bot missed';
      this.later(() => { if (this.outgoing === o) this.win(why); }, o.flight + 250);
      return;
    }
    const shot = G.makeShot(this.botSwing(), { q: (Math.random() - 0.5) * 1.6, rally: this.rally, tableF: this.tableF });
    this.receive(shot, o.arrive + (Math.random() - 0.5) * 60);
  }

  botServe() {
    if (this.phase !== 'serve' || this.server !== 'opp') return;
    this.receive(G.makeShot(this.botSwing(), { tableF: this.tableF, serve: true }), performance.now() + 200);
  }

  // ---- a ball flying at me ----
  receive(shot, hitLocal) {
    this.phase = 'rally';
    const ball = { ...shot, hit: hitLocal, arrive: hitLocal + shot.flight, done: false };
    this.incoming = ball;
    this.outgoing = null;
    this.render();
    sound.playIncoming(ball);
    this.later(() => { if (this.incoming === ball && !ball.done) this.status('●', '', 'incoming'); }, Math.max(0, hitLocal - performance.now()));
  }

  update() {
    const now = performance.now();
    const b = this.incoming;
    if (b && !b.done) {
      if (settings.visual === 'on') glow(b.x, clamp((now - b.hit) / (b.arrive - b.hit), 0, 1) ** 2);
      else glow(0, 0);
      // grace period: the swing is only analysed after it finishes
      if (now > b.arrive + G.halfWindow(b) + 320) {
        b.done = true;
        sound.stopIncoming();
        this.lose('MISSED', G.describeBall(b, settings.hand));
      }
    } else glow(0, 0);
  }

  lose(msg, detail = '') {
    if (this.mode === 'net') net.send({ type: 'lost', msg });
    this.opp++;
    sound.lose(); haptic(60); flash('bad');
    this.status(msg, detail, 'bad');
    this.afterPoint();
  }

  win(msg) {
    this.my++;
    sound.win(); haptic();
    this.status('YOUR POINT', msg, 'good');
    this.afterPoint();
  }

  afterPoint() {
    this.incoming = null; this.outgoing = null;
    this.clearTimers();
    const w = G.winner(this.my, this.opp);
    if (w) {
      this.phase = 'over';
      this.render();
      this.later(() => {
        $('#over-title').textContent = w === 'me' ? 'YOU WIN' : 'YOU LOSE';
        $('#over-score').textContent = `${this.my} – ${this.opp}`;
        $('#over').classList.remove('hidden');
      }, 1200);
      return;
    }
    this.startPoint(2200);
  }

  onNet(m) {
    switch (m.type) {
      case 'config':
        this.tableF = G.TABLE_F[m.table] || 1;
        sound.distance = 2.6 * this.tableF;
        break;
      case 'shot':
        this.rally = m.rally;
        this.receive(m.shot, net.toLocal(m.hit));
        break;
      case 'lost':
        this.win(m.msg === 'MISSED' ? 'They missed it' : `Them: ${m.msg}`);
        break;
      case 'rematch':
        this.reset();
        break;
    }
  }

  disconnected() {
    if (match !== this) return;
    this.clearTimers();
    sound.stopIncoming();
    this.phase = 'over';
    this.status('DISCONNECTED', 'Back to the menu…', 'bad');
    setTimeout(() => { if (match === this) leave(); }, 2500);
  }

  destroy() {
    clearInterval(this.tick);
    clearInterval(this.linkTimer);
    this.clearTimers();
    sound.stopIncoming();
    glow(0, 0);
  }
}

// debug handle (handy for testing from the console)
window.__gp = { get match() { return match; }, motion, sound, settings };

// show connection quality in game
setInterval(() => {
  $('#audio-warn').classList.toggle('hidden', !(current === 's-game' && sound.ctx && !sound.running));
  const el = $('#link-info');
  if (match?.mode === 'net' && net) el.textContent = net.rtt != null ? `link ${Math.round(net.rtt)}ms` : (net.isHost ? 'host' : 'syncing…');
  else el.textContent = match ? 'practice' : '';
}, 1000);
