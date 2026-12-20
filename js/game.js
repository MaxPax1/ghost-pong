// Rules and ball "physics". Pure functions, shared by both phones.
// Ball x: lateral position where the ball reaches the receiver, from the receiver's view
// (-1 = far left, +1 = far right).

export const TABLE_F = { short: 0.8, normal: 1, long: 1.25 };
const clamp = (v, a = -1, b = 1) => Math.max(a, Math.min(b, v));

// Half width of the hit window in ms (slower balls are more forgiving, heavy spin less).
export function halfWindow(ball) {
  return clamp(90 + 0.12 * ball.flight, 120, 230) * (1 - 0.15 * Math.abs(ball.spin));
}

// Turn a swing into a shot. q = timing (-1 early … +1 late) relative to the incoming ball.
export function makeShot(sw, { q = 0, rally = 0, tableF = 1, serve = false } = {}) {
  let flight = (1500 - 750 * sw.strength) * tableF * Math.max(0.6, Math.pow(0.97, rally));
  if (serve) flight *= 1.1;
  if (sw.spin > 0) flight *= 1 - 0.15 * sw.spin;     // topspin dips: arrives early
  else flight *= 1 + 0.2 * -sw.spin;                 // backspin floats: arrives late
  const smash = !serve && sw.strength > 0.75 && Math.abs(q) < 0.35;
  if (smash) flight *= 0.82;
  flight = Math.max(450, flight);

  let x;
  if (serve) {
    x = (Math.random() < 0.5 ? -1 : 1) * (0.3 + Math.random() * 0.6);
  } else {
    const dir = sw.side === 'fh' ? 1 : -1;            // early = pulled cross-court, late = pushed
    x = dir * -q * 0.85 + (Math.random() - 0.5) * 0.6;
  }
  x = clamp(x + 0.35 * (sw.sidespin || 0));
  const x0 = clamp((Math.random() - 0.5) * 0.8);     // where the hitter stood (sound only)
  return {
    flight: Math.round(flight), x, x0,
    spin: sw.spin, sidespin: sw.sidespin || 0, strength: sw.strength, smash, serve,
  };
}

export function requiredStroke(x, hand) {
  if (Math.abs(x) < 0.2) return null;
  return (hand === 'R') === (x > 0) ? 'fh' : 'bh';
}

// Did the receiver return the ball? ball.arrive and sw.t are local ms.
export function judge(ball, sw, { hand = 'R', strict = 'easy' } = {}) {
  const hw = halfWindow(ball);
  const dt = sw.t - ball.arrive;
  if (dt < -hw) return { ok: false, msg: 'TOO EARLY', dt };
  if (dt > hw) return { ok: false, msg: 'TOO LATE', dt };
  const need = requiredStroke(ball.x, hand);
  if (need && need !== sw.side) return { ok: false, msg: `WRONG SIDE: needed a ${need === 'fh' ? 'FOREHAND' : 'BACKHAND'}`, dt };
  if (strict !== 'off' && Math.abs(ball.spin) > 0.15) {
    const req = -30 * ball.spin;                       // topspin needs a closed face, backspin an open one
    const tol = (strict === 'real' ? 22 : 38) + 15 * (1 - Math.abs(ball.spin));
    const e = sw.face - req;
    if (e > tol) return { ok: false, msg: ball.spin > 0 ? 'FLEW LONG: close the face vs topspin' : 'POPPED UP: face too open', dt };
    if (e < -tol) return { ok: false, msg: ball.spin < 0 ? 'INTO THE NET: open the face vs backspin' : 'INTO THE NET: face too closed', dt };
  }
  return { ok: true, q: dt / hw, dt };
}

export function nextServer(a, b, first) {
  const total = a + b;
  const idx = (a >= 10 && b >= 10) ? total : Math.floor(total / 2);
  if (idx % 2 === 0) return first;
  return first === 'me' ? 'opp' : 'me';
}

export function winner(a, b) {
  if ((a >= 11 || b >= 11) && Math.abs(a - b) >= 2) return a > b ? 'me' : 'opp';
  return null;
}

// ---- describing things in words ----
export const dots = (v) => { const n = Math.max(1, Math.min(3, Math.ceil(Math.abs(v) * 3))); return '●'.repeat(n) + '○'.repeat(3 - n); };

export function spinText(spin, sidespin) {
  let s = spin > 0.05 ? `TOPSPIN ${dots(spin)}` : spin < -0.05 ? `BACKSPIN ${dots(spin)}` : 'FLAT';
  if (sidespin) s += ` · SIDE ${sidespin > 0 ? '→' : '←'}`;
  return s;
}

export function describeSwing(sw) {
  return `${sw.side === 'fh' ? 'FOREHAND' : 'BACKHAND'} · ${spinText(sw.spin, sw.sidespin)} · POWER ${Math.round(sw.strength * 100)}%`;
}

export function describeBall(b, hand) {
  const need = requiredStroke(b.x, hand);
  const where = need === null ? 'the middle' : need === 'fh' ? 'your forehand' : 'your backhand';
  return `It was ${spinText(b.spin, b.sidespin)} to ${where}`;
}

export function timingText(dt) {
  if (dt < -40) return `EARLY ${Math.round(-dt)}ms`;
  if (dt > 40) return `LATE ${Math.round(dt)}ms`;
  return 'PERFECT TIMING';
}
