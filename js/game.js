// Rules and ball "physics". Pure functions, shared by every phone.
//
// SPEED: every ball has a speed level (0 = sitter, no upper limit). Speed stacks:
//   perfect hit → faster (more with a hard swing), good → same, scraped → sitter,
//   not countering spin with the opposite spin → much slower, smashing a sitter → big jump.
// Flight time shrinks towards a human floor but never reaches it, so long rallies get
// harder and harder and the player who stays precise longest wins.
//
// Ball x: where the ball reaches the receiver, from the receiver's view (-1 left … +1 right).
// Swing aim: where the hitter pointed the phone's tip, from the hitter's view (-1 left … +1 right).

export const TABLE_F = { short: 0.85, normal: 1, long: 1.2 };
const clamp = (v, a = -1, b = 1) => Math.max(a, Math.min(b, v));

const FLOOR = { easy: 650, normal: 520, hard: 430 };    // ms: flight time approaches this, never reaches it
const SITTER_FLIGHT = 3300;
const WINDOW = { easy: 340, normal: 250, hard: 170 };   // half-width of the hit window at normal speed, ms
export const HARD_SWING = 0.6;                          // strength needed for a hard swing / smash

export function flightFor(speed, { tableF = 1, difficulty = 'easy' } = {}) {
  const floor = FLOOR[difficulty] || FLOOR.easy;
  return Math.round((floor + (SITTER_FLIGHT - floor) * Math.exp(-0.2 * Math.max(0, speed))) * tableF);
}

// The window shrinks more slowly than the flight time: fast rallies get hard, never luck.
export function halfWindow(ball, difficulty = 'easy') {
  const base = WINDOW[difficulty] || WINDOW.easy;
  return Math.max(85, base * clamp(Math.sqrt(ball.flight / 2200), 0.45, 1.15));
}

export function grade(dt, hw) {
  const r = Math.abs(dt) / hw;
  return r <= 0.35 ? 'perfect' : r <= 0.7 ? 'good' : 'scraped';
}

// Did the receiver get the ball back at all? (no "out" balls: quality is about speed)
export function judge(ball, sw, { hand = 'R', difficulty = 'easy', offset = 0 } = {}) {
  const hw = halfWindow(ball, difficulty);
  const dt = sw.t - ball.arrive - offset;
  if (dt < -hw) return { ok: false, msg: 'TOO EARLY', dt };
  if (dt > hw) return { ok: false, msg: 'TOO LATE', dt };
  const need = requiredStroke(ball.x, hand);
  if (need && sw.sideSure !== false && need !== sw.side && !ball.sitter) {
    return { ok: false, msg: `WRONG SIDE: needed a ${need === 'fh' ? 'FOREHAND' : 'BACKHAND'}`, dt };
  }
  return { ok: true, dt, grade: grade(dt, hw) };
}

// Build the next ball from a swing. inc = the ball being returned (null for a serve).
export function nextShot(sw, inc, gr, { tableF = 1, difficulty = 'easy', serve = false } = {}) {
  const hard = sw.strength >= HARD_SWING;
  let speed, smash = false, countered = null;
  if (serve) {
    speed = hard ? 2 : 1;
  } else if (inc.sitter && hard && gr !== 'scraped') {
    speed = Math.max(inc.speed + 4, 9) + (gr === 'perfect' ? 2 : 0);
    smash = true;
  } else {
    speed = gr === 'perfect' ? inc.speed + (hard ? 2 : 1) : gr === 'good' ? inc.speed : 0;
    if (Math.abs(inc.spin || 0) > 0.3) {
      countered = Math.sign(sw.spin) === -Math.sign(inc.spin) && Math.abs(sw.spin) > 0.12;
      if (!countered) speed = Math.max(0, speed - 3);
    }
  }
  const sitter = !smash && speed <= 0.5;
  if (sitter) speed = 0;
  const spin = sitter || smash ? 0 : (sw.spin || 0);    // sitters float flat, smashes are flat drives
  const x = clamp(-(sw.aim || 0) + 0.3 * (sw.sidespin || 0));
  return {
    speed, flight: flightFor(speed, { tableF, difficulty }), x,
    spin, sidespin: sitter ? 0 : (sw.sidespin || 0), strength: sw.strength,
    smash, sitter, serve, countered, grade: gr, hard,
  };
}

export function requiredStroke(x, hand) {
  if (Math.abs(x) < 0.25) return null;
  return (hand === 'R') === (x > 0) ? 'fh' : 'bh';
}

// 1v1 serve: switches every 2 points, every point from 10-10.
export function server1v1(a, b) {
  const total = a + b;
  const idx = (a >= 10 && b >= 10) ? total : Math.floor(total / 2);
  return idx % 2;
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
  const power = sw.strength >= HARD_SWING ? 'HARD' : 'SOFT';
  return `${side} · ${spinText(sw.spin, sw.sidespin)} · ${aimText(sw.aim || 0)} · ${power} ${Math.round(sw.strength * 100)}%`;
}

export function describeBall(b, hand) {
  if (b.sitter) return 'It was a sitter: swing HARD on the chord to smash';
  if (b.smash) return 'It was a smash';
  const need = requiredStroke(b.x, hand);
  const where = need === null ? 'the middle' : need === 'fh' ? 'your forehand' : 'your backhand';
  return `It was ${spinText(b.spin, b.sidespin)} to ${where}, speed ${speedText(b.speed)}`;
}

// What happened to the speed with my shot, in words.
export function shotText(shot, inc) {
  if (shot.smash) return { big: '💥 SMASH!', small: `speed ${speedText(shot.speed)}`, cls: 'smash' };
  if (shot.serve) return { big: 'SERVED', small: `speed ${speedText(shot.speed)}`, cls: 'good' };
  if (shot.countered === false) return { big: 'SPIN NOT COUNTERED ▼', small: shot.sitter ? 'it pops up: sitter for them!' : `slowed to ${speedText(shot.speed)}`, cls: 'warn' };
  if (shot.grade === 'perfect') {
    const extra = shot.countered ? ' · spin countered' : '';
    return { big: shot.hard ? 'PERFECT ▲▲' : 'PERFECT ▲', small: `speed ${speedText(inc.speed)} → ${speedText(shot.speed)}${extra}`, cls: 'good' };
  }
  if (shot.grade === 'good') return { big: 'GOOD =', small: `speed holds at ${speedText(shot.speed)}`, cls: 'good' };
  return { big: 'SCRAPED ▼', small: 'it pops up: sitter for them!', cls: 'warn' };
}

export const speedText = (s) => (s <= 0 ? 'SITTER' : String(Math.round(s)));

export function timingText(dt) {
  if (dt < -60) return `EARLY ${Math.round(-dt)}ms`;
  if (dt > 60) return `LATE ${Math.round(dt)}ms`;
  return 'PERFECT TIMING';
}

export function median(arr) {
  const s = [...arr].sort((a, b) => a - b);
  return s.length ? s[Math.floor(s.length / 2)] : 0;
}
