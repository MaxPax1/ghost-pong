// Rules and ball "physics". Pure functions, shared by every phone.
// Ball x: where the ball reaches the receiver, from the receiver's view (-1 left … +1 right).
// Swing aim: where the hitter pointed the phone's tip, from the hitter's view (-1 left … +1 right).

export const TABLE_F = { short: 0.85, normal: 1, long: 1.2 };
const clamp = (v, a = -1, b = 1) => Math.max(a, Math.min(b, v));

const WINDOW = { easy: 340, normal: 240, hard: 160 };   // half-width of the hit window for a slow ball, ms

// ---- SPEED: real km/h ----
// The phone measures how fast your paddle (phone) moves: turning speed x arm length.
// Ball speed = 1.25 x your paddle speed + 30% of the incoming ball's speed (a fast ball
// comes back faster, like a real bounce), x1.08 for perfect timing, x0.95 for good.
// "Just made it" (very early/late but still in): the ball POPS UP and the other player gets a
// SMASH CHANCE: swing harder than you usually do and it's a SMASH: deliberately unrealistic,
// x2.2 and never under 130 km/h (the count-in is a blur).
// Sound: TOK · tok · tok · PING. Below 50 km/h the quiet flight before the count-in gets
// shorter as the ball gets faster; above 50 km/h the count-in itself speeds up.
export const BEAT = 0.3;                              // seconds per count-in beat for balls up to 50 km/h
const SLOW = 15, FAST = 50;                           // km/h
const LEAD = 1000;                                    // ms of quiet flight before the count-in at 15 km/h
export const ARM = 0.55;                              // m, from the turning point to the phone
export const kmhFromRot = (degPerSec) => (degPerSec * Math.PI / 180) * ARM * 3.6;
export const HARD = 0.6;                              // (bot) swing strength that counts as hard
const r1 = (v) => Math.round(v * 10) / 10;

// seconds per count-in beat for a ball of this speed
export function beatFor(kmh) {
  const k = Math.max(SLOW, kmh || SLOW);
  return k <= FAST ? BEAT : Math.max(0.1, BEAT * FAST / k);
}

export function flightFor(kmh, tableF = 1) {
  const k = Math.max(SLOW, kmh || SLOW);
  // never less than 120 ms before the first tok: time for the ball to reach the other phone
  const lead = Math.max(120, k >= FAST ? 0 : LEAD * tableF * (FAST - k) / (FAST - SLOW));
  return Math.round(lead + 3 * beatFor(k) * 1000);
}

// The window narrows as the ball gets faster (it follows the count-in tempo), never below 45%.
// A smash is a bit harder to return still. A smash chance is wide open.
export function halfWindow(ball, difficulty = 'easy') {
  const W = WINDOW[difficulty] || WINDOW.easy;
  if (ball.sitter) return W;
  const k = Math.max(SLOW, ball.speed || SLOW);
  const lead = clamp((k - SLOW) / (FAST - SLOW), 0, 1);
  const f = Math.max(0.45, (1 - 0.25 * lead) * Math.pow(beatFor(k) / BEAT, 0.6));
  return W * f * (ball.smash ? 0.85 : 1);
}

export function grade(dt, hw) {
  const r = Math.abs(dt) / hw;
  return r <= 0.35 ? 'perfect' : r <= 0.75 ? 'good' : 'scraped';
}

// What the next ball looks like. inc = the ball being returned (null = a serve),
// gr = timing grade, paddle = paddle speed in km/h, hard = harder than this player usually swings.
export function nextBall(inc, gr, paddle = 30, hard = false) {
  paddle = Number.isFinite(paddle) ? Math.max(5, Math.min(110, paddle)) : 30;
  if (!inc) return { speed: r1(Math.max(SLOW, Math.min(45, 0.7 * paddle))) };
  const incK = Number.isFinite(inc.speed) ? inc.speed : 20;
  if (gr === 'scraped') return { speed: r1(Math.max(SLOW, incK * 0.85)), sitter: true };   // popped up
  let k = (1.25 * paddle + 0.3 * incK) * (gr === 'perfect' ? 1.08 : 0.95) + 1;
  const smash = !!(inc.sitter && hard);
  if (smash) k = Math.max(130, k * 2.2);
  return { speed: r1(Math.max(10, Math.min(smash ? 220 : 160, k))), smash };
}

// Turn a swing into a shot. The hitter decides the side by aiming (pointing the tip).
export function makeShot(sw, { speed = 20, sitter = false, smash = false, tableF = 1, serve = false, grade: gr = null, dt = null } = {}) {
  // the hitter's right is the receiver's left (they face each other)
  const x = sitter || smash ? clamp(-(sw.aim || 0)) : clamp(-(sw.aim || 0) + 0.3 * (sw.sidespin || 0));
  const flight = flightFor(speed, tableF);
  return {
    speed, flight, beat: beatFor(speed), x, paddle: sw.kmh == null ? null : r1(sw.kmh),
    spin: sitter || smash ? 0 : (sw.spin || 0), sidespin: sitter || smash ? 0 : (sw.sidespin || 0),
    strength: sw.strength, smash, sitter, serve, grade: gr, dt: dt == null ? null : Math.round(dt),
  };
}

export const GRADE_ICON = { perfect: '★', good: '✓', scraped: '↥' };

export function requiredStroke(x, hand) {
  if (Math.abs(x) < 0.25) return null;
  return (hand === 'R') === (x > 0) ? 'fh' : 'bh';
}

// Did the receiver return the ball? ball.arrive and sw.t are local ms.
// offset = this player's learned timing habit (+ = they tend to swing late).
export function judge(ball, sw, { hand = 'R', spinRules = 'off', difficulty = 'easy', offset = 0 } = {}) {
  const hw = halfWindow(ball, difficulty);
  const dt = sw.t - ball.arrive - offset;
  if (dt < -hw) return { ok: false, msg: 'TOO EARLY', dt, hw };
  if (dt > hw) return { ok: false, msg: 'TOO LATE', dt, hw };
  const need = requiredStroke(ball.x, hand);
  // benefit of the doubt: only punish the side when the phone is sure what you swung.
  // Never on a smash chance: that moment should be about the smash, not the side.
  if (need && !ball.sitter && sw.sideSure !== false && need !== sw.side) {
    return { ok: false, msg: 'WRONG SIDE', need, dt, hw };
  }
  if (spinRules !== 'off' && Math.abs(ball.spin) > 0.25) {
    const req = -30 * ball.spin;                       // topspin needs a closed face, backspin an open one
    const tol = (spinRules === 'real' ? 25 : 45) + 15 * (1 - Math.abs(ball.spin));
    const e = sw.face - req;
    if (e > tol) return { ok: false, msg: ball.spin > 0 ? 'FLEW LONG' : 'FACE TOO OPEN', dt, hw };
    if (e < -tol) return { ok: false, msg: 'INTO THE NET', dt, hw };
  }
  return { ok: true, dt, hw, grade: grade(dt, hw) };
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
