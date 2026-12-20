import { Motion } from './motion.js';
import { Sound } from './audio.js';
import { Net, randomCode, MAX_PLAYERS } from './net.js';
import * as G from './game.js';
import { initHaptics, haptic } from './haptics.js';
import { initTelemetry, track, setRoom } from './telemetry.js';
import { gripArt, swingArt, bigTick } from './draw.js';
import { TableView, shotIcon, timingBarHTML } from './table.js';
import { Tutorial } from './tutorial.js';

const $ = (s) => document.querySelector(s);
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// ---------- settings & learned timing ----------
const DEFAULTS = { difficulty: 'easy', hand: 'R', table: 'normal', spinRules: 'off', flipAim: 'no', visual: 'on', bot: 'normal', name: '', data: 'on' };
let settings = { ...DEFAULTS };
try { settings = { ...DEFAULTS, ...JSON.parse(localStorage.getItem('gp.settings') || '{}') }; } catch { /* defaults */ }
delete settings.strict; delete settings.latency;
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
motion.hand = settings.hand;
initTelemetry({ isEnabled: () => settings.data !== 'off', getName: () => settings.name || '' });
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
  document.body.classList.remove('flash-good', 'flash-bad');
  void document.body.offsetWidth;
  document.body.classList.add(kind === 'good' ? 'flash-good' : 'flash-bad');
}

function glowColor(c) {
  for (const el of [$('#glow-left'), $('#glow-right')]) { el.classList.toggle('gold', c === 'gold'); el.classList.toggle('red', c === 'red'); }
}

function glow(x, amount) {
  const l = $('#glow-left'), r = $('#glow-right');
  if (amount <= 0) { l.style.opacity = 0; r.style.opacity = 0; return; }
  const left = x < -0.25 ? 1 : x > 0.25 ? 0 : 0.5;
  const right = x > 0.25 ? 1 : x < -0.25 ? 0 : 0.5;
  l.style.opacity = (left * amount).toFixed(2);
  r.style.opacity = (right * amount).toFixed(2);
}

// Swing in a few symbols: FH ↗ ⤴ ▮▮▮▯▯
function shortSwing(sw) {
  if (!sw) return '';
  const side = sw.sideSure === false ? '?' : sw.side === 'fh' ? 'FH' : 'BH';
  const aim = (sw.aim || 0) < -0.25 ? '↖' : (sw.aim || 0) > 0.25 ? '↗' : '↑';
  const spin = sw.spin > 0.05 ? ' ⤴' : sw.spin < -0.05 ? ' ⤵' : '';
  const p = Math.round(clamp(sw.strength || 0, 0, 1) * 5);
  return `${side} ${aim}${spin}  ${'▮'.repeat(p)}${'▯'.repeat(5 - p)}${sw.strength >= G.HARD ? ' 💥' : ''}`;
}

// Is this swing harder than MY usual swing (for a smash)? Paddle speed is real km/h, but people
// swing very differently, so the smash bar is "clearly harder than you normally hit".
const kmhTxt = (k) => `${Number(k || 0).toFixed(1)} km/h`;
const recentKmh = (() => { try { return JSON.parse(localStorage.getItem('gp.kmh') || '[]').filter(Number.isFinite).slice(-20); } catch { return []; } })();
function isHard(kmh) {
  if (!Number.isFinite(kmh)) return false;
  const sorted = recentKmh.slice().sort((a, b) => a - b);
  const med = sorted.length >= 5 ? sorted[sorted.length >> 1] : 34;
  recentKmh.push(kmh); if (recentKmh.length > 20) recentKmh.shift();
  localStorage.setItem('gp.kmh', JSON.stringify(recentKmh.map((v) => Math.round(v * 10) / 10)));
  return kmh >= Math.max(25, med * 1.15);
}

