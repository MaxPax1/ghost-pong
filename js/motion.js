// Motion sensing: swing detection, calibration and swing analysis.
//
// Coordinates are the device frame (x = right edge, y = top edge, z = out of the screen).
// We never need the phone's position: a "hit" is the moment of peak rotation speed
// (fastest point of the swing arc) and we read how the phone moved around that moment.

const ROT_START = 220;     // deg/s: start of a possible swing
const ROT_END = 120;       // deg/s: swing is over
const MIN_PEAK_ROT = 260;  // deg/s: weaker than this is a fidget, not a swing (same for everyone)
const MIN_PEAK_ACC = 3.5;  // m/s^2
const END_FRAC = 0.35;     // a swing is over once turning drops to this part of its peak (no wait for the follow-through)
const REC_PEAK_ROT = 250;  // while calibrating: accept soft swings too, to learn this player's range
const REC_PEAK_ACC = 3;
const HIST_MS = 4000;
const REC_COOLDOWN = 1000; // ms after each calibration swing      // raw motion kept for the "flag this" button
const MAX_SWING_MS = 650;
const PRE_MS = 220;        // window before the hit used to read the swing path

const clamp = (v, a = -1, b = 1) => Math.max(a, Math.min(b, v));
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const norm = (v) => { const n = Math.hypot(v[0], v[1], v[2]) || 1; return [v[0] / n, v[1] / n, v[2] / n]; };
const mean = (arr) => arr.reduce((s, v) => s + v, 0) / arr.length;
const meanVec = (arr) => [0, 1, 2].map((i) => mean(arr.map((v) => v[i])));
const DEG = 180 / Math.PI;

export class Motion {
  constructor() {
    this.buf = [];
    this.sign = null;          // sensor sign convention (+1 spec, -1 inverted)
    this.swing = null;
    this.cooldownUntil = 0;
    this.hasSensor = false;
    this.onSwing = null;       // (analysedSwing) => void
    this.recorder = null;      // calibration: (rawFeatures) => void
    this.onWeak = null;        // a movement that looked like a swing but was too soft to count
    this.hist = [];            // last few seconds of raw motion
    try { this.calib = JSON.parse(localStorage.getItem('gp.calib') || 'null'); } catch { this.calib = null; }
    this.hand = 'R';
    this.side = new SideModel();
    // per stroke: the face normal and this player's usual aim / swing path / face angle (learned while playing)
    const def = { fh: { n: [0, 0, 1], aim0: 0, path0: 0, face0: 0 }, bh: { n: [0, 0, -1], aim0: 0, path0: 0, face0: 0 } };
    try { this.prof = JSON.parse(localStorage.getItem('gp.prof') || 'null') || def; } catch { this.prof = def; }
    if (!this.prof.fh || !this.prof.bh) this.prof = def;
    this._h = (e) => this._onMotion(e);
  }

  // Must be called from a tap (iOS asks for permission).
  requestPermission() {
    const DM = window.DeviceMotionEvent;
    const p = (DM && typeof DM.requestPermission === 'function') ? DM.requestPermission() : Promise.resolve('granted');
    return p.then((r) => {
      if (r !== 'granted') throw new Error('denied');
      window.addEventListener('devicemotion', this._h);
    });
  }

  _onMotion(e) {
    const a = e.acceleration, ag = e.accelerationIncludingGravity, r = e.rotationRate;
    if (!a || !ag || !r || a.x == null || ag.x == null) return;
    this.hasSensor = true;
    this.count = (this.count || 0) + 1;
    const t = performance.now();
    const gx = ag.x - a.x, gy = ag.y - a.y, gz = ag.z - a.z;
    // Work out the sign convention once, assuming the user is looking at the screen
    // (top edge and screen tilted up), so "up" should have +y / +z.
    if (this.sign === null && Math.abs(gy + gz) > 4) this.sign = gy + gz > 0 ? 1 : -1;
    const c = this.sign ?? 1;
    const s = {
      t,
      a: [c * a.x, c * a.y, c * a.z],               // linear acceleration
      up: norm([c * gx, c * gy, c * gz]),           // unit "up" vector in device frame
      r: [r.beta || 0, r.gamma || 0, r.alpha || 0], // rotation rate around x, y, z (deg/s)
    };
    s.rot = Math.hypot(s.r[0], s.r[1], s.r[2]);
    s.acc = Math.hypot(s.a[0], s.a[1], s.a[2]);
    this.buf.push(s);
    while (this.buf.length && this.buf[0].t < t - 1200) this.buf.shift();
    this.hist.push(s);
    while (this.hist.length && this.hist[0].t < t - HIST_MS) this.hist.shift();
    this._detect(s);
  }

