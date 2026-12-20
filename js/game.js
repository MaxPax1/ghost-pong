// Rules and ball "physics". Pure functions, shared by every phone.
// Ball x: where the ball reaches the receiver, from the receiver's view (-1 left … +1 right).
// Swing aim: where the hitter pointed the phone's tip, from the hitter's view (-1 left … +1 right).

export const TABLE_F = { short: 0.85, normal: 1, long: 1.2 };
const clamp = (v, a = -1, b = 1) => Math.max(a, Math.min(b, v));

const WINDOW = { easy: 340, normal: 240, hard: 160 };   // half-width of the hit window at speed 1, ms

// ---- SPEED: the one skill layer ----
// Every ball has a speed (1, 2, 3 … no cap). Perfect hit: +1. Good: stays. Scraped (just in
// the window): -1. A hard swing adds +1 on top. Speed stacks for BOTH players.
// The count-in (tok · tok · tok · PING) always has the same tempo. Speed only shortens the
// quiet part of the flight BEFORE the count-in.
export const BEAT = 0.3;                              // seconds per count-in beat, never changes
export const COUNT_IN = 3 * BEAT * 1000;              // ms from the first tok to the PING
const LEAD = 1700;                                    // ms of flight before the count-in at speed 1
const MIN_LEAD = 200;

export function flightFor(speed, tableF = 1) {
  return Math.round(Math.max(MIN_LEAD, LEAD * tableF * Math.pow(0.82, Math.max(0, speed - 1))) + COUNT_IN);
}

// The window narrows a little as speed climbs, so rallies end one day (never below 60%).
export function halfWindow(ball, difficulty = 'easy') {
  const sp = ball.speed || 1;
  return (WINDOW[difficulty] || WINDOW.easy) * Math.max(0.6, 1 - 0.03 * (sp - 1));
}

export function grade(dt, hw) {
  const r = Math.abs(dt) / hw;
  return r <= 0.35 ? 'perfect' : r <= 0.75 ? 'good' : 'scraped';
}

export const HARD = 0.75;
export function nextSpeed(incSpeed, gr, strength = 0) {
  let sp = incSpeed == null ? 1 : incSpeed + (gr === 'perfect' ? 1 : gr === 'scraped' ? -1 : 0);
  if (strength > HARD) sp += 1;
  return Math.max(1, sp);
}

// Turn a swing into a shot. The hitter decides the side by aiming (pointing the tip).
export function makeShot(sw, { speed = 1, tableF = 1, serve = false } = {}) {
  // the hitter's right is the receiver's left (they face each other)
  const x = clamp(-(sw.aim || 0) + 0.3 * (sw.sidespin || 0));
  return {
    speed, flight: flightFor(speed, tableF), x,
    spin: sw.spin || 0, sidespin: sw.sidespin || 0, strength: sw.strength,
    smash: !serve && sw.strength > HARD, serve,
  };
}

export function gradeText(gr, speed) {
  if (gr === 'perfect') return { big: 'PERFECT ▲', small: `speed ${speed}` };
  if (gr === 'scraped') return { big: 'JUST MADE IT ▼', small: `speed ${speed}` };
  return { big: 'GOOD', small: `speed ${speed}` };
}

export function requiredStroke(x, hand) {
  if (Math.abs(x) < 0.25) return null;
  return (hand === 'R') === (x > 0) ? 'fh' : 'bh';
}