// ---------- swing routing ----------
function onSwing(sw) {
  if (current === 's-calib' && !motion.recorder) {
    if (cal) { cal.read = shortSwing(sw); $('#cal-read').textContent = cal.read; }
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
    strength: e.shiftKey ? 0.9 : 0.5, kmh: e.shiftKey ? 55 : 32,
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
  if (inviteCode.length === 4) joinInvite();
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

// Opened from an invite link (?room=ABCD): after Tap to start, go straight into that room.
const inviteCode = (new URLSearchParams(location.search).get('room') || '').toUpperCase().replace(/[^A-Z]/g, '').slice(0, 4);
if (inviteCode.length === 4) { $('#invite-note').textContent = `You're invited to room ${inviteCode}`; $('#invite-note').classList.remove('hidden'); }
function joinInvite() {
  history.replaceState(null, '', location.pathname);
  $('#btn-join').onclick();
  $('#join-code').value = inviteCode;
  if (settings.name) $('#btn-join-go').onclick(); else { $('#join-status').textContent = 'Type your name, then Join.'; $('#join-name').focus(); }
}

const needsCalibration = () => false;   // calibration is optional: the phone learns your strokes while you play

function updateMenuNote() {
  const vet = localStorage.getItem('gp.tutDone') === '1';   // new players: How to play first and orange
  $('#home-btns').classList.toggle('veteran', vet);
  $('#btn-howto').classList.toggle('primary', !vet);
  $('#btn-host').classList.toggle('primary', vet);
  $('#menu-note').textContent = !motion.hasSensor ? 'No motion sensor found: keyboard mode (see the bottom of the screen).'
    : motion.side.learning ? '✓ Ready · your first ~10 hits teach the phone your forehand & backhand' : '✓ Ready';
}

// ---------- menu ----------
function gated(fn) {
  return () => { if (needsCalibration()) { afterCalib = fn; startCalibration(); } else fn(); };
}
$('#btn-training').onclick = gated(() => startLocal('train'));
$('#btn-practice').onclick = gated(() => startLocal('bot'));
$('#btn-host').onclick = gated(hostLobby);
$('#btn-join').onclick = gated(() => {
  if (net && !match) { net.close(); net = null; lobby = null; }   // leave the room this phone was hosting
  show('s-join');
  $('#join-status').textContent = ''; $('#join-code').value = ''; $('#join-players').innerHTML = ''; $('#join-seat').textContent = '';
  $('#join-name').value = settings.name;
  $('#btn-join-go').disabled = false;
});
$('#btn-calib').onclick = () => { afterCalib = null; startCalibration(); };
$('#btn-settings').onclick = () => { renderSettings(); show('s-settings'); };
$('#btn-howto').onclick = () => startTutorial();
$('#btn-rules').onclick = () => show('s-howto');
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
        if (key === 'hand' && motion.hand !== settings.hand) { motion.hand = settings.hand; motion.side.reset(); }   // relearn the strokes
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
$('#test-sitter').onclick = () => sound.testBall(0.6, 0, { sitter: true });
$('#test-smash').onclick = () => sound.testBall(-0.6, 0, { smash: true, speed: 140 });
$('#test-fast').onclick = () => sound.testBall(0.6, 0, { speed: 85 });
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

// ---------- calibration: quick (default, ~20 s) + optional advanced (~2 min) ----------
const ADV_TASKS = [
  ['fh-flat', 'fh', 'flat', 'Forehand'], ['bh-flat', 'bh', 'flat', 'Backhand'],
  ['fh-top', 'fh', 'top', 'Forehand topspin'], ['fh-back', 'fh', 'back', 'Forehand backspin'],
  ['bh-top', 'bh', 'top', 'Backhand topspin'], ['bh-back', 'bh', 'back', 'Backhand backspin'],
  ['fh-aimL', 'fh', 'aimL', 'Forehand · aim left'], ['fh-aimR', 'fh', 'aimR', 'Forehand · aim right'],
  ['bh-aimL', 'bh', 'aimL', 'Backhand · aim left'], ['bh-aimR', 'bh', 'aimR', 'Backhand · aim right'],
  ['fh-hard', 'fh', 'hard', 'Forehand · HARD'], ['fh-soft', 'fh', 'soft', 'Forehand · soft'],
];
const ADV_REPS = 2;
const dotsOf = (n, of) => '●'.repeat(n) + '○'.repeat(Math.max(0, of - n));
let cal = null;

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

function startCalibration() {
  cal = { stage: 'grip', fh: [], bh: [], read: '' };
  motion.recorder = null;
  show('s-calib');
  renderCal();
}

function startAdvanced() {
  if (!motion.calib) { startCalibration(); return; }
  cal = { stage: 'adv', i: 0, n: 0, res: [], read: '' };
  motion.recorder = calRecord;
  renderCal();
}

const dot3 = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const meanDir = (list) => { const v = [0, 1, 2].map((k) => list.reduce((s, f) => s + f.rotDir[k], 0)); const n = Math.hypot(...v) || 1; return v.map((x) => x / n); };

// Is this movement the arm coming BACK after a swing (it turns the opposite way)?
function isRecovery(f) {
  if (cal.stage === 'fh') return cal.fh.length > 0 && dot3(f.rotDir, meanDir(cal.fh)) < 0;
  if (cal.stage === 'bh') return dot3(f.rotDir, meanDir(cal.fh)) > 0.2 || (cal.bh.length > 0 && dot3(f.rotDir, meanDir(cal.bh)) < 0);
  if (cal.stage === 'adv' && motion.calib) {
    const conf = dot3(f.rotDir, motion.calib.k), want = ADV_TASKS[cal.i][1];
    return want === 'fh' ? conf < -0.2 : conf > 0.2;
  }
  return false;
}

// Tap the button, then swing: only that one swing is recorded.
function calArm() {
  if (!cal) return;
  clearTimeout(cal.armT);
  cal.armed = false; cal.read = '';
  renderCal();
  // a short moment so the tap itself isn't read as a movement
  cal.armT = setTimeout(() => {
    if (!cal) return;
    cal.armed = true; haptic(); renderCal();
    cal.armT = setTimeout(() => { if (cal?.armed) { cal.armed = false; cal.read = 'no swing seen · tap again'; renderCal(); } }, 7000);
  }, 250);
}

function calRecord(f) {
  if (!cal || !cal.armed) return false;
  if (isRecovery(f)) return false;   // not counted, no tick
  cal.armed = false; clearTimeout(cal.armT);
  sound.calTick(); haptic();
  if (cal.stage === 'fh' || cal.stage === 'bh') {
    cal[cal.stage].push(f);
    cal.read = '✓';
    if (cal.stage === 'fh' && cal.fh.length >= 3) cal.stage = 'bh';
    else if (cal.stage === 'bh' && cal.bh.length >= 3) {
      const res = motion.buildCalibration(cal.fh, cal.bh);
      track('calibration', { ok: res.ok, reason: res.reason, fh: cal.fh, bh: cal.bh, calib: motion.calib, hand: settings.hand });
      motion.recorder = null;
      cal.stage = res.ok ? 'done' : 'fail';
      cal.reason = res.reason;
      cal.read = '';
      if (res.ok) sound.win(); else sound.lose();
    }
  } else if (cal.stage === 'adv') {
    const [label, , , txt] = ADV_TASKS[cal.i];
    const r = motion.analyse(f);
    const ok = labCheck(label, r);
    const { raw, ...feat } = f;
    cal.res.push({ label, ok });
    track('lab_swing', { label, ok, reading: r, feat, raw, hand: settings.hand });
    cal.read = `${ok ? '✓' : '✗'} ${shortSwing(r)}`;
    void txt;
    if (++cal.n >= ADV_REPS) { cal.i++; cal.n = 0; }
    if (cal.i >= ADV_TASKS.length) finishAdvanced();
  }
  renderCal();
  return true;
}

// Undo the last recorded swing.
function calUndo() {
  if (!cal) return;
  if (cal.stage === 'fh' || cal.stage === 'bh') {
    if (cal[cal.stage].length) cal[cal.stage].pop();
    else if (cal.stage === 'bh' && cal.fh.length) { cal.stage = 'fh'; cal.fh.pop(); }
  } else if (cal.stage === 'adv' && cal.res.length) {
    const last = cal.res.pop();
    if (cal.n > 0) cal.n--; else { cal.i = Math.max(0, cal.i - 1); cal.n = ADV_REPS - 1; }
    track('lab_undo', { label: last.label });
  }
  cal.read = '↶';
  cal.armed = false;
  renderCal();
}

function finishAdvanced() {
  motion.recorder = null;
  cal.stage = 'advdone';
  const good = cal.res.filter((x) => x.ok).length;
  track('lab_done', { good, total: cal.res.length, res: cal.res });
  sound.win();
}

function renderCal() {
  const art = $('#cal-art'), step = $('#cal-step'), dots = $('#cal-dots'), btns = $('#cal-btns');
  const hand = settings.hand;
  const setArt = (key, html) => { if (cal.artKey !== key) { art.innerHTML = html; cal.artKey = key; } };
  const buttons = (list) => {
    btns.innerHTML = list.map(([id, label, cls]) => `<button id="${id}" class="${cls || ''}">${label}</button>`).join('');
    list.forEach(([id, , , fn]) => { $('#' + id).onclick = fn; });
  };
  $('#cal-read').textContent = cal.read || '';
  const swingBtn = ['cal-arm', cal.armed ? 'Swing now!' : 'Tap, then swing', cal.armed ? 'big armed' : 'big', calArm];
  if (!motion.hasSensor) {
    $('#cal-level').textContent = 'CALIBRATE'; $('#cal-prog').textContent = '';
    setArt('none', bigTick(false)); step.textContent = 'No motion sensor here. Keyboard mode needs no calibration.';
    dots.textContent = ''; buttons([['cal-x', 'Back', 'ghost', exitCalibration]]);
    return;
  }
  const quick = ['grip', 'fh', 'bh', 'done', 'fail'].includes(cal.stage);
  $('#cal-level').textContent = quick ? 'CALIBRATE · QUICK' : 'CALIBRATE · ADVANCED';
  switch (cal.stage) {
    case 'grip':
      $('#cal-prog').textContent = '1 / 3';
      setArt('grip', gripArt());
      step.textContent = 'Hold it like a paddle';
      dots.textContent = '';
      buttons([['cal-go', 'Ready', 'big', () => { cal.stage = 'fh'; motion.recorder = calRecord; renderCal(); }]]);
      break;
    case 'fh':
    case 'bh':
      $('#cal-prog').textContent = cal.stage === 'fh' ? '2 / 3' : '3 / 3';
      setArt(cal.stage, swingArt({ stroke: cal.stage, hand }));
      step.textContent = cal.stage === 'fh' ? 'Forehand × 3' : 'Backhand × 3';
      dots.textContent = dotsOf(cal[cal.stage].length, 3);
      buttons([['cal-undo', '↶ Undo', 'ghost', calUndo], swingBtn]);
      break;
    case 'done':
      $('#cal-prog').textContent = '✓';
      setArt('done', bigTick(true));
      step.textContent = 'Done! Try a swing';
      dots.textContent = '';
      buttons([['cal-adv', 'Advanced · 2 min', 'ghost', startAdvanced], ['cal-play', afterCalib ? 'Play ▶' : 'Done', 'big', exitCalibration]]);
      break;
    case 'fail':
      $('#cal-prog').textContent = '';
      setArt('fail', bigTick(false));
      step.textContent = cal.reason || 'Try again';
      dots.textContent = '';
      buttons([['cal-redo', 'Redo', 'big', startCalibration]]);
      break;
    case 'adv': {
      const [, stroke, kind, txt] = ADV_TASKS[cal.i];
      $('#cal-prog').textContent = `${cal.i + 1} / ${ADV_TASKS.length}`;
      setArt('adv' + cal.i, swingArt({ stroke, hand, kind }));
      step.textContent = `${txt} × ${ADV_REPS}`;
      dots.textContent = dotsOf(cal.n, ADV_REPS);
      buttons([
        ['cal-undo', '↶', 'ghost', calUndo],
        ['cal-skip', 'Skip', 'ghost', () => { cal.i++; cal.n = 0; cal.armed = false; if (cal.i >= ADV_TASKS.length) finishAdvanced(); renderCal(); }],
        swingBtn,
      ]);
      break;
    }
    case 'advdone': {
      $('#cal-prog').textContent = '✓';
      const good = cal.res.filter((x) => x.ok).length;
      setArt('advdone', bigTick(true));
      step.textContent = `Thanks! ${good}/${cal.res.length} read right`;
      dots.textContent = '';
      buttons([['cal-ok', afterCalib ? 'Play ▶' : 'Done', 'big', exitCalibration]]);
      break;
    }
  }
}

function exitCalibration() {
  if (cal?.stage === 'adv') finishAdvanced();
  if (cal) { cal.armed = false; clearTimeout(cal.armT); }
  motion.recorder = null;
  const next = afterCalib; afterCalib = null;
  if (next && !needsCalibration()) next(); else { show('s-menu'); updateMenuNote(); }
}
$('#cal-exit').onclick = exitCalibration;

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
// Seats around a round table, seen from above. You sit at the bottom; the next player in the
// list sits on your RIGHT, so the list runs counter-clockwise. The host can drag a name onto
// another seat (or tap two names) to swap them, so the order matches where people really stand.
let seatPick = null;
function seatsHTML(players, editable) {
  const n = players.length, R = 112, C = 150;
  const meI = Math.max(0, players.findIndex((p) => p.pid === net?.myId));
  const chips = players.map((p, i) => {
    const a = Math.PI / 2 - ((i - meI) * 2 * Math.PI) / n;
    const x = C + R * Math.cos(a), y = C + R * Math.sin(a);
    const cls = ['seat', p.pid === net?.myId ? 'me' : '', seatPick === i ? 'pick' : ''].join(' ');
    return `<div class="${cls}" data-i="${i}" style="left:${x}px;top:${y}px">${esc(p.name)}</div>`;
  }).join('');
  return `<div class="seats${editable ? ' edit' : ''}"><div class="rtable">🏓</div>${chips}</div>`;
}
function swapSeats(i, j) {
  if (i === j || !lobby || !net?.isHost) return;
  const L = lobby.players; [L[i], L[j]] = [L[j], L[i]];
  seatPick = null;
  haptic();
  broadcastLobby();
}
function wireSeats(box) {
  const root = box.querySelector('.seats.edit');
  if (!root) return;
  let drag = null;
  root.querySelectorAll('.seat').forEach((el) => {
    el.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      el.setPointerCapture(e.pointerId);
      drag = { el, i: Number(el.dataset.i), x0: e.clientX, y0: e.clientY, left: parseFloat(el.style.left), top: parseFloat(el.style.top), moved: false };
    });
    el.addEventListener('pointermove', (e) => {
      if (!drag || drag.el !== el) return;
      const dx = e.clientX - drag.x0, dy = e.clientY - drag.y0;
      if (Math.hypot(dx, dy) > 8) drag.moved = true;
      if (drag.moved) { el.classList.add('drag'); el.style.left = drag.left + dx + 'px'; el.style.top = drag.top + dy + 'px'; }
    });
    el.addEventListener('pointerup', (e) => {
      if (!drag || drag.el !== el) return;
      const d = drag; drag = null;
      if (!d.moved) {                                  // tap: pick, then tap another to swap
        if (seatPick == null) { seatPick = d.i; renderLobby(); } else if (seatPick === d.i) { seatPick = null; renderLobby(); } else swapSeats(seatPick, d.i);
        return;
      }
      // dropped: swap with the nearest other seat
      const r = el.getBoundingClientRect(), cx = r.left + r.width / 2, cy = r.top + r.height / 2;
      let best = null, bd = 1e9;
      root.querySelectorAll('.seat').forEach((o) => {
        if (o === el) return;
        const q = o.getBoundingClientRect(), dd = Math.hypot(q.left + q.width / 2 - cx, q.top + q.height / 2 - cy);
        if (dd < bd) { bd = dd; best = Number(o.dataset.i); }
      });
      if (best != null && bd < 70) swapSeats(d.i, best); else renderLobby();
    });
  });
}
function renderLobby() {
  if (!lobby) return;
  const host = net?.isHost;
  const box = $(host ? '#host-players' : '#join-players');
  if (lobby.players.length >= 3) {
    box.innerHTML = seatsHTML(lobby.players, host);
    wireSeats(box);
    $(host ? '#host-seat' : '#join-seat').textContent = host
      ? 'Stand around the table like this. Drag a name (or tap two) to swap places.'
      : 'Stand around the table like this. The host can move people.';
  } else {
    seatPick = null;
    box.innerHTML = lobby.players.map((p) => `<span class="${p.pid === net?.myId ? 'me' : ''}">${esc(p.name)}</span>`).join('');
    $(host ? '#host-seat' : '#join-seat').textContent = '';
  }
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
    try { await net.host(code, myName($('#host-name'))); $('#host-code').textContent = code; ok = true; setRoom(code); track('host_ok', {}); }
    catch (e) {
      track('host_fail', { error: e?.type, steps: net.steps });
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
  n.onClosed = () => {
    if (net !== n) return;
    track('host_lost', {});
    if (match) { match.status('CONNECTION LOST', 'Check the internet, then host again', 'bad'); }
    else $('#host-status').textContent = 'Lost the connection to the server. Go back and host again.';
  };
  n.onPeerLeft = (pid) => {
    if (net !== n) return;
    if (match) { n.broadcast({ type: 'left', pid }); match.playerLeft(pid); }
    else { lobby.players = lobby.players.filter((p) => p.pid !== pid); broadcastLobby(); }
  };
}
$('#btn-invite').onclick = async () => {
  const code = net?.code;
  if (!code || !net?.isHost) return;
  const url = `${location.origin}/?room=${code}`;
  try {
    if (navigator.share) await navigator.share({ title: 'Ghost Pong', text: `Join my Ghost Pong room ${code}`, url });
    else { await navigator.clipboard.writeText(url); $('#host-status').textContent = 'Link copied. Paste it to your friends.'; }
  } catch { /* closed the share sheet */ }
};
$('#btn-host-start').onclick = () => {
  if (!lobby || lobby.players.length < 2) return;
  const msg = { type: 'start', players: lobby.players, table: settings.table, difficulty: settings.difficulty, spinRules: settings.spinRules };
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
    await n.join(code, myName($('#join-name')));
    setRoom(code); track('join_ok', { rtt: n.rtt });
    n.toHost({ type: 'hello', name: myName($('#join-name')) });
    $('#join-status').textContent = 'Joined! Waiting for the host to start…';
  } catch (e) {
    const st = n.steps || {};
    track('join_fail', { code, error: e?.type, steps: st, online: navigator.onLine });
    const mark = (v) => (v === true ? '✓' : v === false ? '✗' : '…');
    const diag = `server ${mark(st.server)} · room ${mark(st.room)}${e?.type ? ` · ${e.type}` : ''}`;
    $('#join-status').textContent = e?.type === 'peer-unavailable' ? 'No room with that code. Check the 4 letters, and the host must keep the app open.'
      : e?.type === 'full' ? 'That room is full.'
      : `Can't reach the game server. Check your internet and try again. [${diag}]`;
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
function startTutorial() {
  match?.destroy();
  match = new Match({ kind: 'tut', players: [{ name: 'YOU' }, { name: 'COACH' }], meIdx: 0, cfg: { ...settings, difficulty: 'easy' } });
  const m = match;
  m.tut = new Tutorial({ match: m, sound, onDone: () => {
    if (match !== m) return;
    localStorage.setItem('gp.tutDone', '1');
    $('#over-title').textContent = "✓ YOU'RE READY";
    $('#over-score').textContent = '';
    $('#btn-review').classList.add('hidden');
    $('#btn-rematch').textContent = 'Play the bot';
    $('#btn-rematch').dataset.next = 'bot';
    $('#over').classList.remove('hidden');
  } });
  show('s-game');
  m.tut.run();
}
function startNet(m) {
  match?.destroy();
  const meIdx = m.players.findIndex((p) => p.pid === net.myId);
  if (meIdx < 0) { $('#join-status').textContent = 'The game started without you. Join again for the next one.'; return; }
  match = new Match({ kind: 'net', players: m.players, meIdx, cfg: { table: m.table, difficulty: m.difficulty, spinRules: m.spinRules } });
  show('s-game');
}
function leave() {
  match?.destroy(); match = null;
  setRoom(null);
  net?.close(); net = null; lobby = null;
  glow(0, 0);
  show('s-menu'); updateMenuNote();
}
$('#btn-leave').onclick = leave;
$('#btn-over-menu').onclick = leave;
$('#btn-rematch').onclick = () => {
  if (!match) return;
  if ($('#btn-rematch').dataset.next === 'bot') { startLocal('bot'); return; }
  if (match.kind === 'net') net?.broadcast({ type: 'rematch' });
  match.reset();
};

// ---------- the match ----------
// One engine for everything: kind 'train' (endless, coach serves), 'bot' (1v1 vs bot),
// 'net' with 2 players (classic to 11) or 3-6 players (aim at people, 3 lives each).
const FAIL_WORD = { early: 'EARLY', late: 'LATE', side: 'WRONG SIDE', missed: 'MISSED', other: 'MISSED' };

class Match {
  constructor({ kind, players, meIdx, cfg }) {
    this.kind = kind;
    this.players = players;
    this.n = players.length;
    this.me = meIdx;
    this.cfg = { table: cfg.table || 'normal', difficulty: cfg.difficulty || 'easy', spinRules: cfg.spinRules || 'off' };
    this.group = this.n >= 3;
    this.tableF = G.TABLE_F[this.cfg.table] || 1;
    sound.distance = 3.5 * this.tableF;
    sound.latency = 0;
    this.timers = [];
    this.best = Number(localStorage.getItem('gp.best') || 0);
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
    this.rec = { points: [], cur: null, started: Date.now() };
    this.setSpeed(null);
    $('#over').classList.add('hidden');
    $('#btn-review').classList.remove('hidden');
    $('#btn-rematch').textContent = 'Rematch'; delete $('#btn-rematch').dataset.next;
    $('#readout').textContent = '';
    this.hideFail();
    if (this.group) this.status('GET IN POSITION', seatingText(this.players));
    this.startPoint(this.group ? 3000 : 1000);
  }

  name(i) { return i === this.me ? 'YOU' : this.players[i].name; }
  idx(pid) { return this.players.findIndex((p) => p.pid === pid); }
  later(fn, ms) { this.timers.push(setTimeout(fn, ms)); }
  clearTimers() { this.timers.forEach(clearTimeout); this.timers = []; }
  nextAlive(i) { for (let k = 1; k <= this.n; k++) { const j = (i + k) % this.n; if (this.alive[j]) return j; } return i; }

  get server() {
    if (this.kind === 'train' || this.kind === 'tut') return 1;
    if (this.group) return this.groupServer;
    return G.server1v1(this.score[0], this.score[1]);
  }

  status(big, small = '', cls = '') {
    const b = $('#status-big');
    b.textContent = big; b.className = cls; this.statusBig = big;
    $('#status-small').textContent = small;
  }

  // Big score at the top: 1v1 two numbers, group names + hearts, training the streak.
  render() {
    const srv = this.phase === 'over' || this.kind === 'train' ? -1 : this.server;
    const b = $('#board');
    b.classList.toggle('two', !this.group);
    if (this.kind === 'tut') {
      const t = this.tut, n = t ? Math.min(t.lesson, t.total) : 0;
      b.innerHTML = `<div class="p me"><div class="lbl">${n ? `LESSON ${n} / ${t.total}` : 'COACH CHARLIE'}</div><div class="num">${n && this.progress ? this.progress : '🎧'}</div></div>`;
      return;
    }
    if (this.kind === 'train') {
      b.innerHTML = `<div class="p me"><div class="lbl">STREAK</div><div class="num">${this.streak}</div><div class="lbl">best ${this.best}</div></div>`;
      return;
    }
    const order = this.group ? this.players.map((_, i) => i) : [this.me, 1 - this.me];
    b.innerHTML = order.map((i) => {
      const cls = ['p', i === this.me ? 'me' : '', this.ball && !this.ball.done && this.ball.to === i ? 'ball' : '', this.alive[i] ? '' : 'out'].join(' ');
      const val = this.group ? `<div class="lives">${'♥'.repeat(Math.max(0, this.lives[i])) || '✗'}</div>` : `<div class="num">${this.score[i]}</div>`;
      return `<div class="${cls}"><div class="lbl">${esc(this.name(i))}</div>${val}<div class="srv ${i === srv ? 'on' : ''}"></div></div>`;
    }).join('');
  }

  // The big speed number in the middle. kind: '' | 'chance' | 'smash'
  setSpeed(sp, kind = '') {
    const el = $('#speed');
    if (sp == null) { el.innerHTML = ''; el.className = 'speed'; this.shownSpeed = null; return; }
    const up = this.shownSpeed != null && sp > this.shownSpeed;
    el.innerHTML = `${Number(sp).toFixed(1)}<small>KM/H</small>`;
    // ON FIRE from 80 km/h and on every smash
    el.className = 'speed ' + (kind || (sp >= 90 ? 'hot' : sp >= 60 ? 'warm' : '')) + (kind === 'smash' || (kind !== 'chance' && sp >= 80) ? ' fire' : '');
    if (up || kind === 'smash') { void el.offsetWidth; el.classList.add('up'); }
    this.shownSpeed = sp;
  }

  startPoint(delay) {
    this.phase = 'between';
    this.ball = null;
    this.rally = 0;
    this.render();
    if (this.kind === 'tut') return;   // the coach serves when the lesson says so
    this.later(() => {
      if (this.phase !== 'between') return;
      this.phase = 'serve';
      this.rec.cur = { shots: [], server: this.server };
      this.render();
      const s = this.server;
      if (s === this.me) {
        this.status('● YOUR SERVE', this.group ? 'point the tip at someone, then swing' : 'swing to serve');
        sound.serveCue(); haptic();
      } else {
        this.status(this.group ? `${this.name(s)} SERVES` : this.kind === 'train' ? '👂 GET READY' : '👂 THEIR SERVE', this.alive[this.me] ? '' : "you're out · watch the others");
        if (this.kind !== 'net') this.later(() => this.botServe(), 600 + Math.random() * 500);
      }
    }, delay);
  }

  pickTarget(sw) {
    if (!this.group) return 1 - this.me;
    return G.pickTarget(this.me, this.n, sw.aim || 0, this.alive);
  }

  onSwing(sw) {
    const b0 = this.ball;
    const ballInfo = b0 && b0.to === this.me && !b0.done
      ? { x: b0.x, spin: b0.spin, speed: b0.speed, sitter: b0.sitter, smash: b0.smash, flight: b0.flight, dt: Math.round(sw.t - b0.arrive), hw: Math.round(G.halfWindow(b0, this.cfg.difficulty)) } : null;
    const phase = this.phase;
    const res = this._onSwing(sw);
    this.lastSwing = { ...sw, res, at: performance.now() };
    const { raw, feat, ...rest } = sw;
    track('swing', {
      res: res || 'ignored', phase, kind: this.kind, kb: !raw, ball: ballInfo,
      offset: Math.round(timing.offset), diff: this.cfg.difficulty, hand: settings.hand, rally: this.rally,
      sw: rest, feat, raw,
    });
  }

  _onSwing(sw) {
    const why = this.phase === 'between' ? '  · wait…'
      : this.phase === 'serve' && this.server !== this.me ? '  · not your serve' : '';
    $('#readout').textContent = shortSwing(sw) + why;
    if (!this.alive[this.me]) return 'out';
    if (this.phase === 'serve' && this.server === this.me) {
      const to = this.pickTarget(sw);
      if (to == null) return 'no-target';
      this.hideFail();
      this.launch(G.makeShot(sw, { ...G.nextBall(null, null, sw.kmh), tableF: this.tableF, serve: true }), to, sw.t, null);
      return 'serve';
    }
    const b = this.ball;
    if (this.phase === 'rally' && b && b.to === this.me && !b.done) {
      const hw = G.halfWindow(b, this.cfg.difficulty);
      if (sw.t < b.arrive + timing.offset - hw - 900) return 'warmup';   // long before the ball: ignore
      const j = G.judge(b, sw, { hand: settings.hand, spinRules: this.cfg.spinRules, difficulty: this.cfg.difficulty, offset: timing.offset });
      const need = b.sitter ? null : G.requiredStroke(b.x, settings.hand);
      if (!j.ok && j.msg !== 'TOO LATE') {
        // Early or wrong side: not over yet. Preparing, winding up, a backswing: all free.
        // Only if no good swing comes before the window closes does this one count against you.
        const inWin = j.msg !== 'TOO EARLY';
        if (!b.cand || inWin || !b.cand.inWin) b.cand = { j, sw, inWin, need };
        return 'held ' + j.msg;
      }
      b.done = true;
      learnTiming(sw.t - b.arrive);
      if (!j.ok) {   // too late: nothing can come after this
        sound.stopIncoming(); sound.whiff();
        this.iLost(j.msg, { type: 'late', dt: Math.round(j.dt), hw: Math.round(j.hw), did: sw.side, sure: sw.sideSure, t: sw.t });
        return j.msg;
      }
      if (need) motion.learn(sw, need, 1);           // the ball's side teaches the phone your forehand/backhand
      this.rally++;
      if (this.kind === 'train') {
        this.streak++;
        if (this.streak > this.best) { this.best = this.streak; localStorage.setItem('gp.best', String(this.best)); }
      }
      const nb = G.nextBall(b, j.grade, sw.kmh, isHard(sw.kmh));
      const shot = G.makeShot(sw, { ...nb, grade: j.grade, dt: j.dt, tableF: this.tableF });
      this.launch(shot, this.pickTarget(sw), sw.t, b);
      return shot.smash ? 'smash' : shot.sitter ? 'popped' : j.grade;
    }
    return this.phase === 'between' ? 'between' : 'ignored';
  }

  // What a shot looks like in one line: icon + word, and a small line under it.
  shotStatus(shot, inc, by) {
    const who = by === this.me ? '' : `${this.name(by)}: `;
    if (shot.serve) return ['● SERVE', '', ''];
    if (shot.smash) return ['💥 SMASH!', `${who}${kmhTxt(shot.speed)}`, 'smash'];
    if (shot.sitter) return ['↥ POPPED UP', by === this.me ? 'not clean · they get a smash chance' : `${who}popped it up`, 'bad'];
    if (inc && inc.smash) return ['🛡 RETRIEVED!', '', 'good'];
    const d = inc ? shot.speed - inc.speed : 0;
    const small = Math.abs(d) >= 0.5 ? `${d > 0 ? '▲' : '▼'} ${Math.abs(d).toFixed(1)} km/h` : '';
    if (shot.grade === 'perfect') return ['★ PERFECT', small, 'good'];
    return ['✓ GOOD', small, 'good'];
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
    haptic(shot.smash ? 40 : undefined); flash('good');
    this.ball = { ...shot, from: this.me, to, hit, arrive: hit + shot.flight, done: false };
    this.setSpeed(shot.speed, shot.smash ? 'smash' : '');
    const [big, small, cls] = this.shotStatus(shot, inc, this.me);
    this.status(big, this.group ? `→ ${this.name(to)}${small ? ` · ${small}` : ""}` : small, cls);
    this.record(this.me, to, shot);
    this.render();
    if (this.kind === 'net') {
      net.broadcast({ type: 'shot', to: this.players[to].pid, shot, hit: net.toShared(hit), rally: this.rally });
    } else if (this.kind === 'tut') {
      const bb = this.ball;   // lessons: no rally, the coach reacts instead
      this.later(() => {
        if (this.ball !== bb) return;
        this.ball = null; this.phase = 'between'; this.rec.cur = null;
        this.tut?.result({ ok: true, grade: shot.grade, smash: !!shot.smash });
      }, 700);
    } else this.botRespond(this.ball);
  }

  // Lessons: the coach serves one ball as the lesson describes it.
  tutServe({ x = 0, speed = 22, spin = 0, sitter = false, smash = false }) {
    if (match !== this) return;
    this.phase = 'rally'; this.rally = 0;
    this.rec.cur = { shots: [], server: 1 };
    const shot = G.makeShot({ aim: -x, spin, sidespin: 0, strength: 0.4, kmh: null }, { speed, sitter, smash, tableF: this.tableF, serve: !sitter && !smash });
    this.incomingShot(1, 0, shot, performance.now() + 300);
  }

  record(from, to, shot) {
    if (!this.rec.cur) this.rec.cur = { shots: [], server: from };
    this.rec.cur.shots.push({ from, to, speed: shot.speed, sitter: !!shot.sitter, smash: !!shot.smash, serve: !!shot.serve, grade: shot.grade, dt: shot.dt, x: shot.x, flight: shot.flight });
  }

  // A ball was hit by `from` towards `to` (me or someone else).
  incomingShot(from, to, shot, hitLocal) {
    this.phase = 'rally';
    let x = shot.x;
    if (this.group) x = clamp(G.sideFrom(to, from, this.n) + 0.3 * (shot.sidespin || 0), -1, 1);
    const prev = this.ball;
    const ball = { ...shot, x, from, to, hit: hitLocal, arrive: hitLocal + shot.flight, done: false };
    this.ball = ball;
    this.record(from, to, shot);
    this.render();
    this.later(() => {
      this.setSpeed(shot.speed, to === this.me ? (shot.sitter ? 'chance' : shot.smash ? 'smash' : '') : '');
    }, Math.max(0, hitLocal - performance.now()));
    if (to === this.me) {
      this.hideFail();
      try { sound.playIncoming(ball); } catch (e) { console.warn('sound', e); }
      const who = this.group || this.kind === 'net' ? this.name(from) : this.kind === 'train' || this.kind === 'tut' ? 'coach' : 'bot';
      this.later(() => {
        if (this.ball !== ball || ball.done) return;
        if (ball.sitter) { this.status('💥 SMASH CHANCE', `${who} popped it up · swing HARD on the chord`, 'smash'); haptic(); }
        else if (ball.smash) this.status('⚠ SMASH!', `${who} smashed · hold on`, 'bad');
        else this.status('●', prev && prev.smash && prev.from === this.me ? `${who} retrieved it!` : '', 'incoming');
      }, Math.max(0, hitLocal - performance.now()));
    } else {
      sound.stopIncoming();
      sound.spectateHit(G.sideFrom(this.me, from, this.n));
      const [big] = this.shotStatus(shot, prev, from);
      this.status(`${this.name(from)} → ${this.name(to)}`, big.replace(/^\S+ /, ''));
    }
  }

  update() {
    const b = this.ball;
    if (b && !b.done && b.to === this.me) {
      const now = performance.now();
      glowColor(b.sitter ? 'gold' : b.smash ? 'red' : '');
      if (b.sitter) glow(0, 0.3 + 0.7 * clamp((now - b.hit) / (b.arrive - b.hit), 0, 1) ** 2);
      else if (settings.visual !== 'off') glow(b.x, clamp((now - b.hit) / (b.arrive - b.hit), 0, 1) ** 2);
      else glow(0, 0);
      // grace period: the swing is only analysed after it finishes
      if (now > b.arrive + timing.offset + G.halfWindow(b, this.cfg.difficulty) + 220) {
        b.done = true;
        sound.stopIncoming();
        if (b.cand) {        // only an early / wrong-side swing came: that one counts now
          const { j, sw, need } = b.cand;
          sound.whiff();
          if (j.msg === 'WRONG SIDE' && need) motion.learn(sw, need, 0.5);
          const type = j.msg === 'TOO EARLY' ? 'early' : j.msg === 'WRONG SIDE' ? 'side' : 'other';
          this.iLost(j.msg, { type, dt: Math.round(j.dt), hw: Math.round(j.hw), need: j.need, did: sw.side, sure: sw.sideSure, t: sw.t });
          return;
        }
        // was there a swing that was too soft to count?
        const w = motion.lastWeak && Math.abs(motion.lastWeak.t - b.arrive - timing.offset) < 900 ? motion.lastWeak : null;
        this.iLost('MISSED', { type: 'missed', weak: w, need: G.requiredStroke(b.x, settings.hand), t: now });
      }
    } else glow(0, 0);
  }

  iLost(msg, info = {}) {
    const { t, ...pub } = info;
    if (this.kind === 'net') net.broadcast({ type: 'lost', msg, info: pub });
    // keep the motion around this moment for the flag button
    const b = this.ball;
    this.lastFail = { msg, info: pub, ball: b ? { x: b.x, speed: b.speed, sitter: b.sitter, smash: b.smash, spin: b.spin, flight: b.flight } : null, at: Date.now(), kind: this.kind };
    const ref = t || performance.now();
    const lf = this.lastFail;
    setTimeout(() => { lf.motion = motion.snapshot(ref - 3000, ref + 500, ref); }, 500);
    lf.swing = this.lastSwing && performance.now() - this.lastSwing.at < 2500 ? (({ raw, feat, ...s }) => ({ ...s, feat, raw }))(this.lastSwing) : null;
    this.applyLost(this.me, msg, pub);
    this.showFail(pub);
  }

  showFail(info) {
    const type = info.type || 'other';
    let html = '';
    const sideName = (s) => (s === 'fh' ? 'FOREHAND' : s === 'bh' ? 'BACKHAND' : 'MIDDLE');
    if (type === 'early' || type === 'late') html += timingBarHTML(info.dt, info.hw);
    else if (type === 'side') {
      html += `<div class="icons"><div class="chip"><small>BALL NEEDED</small><span class="ok">${sideName(info.need)}</span></div>
        <div class="chip"><small>PHONE SAW</small><span class="bad">${sideName(info.did)}</span></div></div>`;
    } else if (type === 'missed') {
      html += info.weak
        ? `<div class="icons"><div class="chip"><small>SWING TOO SOFT</small>🪶</div><div class="chip"><small>NEEDED</small>${sideName(info.need)}</div></div>`
        : `<div class="icons"><div class="chip"><small>NO SWING SEEN</small>∅</div><div class="chip"><small>NEEDED</small>${sideName(info.need)}</div></div>`;
    }
    $('#fail-art').innerHTML = html;
    $('#btn-flag').classList.remove('hidden');
    $('#btn-flag').textContent = "🚩 That wasn't right";
    $('#btn-flag').disabled = false;
    $('#flag-opts').classList.add('hidden');
    $('#failcard').classList.remove('hidden');
  }

  hideFail() { $('#failcard').classList.add('hidden'); }

  applyLost(loser, msg, info = {}) {
    if (loser < 0 || this.phase === 'over') return;
    const b = this.ball;
    track('point', { kind: this.kind, lost: loser === this.me ? 'me' : this.name(loser), msg, info, speed: b?.speed, rally: this.rally, n: this.n });
    if (this.rec.cur) { this.rec.points.push({ ...this.rec.cur, loser, msg, info }); this.rec.cur = null; }
    this.ball = null;
    this.clearTimers();
    sound.stopIncoming();
    this.setSpeed(null);

    if (this.kind === 'tut') {
      if (loser === this.me) { sound.lose(); flash('bad'); this.status(`✗ ${FAIL_WORD[info.type] || msg}`, '', 'bad'); }
      this.phase = 'between';
      this.tut?.result({ ok: false, type: info.type });
      return;
    }
    if (this.kind === 'train') {
      if (loser === this.me) { sound.lose(); flash('bad'); }
      this.status(loser === this.me ? `✗ ${FAIL_WORD[info.type] || msg}` : '✓ COACH MISSED', `streak was ${this.streak}`, 'bad');
      if (loser === this.me) this.streak = 0;
      this.startPoint(1400);
      return;
    }

    if (this.group) {
      this.lives[loser]--;
      if (this.lives[loser] <= 0) this.alive[loser] = false;
      this.groupServer = this.alive[loser] ? loser : this.nextAlive(loser);
    } else this.score[1 - loser]++;

    if (loser === this.me) {
      sound.lose(); haptic(60); flash('bad');
      this.status(this.group && !this.alive[this.me] ? "✗ YOU'RE OUT" : `✗ ${FAIL_WORD[info.type] || msg}`, '', 'bad');
    } else {
      if (!this.group || (b && b.from === this.me)) { sound.win(); haptic(); }
      const why = info.type ? FAIL_WORD[info.type].toLowerCase() : msg.toLowerCase();
      if (this.group) this.status(`${this.name(loser)} ${this.alive[loser] ? '−♥' : 'IS OUT'}`, why, b && b.from === this.me ? 'good' : '');
      else this.status('✓ YOUR POINT', `${this.kind === 'bot' ? 'bot' : 'they'}: ${why}`, 'good');
    }
    if (!this.checkOver()) this.startPoint(1500);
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
    this.winner = w;
    track('match_end', { kind: this.kind, n: this.n, won: w === this.me, score: this.score, lives: this.lives, summary: reviewSummary(this) });
    this.later(() => {
      $('#over-title').textContent = w === this.me ? '🏆 YOU WIN' : this.group ? `${this.name(w)} WINS` : 'YOU LOSE';
      $('#over-score').textContent = this.group ? '' : `${this.score[this.me]} – ${this.score[1 - this.me]}`;
      $('#over').classList.remove('hidden');
    }, 1200);
    return true;
  }

  // ---- bot / coach (player 1 in local games) ----
  botSwing(hard = false) {
    const train = this.kind === 'train';
    const lvl = train ? 0.6 : ({ easy: 0.7, normal: 1, hard: 1.3 }[settings.bot] || 1);
    const r = Math.random();
    let spin = 0;
    if (!train || Math.random() < 0.25) spin = r < 0.4 ? 0 : r < 0.7 ? 0.3 + Math.random() * 0.6 : -(0.3 + Math.random() * 0.6);
    const a = Math.random();
    return {
      strength: hard ? 0.85 : train ? 0.2 + Math.random() * 0.2 : 0.3 + Math.random() * 0.25,
      kmh: hard ? 48 + Math.random() * 10 : train ? 18 + Math.random() * 8 : (20 + Math.random() * 22) * lvl,
      spin: spin * Math.min(1, lvl),
      sidespin: !train && Math.random() < 0.15 * lvl ? (Math.random() < 0.5 ? -1 : 1) * (0.4 + Math.random() * 0.5) : 0,
      aim: a < 0.4 ? -0.8 : a < 0.8 ? 0.8 : 0,
    };
  }

  botRespond(o) {
    const lvl = { easy: 1.5, normal: 1, hard: 0.6 }[settings.bot] || 1;
    if (this.kind !== 'train') {
      const sp = o.sitter ? 20 : (o.speed || 20);
      const missP = o.sitter ? 0.02 : clamp((0.02 + 0.005 * Math.max(0, sp - 30) + (o.smash ? 0.3 : 0)) * lvl, 0, 0.85);
      if (Math.random() < missP) {
        const why = o.smash ? 'your smash was too much' : sp >= 60 ? `cracked at ${kmhTxt(sp)}` : 'missed';
        this.later(() => { if (this.ball === o) this.applyLost(1, why, { type: 'other', bot: why }); }, o.flight + 250);
        return;
      }
    }
    let gr = 'good';
    let hard = false;
    if (this.kind === 'train') gr = Math.random() < 0.15 ? 'scraped' : 'good';   // the coach sets up smashes now and then
    else {
      const r = Math.random();
      gr = r < clamp(0.35 / lvl, 0.15, 0.6) ? 'perfect' : r < 0.86 ? 'good' : 'scraped';
      hard = o.sitter && Math.random() < 0.85 / lvl;
    }
    const sw = this.botSwing(hard);
    const nb = G.nextBall(o, gr, sw.kmh, hard);
    const shot = G.makeShot(sw, { ...nb, grade: gr, tableF: this.tableF });
    this.later(() => { if (this.ball === o) this.incomingShot(1, 0, shot, o.arrive); }, Math.max(0, o.arrive - performance.now() - 50));
  }

  botServe() {
    if (this.phase !== 'serve' || this.server !== 1) return;
    const bs = this.botSwing();
    this.incomingShot(1, 0, G.makeShot(bs, { ...G.nextBall(null, null, bs.kmh), tableF: this.tableF, serve: true }), performance.now() + 200);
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
      case 'lost': this.applyLost(this.idx(m.from), m.msg, m.info || {}); break;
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
    this.tut?.stop();
    clearInterval(this.tick);
    cancelAnimationFrame(this.raf);
    this.clearTimers();
    sound.stopIncoming();
    glow(0, 0);
    this.hideFail();
  }
}

// ---------- flag a wrong call ----------
$('#btn-flag').onclick = () => { $('#flag-opts').classList.remove('hidden'); $('#btn-flag').classList.add('hidden'); };
document.querySelectorAll('#flag-opts button').forEach((btn) => {
  btn.onclick = () => {
    const f = match?.lastFail;
    if (f) track('flag', { claim: btn.dataset.claim, ...f, hand: settings.hand, calib: motion.calib, offset: Math.round(timing.offset) });
    $('#flag-opts').classList.add('hidden');
    $('#btn-flag').classList.remove('hidden');
    $('#btn-flag').textContent = '✓ Sent. Thanks, we\'ll look at it';
    $('#btn-flag').disabled = true;
  };
});
motion.onWeak = (w) => { if (match) track('weak_swing', w); };

// ---------- game review ----------
function reviewSummary(m) {
  const mine = [], fails = { early: 0, late: 0, side: 0, missed: 0, other: 0 };
  let top = 0, longest = 0, won = 0, lost = 0;
  for (const p of m.rec.points) {
    longest = Math.max(longest, p.shots.length);
    for (const s of p.shots) { top = Math.max(top, s.speed || 0); if (s.from === m.me && !s.serve) mine.push(s); }
    if (p.loser === m.me) { lost++; fails[p.info?.type || 'other']++; } else won++;
  }
  const count = (f) => mine.filter(f).length;
  return {
    perfect: count((s) => s.grade === 'perfect' && !s.sitter), good: count((s) => s.grade === 'good' && !s.sitter),
    popped: count((s) => s.sitter), smash: count((s) => s.smash), fails, top, longest, won, lost,
    avgDt: mine.length ? Math.round(mine.reduce((a, s) => a + (s.dt || 0), 0) / mine.length) : 0,
  };
}

let review = null;
function openReview() {
  const m = match;
  if (!m || !m.rec.points.length) return;
  review = { m, i: 0, view: new TableView($('#rv-table')), run: 0 };
  review.view.setPlayers(m.players.map((p) => p.name), m.me);
  review.view.noRings = true;
  show('s-review');
  const s = reviewSummary(m);
  const chip = (v, l) => `<div class="chip"><b>${v}</b><span>${l}</span></div>`;
  $('#rv-sum').innerHTML = [
    chip(`${s.won}–${s.lost}`, 'POINTS'), chip(`★ ${s.perfect}`, 'PERFECT'), chip(`✓ ${s.good}`, 'GOOD'), chip(`↥ ${s.popped}`, 'POPPED UP'),
    chip(`💥 ${s.smash}`, 'SMASHES'), chip(Number(s.top).toFixed(1), 'TOP KM/H'),
    s.fails.early ? chip(s.fails.early, 'TOO EARLY') : '', s.fails.late ? chip(s.fails.late, 'TOO LATE') : '',
    s.fails.side ? chip(s.fails.side, 'WRONG SIDE') : '', s.fails.missed ? chip(s.fails.missed, 'NO SWING') : '',
    Math.abs(s.avgDt) > 25 ? chip(`${Math.abs(s.avgDt)}ms`, s.avgDt > 0 ? 'YOU HIT LATE' : 'YOU HIT EARLY') : '',
  ].join('');
  $('#rv-points').innerHTML = m.rec.points.map((p, i) => `<button data-i="${i}" class="${p.loser === m.me ? 'lost' : 'won'}">${i + 1}</button>`).join('');
  $('#rv-points').querySelectorAll('button').forEach((b) => { b.onclick = () => playPoint(Number(b.dataset.i)); });
  const loop = () => {
    if (!review || current !== 's-review') return;
    review.view.draw();
    requestAnimationFrame(loop);
  };
  requestAnimationFrame(loop);
  // start with the first point you lost (the interesting one), else the first
  const firstLost = m.rec.points.findIndex((p) => p.loser === m.me);
  playPoint(firstLost >= 0 ? firstLost : 0);
}

function playPoint(i) {
  const { m, view } = review;
  const p = m.rec.points[i];
  if (!p) return;
  review.i = i;
  const run = ++review.run;
  $('#rv-points').querySelectorAll('button').forEach((b) => b.classList.toggle('on', Number(b.dataset.i) === i));
  $('#rv-points').querySelector('.on')?.scrollIntoView({ inline: 'center', block: 'nearest' });
  view.ball = null; view.bursts = []; view.center = null; view.speed = null;
  const name = (k) => (k === m.me ? 'YOU' : m.players[k].name);
  const chipFor = (s) => { const [ic] = shotIcon(s); return `${s.from === m.me ? 'YOU' : esc(name(s.from)).slice(0, 6)} ${ic}${s.sitter ? '' : Math.round(s.speed)}`; };
  const renderCard = (k, end) => {
    const shots = p.shots.map((s, j) => `<span class="${j === k ? 'now' : ''}">${chipFor(s)}</span>`).join('');
    let endHtml = '';
    if (end) {
      const info = p.info || {};
      const who = p.loser === m.me ? 'YOU' : name(p.loser);
      const word = info.type ? FAIL_WORD[info.type] : (p.msg || 'MISSED');
      endHtml = `<div class="icons"><span class="${p.loser === m.me ? 'bad' : 'ok'}">${esc(who)}: ✗ ${esc(String(word))}</span></div>`;
      if (info.type === 'early' || info.type === 'late') endHtml += timingBarHTML(info.dt, info.hw);
      else if (info.type === 'side') endHtml += `<div class="dim">ball needed ${info.need === 'fh' ? 'FOREHAND' : 'BACKHAND'} · phone saw ${info.did === 'fh' ? 'FOREHAND' : 'BACKHAND'}</div>`;
      else if (info.type === 'missed') endHtml += `<div class="dim">${info.weak ? '🪶 swing too soft to count' : '∅ no swing seen'}</div>`;
      else if (info.bot) endHtml += `<div class="dim">${esc(info.bot)}</div>`;
    }
    $('#rv-card').innerHTML = `<div class="rv-shots">${shots}</div>${endHtml}`;
  };
  renderCard(-1, false);
  // replay: each shot flies in 0.55× its real time (min 0.6 s), then the miss
  let t = performance.now() + 400;
  p.shots.forEach((s, k) => {
    const dur = Math.max(600, (s.flight || 2000) * 0.55);
    const start = t;
    setTimeout(() => {
      if (review?.run !== run) return;
      view.ball = { ...s, hit: start, arrive: start + dur };
      const [ic, col] = shotIcon(s);
      view.burst(s.from, ic, col);
      renderCard(k, false);
    }, start - performance.now());
    t += dur;
  });
  setTimeout(() => {
    if (review?.run !== run) return;
    view.ball = null;
    view.burst(p.loser, '✗', '#ff6b6b');
    renderCard(-1, true);
  }, t - performance.now() + 150);
}
$('#rv-prev').onclick = () => review && playPoint(Math.max(0, review.i - 1));
$('#rv-next').onclick = () => review && playPoint(Math.min(review.m.rec.points.length - 1, review.i + 1));
$('#rv-play').onclick = () => review && playPoint(review.i);
$('#rv-back').onclick = () => { review = null; show('s-game'); };
$('#btn-review').onclick = openReview;

// debug handle (handy for testing from the console)
window.__gp = { get match() { return match; }, get net() { return net; }, motion, sound, settings, timing };

setInterval(() => {
  const el = $('#link-info');
  if (match?.kind === 'net' && net) el.textContent = net.isHost ? `host · ${match.n} players` : (net.rtt != null ? `link ${Math.round(net.rtt)}ms` : 'syncing…');
  else el.textContent = match ? (match.kind === 'train' ? 'training' : 'vs bot') : '';
}, 1000);

// test hook (only with ?debug in the address)
if (location.search.includes('debug')) window.__gp = { get match() { return match; }, motion, G, onSwing };