  _detect(s) {
    if (!this.swing) {
      if (s.t < this.cooldownUntil) return;
      if (s.rot > ROT_START) this.swing = { start: s.t, samples: [s], peak: s };
      return;
    }
    const sw0 = this.swing;
    sw0.samples.push(s);
    if (s.rot > sw0.peak.rot) sw0.peak = s;
    const pastPeak = s.t - sw0.peak.t >= 40 && s.rot < END_FRAC * sw0.peak.rot;
    if (s.rot < ROT_END || pastPeak || s.t - sw0.start > MAX_SWING_MS) {
      const sw = this.swing;
      this.swing = null;
      this.cooldownUntil = s.t + 160;
      this._finish(sw);
    }
  }

  _finish(sw) {
    let peak = sw.samples[0];
    let peakAcc = 0;
    for (const s of sw.samples) {
      if (s.rot > peak.rot) peak = s;
      if (s.acc > peakAcc) peakAcc = s.acc;
    }
    const rec = !!this.recorder;
    const minRot = rec ? REC_PEAK_ROT : MIN_PEAK_ROT;
    const minAcc = rec ? REC_PEAK_ACC : MIN_PEAK_ACC;
    if (peak.rot < minRot || peakAcc < minAcc) {
      if (peak.rot > 0.6 * minRot) this.lastWeak = { t: peak.t, peakRot: Math.round(peak.rot), peakAcc: Math.round(peakAcc * 10) / 10, minRot, minAcc };
      if (peak.rot > 0.6 * minRot) this.onWeak?.(this.lastWeak);
      return;
    }
    const f = this._features(peak, peakAcc);
    // raw sensor window, for the Swing Lab export
    const end = sw.samples[sw.samples.length - 1].t;
    const r2 = (v) => Math.round(v * 100) / 100;
    f.raw = this.buf.filter((s) => s.t >= peak.t - 450 && s.t <= Math.max(end, peak.t + 30))
      .map((s) => [Math.round(s.t - peak.t), ...s.a.map(r2), ...s.up.map((v) => Math.round(v * 1000) / 1000), ...s.r.map(Math.round)]);
    // calibration: after a recorded swing, ignore the arm coming back for a moment
    if (this.recorder) { if (this.recorder(f) !== false) this.cooldownUntil = Math.max(this.cooldownUntil, performance.now() + REC_COOLDOWN); return; }
    if (this.onSwing) {
      const a = this.analyse(f);
      a.raw = f.raw;   // for play data
      a.feat = { peakRot: Math.round(f.peakRot), peakAcc: Math.round(f.peakAcc * 10) / 10, pathDeg: Math.round(f.pathDeg), rotDir: f.rotDir.map((v) => Math.round(v * 1000) / 1000) };
      this.onSwing(a);
    }
  }

  _features(peak, peakAcc) {
    const pre = this.buf.filter((s) => s.t >= peak.t - PRE_MS && s.t <= peak.t);
    let vUp = 0, vH = 0;
    const accSum = [0, 0, 0];
    for (let i = 1; i < pre.length; i++) {
      const s = pre[i];
      const dt = (s.t - pre[i - 1].t) / 1000;
      const along = dot(s.a, s.up);                       // vertical part (world up)
      const h = [s.a[0] - along * s.up[0], s.a[1] - along * s.up[1], s.a[2] - along * s.up[2]];
      vUp += along * dt;
      vH += Math.hypot(h[0], h[1], h[2]) * dt;
      for (let k = 0; k < 3; k++) accSum[k] += s.a[k] * dt;
    }
    return {
      t: peak.t,
      rotDir: norm(peak.r),
      rotRaw: peak.r,
      peakRot: peak.rot,
      peakAcc,
      pathDeg: Math.atan2(vUp, Math.max(vH, 0.02)) * DEG, // + = swinging upward (brush), - = chopping down
      accDir: accSum,
      up: peak.up,
    };
  }