// Did the receiver return the ball? ball.arrive and sw.t are local ms.
// offset = this player's learned timing habit (+ = they tend to swing late).
export function judge(ball, sw, { hand = 'R', spinRules = 'off', difficulty = 'easy', offset = 0 } = {}) {
  const hw = halfWindow(ball, difficulty);
  const dt = sw.t - ball.arrive - offset;
  if (dt < -hw) return { ok: false, msg: 'TOO EARLY', dt };
  if (dt > hw) return { ok: false, msg: 'TOO LATE', dt };
  const need = requiredStroke(ball.x, hand);
  // benefit of the doubt: only punish the side when the phone is sure what you swung
  if (need && sw.sideSure !== false && need !== sw.side) {
    return { ok: false, msg: `WRONG SIDE: needed a ${need === 'fh' ? 'FOREHAND' : 'BACKHAND'}`, dt };
  }
  if (spinRules !== 'off' && Math.abs(ball.spin) > 0.25) {
    const req = -30 * ball.spin;                       // topspin needs a closed face, backspin an open one
    const tol = (spinRules === 'real' ? 25 : 45) + 15 * (1 - Math.abs(ball.spin));
    const e = sw.face - req;
    if (e > tol) return { ok: false, msg: ball.spin > 0 ? 'FLEW LONG: close the face vs topspin' : 'POPPED UP: face too open', dt };
    if (e < -tol) return { ok: false, msg: ball.spin < 0 ? 'INTO THE NET: open the face vs backspin' : 'INTO THE NET: face too closed', dt };
  }
  return { ok: true, dt, grade: grade(dt, hw) };
}

// 1v1 serve: switches every 2 points, every point from 10-10.
export function server1v1(a, b) {
  const total = a + b;
  const idx = (a >= 10 && b >= 10) ? total : Math.floor(total / 2);
  return idx % 2;   // 0 = player 0 (host / you vs bot), 1 = the other
}

export function winner1v1(a, b) {
  if ((a >= 11 || b >= 11) && Math.abs(a - b) >= 2) return a > b ? 0 : 1;
  return null;
}

// ---- group mode geometry ----
// Players sit around the table in list order; the next player in the list sits on your RIGHT.
// From player i's seat, the others from left to right are: i-1, i-2, …, i+1.
export function othersLeftToRight(i, n) {
  const out = [];
  for (let k = 1; k < n; k++) out.push((i - k + n * 10) % n);
  return out;
}

// Which (alive) player does an aim of -1…+1 point at?
export function pickTarget(i, n, aim, alive) {
  const list = othersLeftToRight(i, n).filter((j) => alive[j]);
  if (!list.length) return null;
  const bin = Math.floor(((clamp(aim) + 1) / 2) * list.length);
  return list[Math.min(list.length - 1, bin)];
}

// From the receiver's seat, which side does the ball come from? (-0.8 left … +0.8 right)
export function sideFrom(receiver, sender, n) {
  const list = othersLeftToRight(receiver, n);
  if (list.length <= 1) return 0;
  const p = list.indexOf(sender);
  return ((p / (list.length - 1)) * 2 - 1) * 0.8;
}

// Direction (stereo pan) from me to a target, for the outgoing sound.
export const panTo = (me, target, n) => sideFrom(me, target, n);

// ---- describing things in words ----
export const dots = (v) => { const n = Math.max(1, Math.min(3, Math.ceil(Math.abs(v) * 3))); return '●'.repeat(n) + '○'.repeat(3 - n); };

export function spinText(spin, sidespin) {
  let s = spin > 0.05 ? `TOPSPIN ${dots(spin)}` : spin < -0.05 ? `BACKSPIN ${dots(spin)}` : 'FLAT';
  if (sidespin) s += ` · SIDE ${sidespin > 0 ? '→' : '←'}`;
  return s;
}

export function aimText(aim) {
  if (aim < -0.25) return 'AIM ←';
  if (aim > 0.25) return 'AIM →';
  return 'AIM ↑';
}

export function describeSwing(sw) {
  const side = sw.sideSure === false ? 'SWING' : sw.side === 'fh' ? 'FOREHAND' : 'BACKHAND';
  return `${side} · ${spinText(sw.spin, sw.sidespin)} · ${aimText(sw.aim || 0)} · POWER ${Math.round(sw.strength * 100)}%`;
}

export function describeBall(b, hand) {
  const need = requiredStroke(b.x, hand);
  const where = need === null ? 'the middle' : need === 'fh' ? 'your forehand' : 'your backhand';
  return `It was ${spinText(b.spin, b.sidespin)} to ${where}`;
}

export function timingText(dt) {
  if (dt < -60) return `EARLY ${Math.round(-dt)}ms`;
  if (dt > 60) return `LATE ${Math.round(dt)}ms`;
  return 'PERFECT TIMING';
}

export function median(arr) {
  const s = [...arr].sort((a, b) => a - b);
  return s.length ? s[Math.floor(s.length / 2)] : 0;
}