  // ---- calibration ----
  // fh, bh: arrays of raw features from normal flat swings.
  buildCalibration(fh, bh) {
    const rF = norm(meanVec(fh.map((f) => f.rotDir)));
    const rB = norm(meanVec(bh.map((f) => f.rotDir)));
    if (dot(rF, rB) > 0.2) return { ok: false, reason: 'Forehand and backhand looked the same. Swing them in opposite directions.' };
    const k = norm([rF[0] - rB[0], rF[1] - rB[1], rF[2] - rB[2]]);

    // Paddle face normal: the dominant non-handle axis (x or z) the phone accelerates along on a forehand.
    const aF = meanVec(fh.map((f) => f.accDir));
    const idx = Math.abs(aF[0]) > Math.abs(aF[2]) ? 0 : 2;
    const nF = [0, 0, 0]; nF[idx] = Math.sign(aF[idx]) || 1;
    const nB = nF.map((v) => -v);

    const side = (list, n) => ({
      n,
      path0: mean(list.map((f) => f.pathDeg)),
      face0: mean(list.map((f) => Math.asin(clamp(dot(n, f.up))) * DEG)),
      ss0: mean(list.map((f) => dot(f.rotRaw, n))),
      rot0: mean(list.map((f) => f.peakRot)),
      acc0: mean(list.map((f) => f.peakAcc)),
      aim0: mean(list.map((f) => aimDeg(f.up, n))),
    });
    this.calib = { k, fh: side(fh, nF), bh: side(bh, nB), v: 4 };
    this.prof.fh.n = nF; this.prof.bh.n = nB;
    localStorage.setItem('gp.calib', JSON.stringify(this.calib));
    // a head start for the forehand/backhand learner (game hits soon outweigh it)
    this.side.setCalibration([...fh.map((f) => [sideFeat(f.raw, this.hand), 1]), ...bh.map((f) => [sideFeat(f.raw, this.hand), 0])]);
    for (const [k, list] of [['fh', fh], ['bh', bh]]) {
      const P = this.prof[k], n = P.n;
      P.aim0 = mean(list.map((f) => aimDeg(f.up, n))); P.path0 = mean(list.map((f) => f.pathDeg));
      P.face0 = mean(list.map((f) => Math.asin(clamp(dot(n, f.up))) * DEG));
    }
    this._saveProf();
    return { ok: true };
  }

  // Raw motion between two times (performance.now ms), compact, times relative to `ref`.
  snapshot(t0, t1, ref = t0) {
    const r1 = (v) => Math.round(v * 10) / 10, r3 = (v) => Math.round(v * 1000) / 1000;
    return this.hist.filter((s) => s.t >= t0 && s.t <= t1)
      .map((s) => [Math.round(s.t - ref), ...s.a.map(r1), ...s.up.map(r3), ...s.r.map(Math.round)]);
  }

  _saveProf() { localStorage.setItem('gp.prof', JSON.stringify(this.prof)); }

  // Read a swing: side (learned per player), aim, spin, and paddle speed in km/h.
  analyse(f) {
    const x = sideFeat(f.raw, this.hand);
    const p = this.side.predict(x);                     // chance it's a forehand, or null while learning
    const side = p == null ? (dot(f.rotDir, [0, 0, 1]) >= 0 ? 'fh' : 'bh') : p >= 0.5 ? 'fh' : 'bh';
    const sideSure = p != null && Math.abs(p - 0.5) > 0.2;
    const S = this.prof[side];
    // Aim: how far the phone's tip leans left/right at the hit, vs. your usual swing.
    let aimRel = aimDeg(f.up, S.n) - (S.aim0 || 0);
    if (aimRel > 180) aimRel -= 360;
    if (aimRel < -180) aimRel += 360;
    if (this.flipAim) aimRel = -aimRel;
    const aim = Math.abs(aimRel) < 8 ? 0 : clamp((aimRel - Math.sign(aimRel) * 8) / 25);
    const face = Math.asin(clamp(dot(S.n, f.up))) * DEG - (S.face0 || 0);  // + = open (tilted back), - = closed
    const path = f.pathDeg - (S.path0 || 0);
    let spin = 0;
    if (path > 10) spin = Math.min(1, (path - 10) / 35);
    else if (path < -8) spin = -Math.min(1, (-path - 8) / 35);
    const kmh = Math.round((f.peakRot * Math.PI / 180) * 0.55 * 3.6 * 10) / 10;   // paddle speed: turning x arm length
    const strength = clamp((kmh - 10) / 50, 0, 1);
    return { t: f.t, side, sideSure, pFh: p == null ? null : Math.round(p * 100) / 100, kmh, strength, spin, sidespin: 0, face, path, aim, aimRel: Math.round(aimRel), x };
  }

  // The game tells us which side a swing SHOULD have been (from where the ball was).
  learn(sw, side, w = 1) {
    if (!sw?.x) return;
    this.side.add(sw.x, side === 'fh' ? 1 : 0, w);
    // slowly follow this player's usual aim and swing path for that stroke
    const S = this.prof[side];
    if (w >= 1 && Number.isFinite(sw.aimRel)) {
      const raw = sw.aimRel + (S.aim0 || 0) * (this.flipAim ? -1 : 1);
      S.aim0 = (S.aim0 || 0) + 0.05 * ((this.flipAim ? -raw : raw) - (S.aim0 || 0));
      S.path0 = (S.path0 || 0) + 0.05 * (sw.path + (S.path0 || 0) - (S.path0 || 0));
      this._saveProf();
    }
  }
}

// ---- forehand / backhand, learned per player ----
// Features of the moment around the hit: turning direction, which way is up, push direction,
// all in the phone's own frame (mirrored for left-handers).
function sideFeat(raw, hand = 'R') {
  if (!raw || !raw.length) return null;
  let rows = raw.filter((r) => r[0] >= -60 && r[0] <= 20);
  if (!rows.length) rows = raw;
  const avg = (i) => [0, 1, 2].map((k) => mean(rows.map((r) => r[i + k])));
  let R = avg(7), U = avg(4), A = avg(1);
  if (hand === 'L') { R = [R[0], -R[1], -R[2]]; U = [-U[0], U[1], U[2]]; A = [-A[0], A[1], A[2]]; }
  const Rn = norm(R), An = norm(A);
  const C = [Rn[1] * U[2] - Rn[2] * U[1], Rn[2] * U[0] - Rn[0] * U[2], Rn[0] * U[1] - Rn[1] * U[0]];
  return [...Rn, ...U, ...An, ...C].map((v) => Math.round(v * 1000) / 1000);
}

// A small logistic regression, refit after every labelled swing. It learns from the game itself:
// the ball's side says which stroke was needed. Calibration swings are a head start only.
const SIDE_KEEP = 60, SIDE_MIN_GAME = 10;
class SideModel {
  constructor() {
    try { const d = JSON.parse(localStorage.getItem('gp.side') || 'null') || {}; this.game = d.game || []; this.cal = d.cal || []; } catch { this.game = []; this.cal = []; }
    this.w = null;
    this._fit();
  }
  get learning() { return this.game.length < SIDE_MIN_GAME && this.cal.length < 4; }
  get count() { return this.game.length; }
  setCalibration(list) { this.cal = list.filter((d) => d[0]); this._save(); this._fit(); }
  add(x, y, w = 1) {
    if (!x) return;
    this.game.push([x, y, w]);
    if (this.game.length > SIDE_KEEP) this.game.shift();
    this._save(); this._fit();
  }
  reset() { this.game = []; this.cal = []; this.w = null; this._save(); }
  _save() { localStorage.setItem('gp.side', JSON.stringify({ game: this.game, cal: this.cal })); }
  _fit() {
    // calibration only counts while there are few game swings
    const data = [...(this.game.length < 30 ? this.cal : []), ...this.game];
    const ys = new Set(data.map((d) => d[1]));
    if (data.length < 4 || ys.size < 2) { this.w = null; return; }
    const X = data.map((d) => [...d[0], 1]), y = data.map((d) => d[1]), wt = data.map((d) => d[2] ?? 1);
    const m = X[0].length, lam = 3;
    let w = new Array(m).fill(0);
    for (let it = 0; it < 25; it++) {
      const g = new Array(m).fill(0), H = Array.from({ length: m }, () => new Array(m).fill(0));
      X.forEach((xi, i) => {
        const z = xi.reduce((s, v, k) => s + v * w[k], 0), p = 1 / (1 + Math.exp(-z)), q = wt[i] * p * (1 - p);
        for (let a = 0; a < m; a++) { g[a] += wt[i] * (p - y[i]) * xi[a]; for (let b = 0; b < m; b++) H[a][b] += q * xi[a] * xi[b]; }
      });
      for (let a = 0; a < m; a++) { g[a] += lam * w[a]; H[a][a] += lam; }
      const step = solve(H, g);
      if (!step) break;
      w = w.map((v, k) => v - step[k]);
      if (Math.max(...step.map(Math.abs)) < 1e-6) break;
    }
    this.w = w;
  }
  predict(x) {
    if (!x || !this.w || this.learning) return null;
    const z = [...x, 1].reduce((s, v, k) => s + v * this.w[k], 0);
    return 1 / (1 + Math.exp(-z));
  }
}

function solve(A, b) {                       // Gaussian elimination, small systems
  const n = b.length, M = A.map((r, i) => [...r, b[i]]);
  for (let c = 0; c < n; c++) {
    let p = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[p][c])) p = r;
    if (Math.abs(M[p][c]) < 1e-12) return null;
    [M[c], M[p]] = [M[p], M[c]];
    for (let r = 0; r < n; r++) {
      if (r === c) continue;
      const f = M[r][c] / M[c][c];
      for (let k = c; k <= n; k++) M[r][k] -= f * M[c][k];
    }
  }
  return M.map((r, i) => r[n] / r[i]);
}

// Lean of the phone's tip (top edge) to the right of vertical, in degrees, in the world.
// n = the striking face normal (= forward), up = world up, both in device coordinates.
function aimDeg(up, n) {
  const right = [n[1] * up[2] - n[2] * up[1], n[2] * up[0] - n[0] * up[2], n[0] * up[1] - n[1] * up[0]]; // forward × up
  let tip = [0, 1, 0];
  if (dot(tip, up) < 0) tip = [0, -1, 0];   // phone held upside down
  return Math.atan2(dot(tip, right), dot(tip, up)) * DEG;
}
