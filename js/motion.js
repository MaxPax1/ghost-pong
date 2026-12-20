// Motion sensing: swing detection, calibration and swing analysis.
//
// Coordinates are the device frame (x = right edge, y = top edge, z = out of the screen).
// We never need the phone's position: a "hit" is the moment of peak rotation speed
// (fastest point of the swing arc) and we read how the phone moved around that moment.

const ROT_START = 220;     // deg/s: start of a possible swing
const ROT_END = 120;       // deg/s: swing is over
const MIN_PEAK_ROT = 450;  // deg/s: weaker than this is a fidget, not a swing (until calibrated)
const MIN_PEAK_ACC = 6;    // m/s^2
const REC_PEAK_ROT = 250;  // while calibrating: accept soft swings too, to learn this player's range
const REC_PEAK_ACC = 3;
// A calibrated player's thresholds never go above these: people swing softer in a game than when calibrating.
const CAL_MAX_ROT = 300;
const CAL_MAX_ACC = 4;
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
      if (s.rot > ROT_START) this.swing = { start: s.t, samples: [s] };
      return;
    }
    this.swing.samples.push(s);
    if (s.rot < ROT_END || s.t - this.swing.start > MAX_SWING_MS) {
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
    const minRot = rec ? REC_PEAK_ROT : Math.min(CAL_MAX_ROT, this.calib?.minRot || MIN_PEAK_ROT);
    const minAcc = rec ? REC_PEAK_ACC : Math.min(CAL_MAX_ACC, this.calib?.minAcc || MIN_PEAK_ACC);
    if (peak.rot < minRot || peakAcc < minAcc) {
      if (peak.rot > 0.6 * minRot) this.lastWeak = { t: peak.t, peakRot: Math.round(peak.rot), peakAcc: Math.round(peakAcc * 10) / 10, minRot, minAcc };
      if (peak.rot > 0.6 * minRot) this.onWeak?.(this.lastWeak);
      return;
    }
    const f = this._features(peak, peakAcc);
    // raw sensor window, for the Swing Lab export
    const end = sw.samples[sw.samples.length - 1].t;
    const r2 = (v) => Math.round(v * 100) / 100;
    f.raw = this.buf.filter((s) => s.t >= peak.t - 450 && s.t <= end)
      .map((s) => [Math.round(s.t - peak.t), ...s.a.map(r2), ...s.up.map((v) => Math.round(v * 1000) / 1000), ...s.r.map(Math.round)]);
    // calibration: after a recorded swing, ignore the arm coming back for a moment
    if (this.recorder) { if (this.recorder(f) !== false) this.cooldownUntil = Math.max(this.cooldownUntil, performance.now() + REC_COOLDOWN); return; }
    if (this.calib && this.onSwing) {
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
    // This player's own detection thresholds: a soft swing of THEIRS still counts.
    const all = [...fh, ...bh];
    const minRot = Math.round(clamp(0.35 * Math.min(...all.map((f) => f.peakRot)), 220, CAL_MAX_ROT));
    const minAcc = Math.round(clamp(0.25 * Math.min(...all.map((f) => f.peakAcc)), 2.5, CAL_MAX_ACC) * 10) / 10;
    this.calib = { k, fh: side(fh, nF), bh: side(bh, nB), minRot, minAcc, v: 3 };
    localStorage.setItem('gp.calib', JSON.stringify(this.calib));
    localStorage.removeItem('gp.str');   // swing strength is measured against calibration: relearn the usual swing
    return { ok: true };
  }

  // Raw motion between two times (performance.now ms), compact, times relative to `ref`.
  snapshot(t0, t1, ref = t0) {
    const r1 = (v) => Math.round(v * 10) / 10, r3 = (v) => Math.round(v * 1000) / 1000;
    return this.hist.filter((s) => s.t >= t0 && s.t <= t1)
      .map((s) => [Math.round(s.t - ref), ...s.a.map(r1), ...s.up.map(r3), ...s.r.map(Math.round)]);
  }

  analyse(f) {
    const C = this.calib;
    const conf = dot(f.rotDir, C.k);
    const side = conf >= 0 ? 'fh' : 'bh';
    const sideSure = Math.abs(conf) > 0.3;
    const S = C[side];
    // Aim: how far the phone's tip leans left/right at the hit, vs. your normal swing.
    let aimRel = aimDeg(f.up, S.n) - (S.aim0 || 0);
    if (aimRel > 180) aimRel -= 360;
    if (aimRel < -180) aimRel += 360;
    if (this.flipAim) aimRel = -aimRel;
    const aim = Math.abs(aimRel) < 8 ? 0 : clamp((aimRel - Math.sign(aimRel) * 8) / 25);
    const face = Math.asin(clamp(dot(S.n, f.up))) * DEG - S.face0;  // + = open (tilted back), - = closed
    const path = f.pathDeg - S.path0;
    let spin = 0;
    if (path > 10) spin = Math.min(1, (path - 10) / 35);
    else if (path < -8) spin = -Math.min(1, (-path - 8) / 35);
    const ssRaw = dot(f.rotRaw, S.n) - S.ss0;
    const sidespin = Math.abs(ssRaw) > 260 ? clamp(ssRaw / 700) : 0;
    const ratio = 0.6 * (f.peakRot / S.rot0) + 0.4 * (f.peakAcc / S.acc0);
    const strength = clamp((ratio - 0.4) / 1.6, 0, 1);   // a normal swing ≈ 0.38, double ≈ 1
    return { t: f.t, side, sideSure, strength, spin, sidespin, face, path, aim, aimRel: Math.round(aimRel) };
  }
}

// Lean of the phone's tip (top edge) to the right of vertical, in degrees, in the world.
// n = the striking face normal (= forward), up = world up, both in device coordinates.
function aimDeg(up, n) {
  const right = [n[1] * up[2] - n[2] * up[1], n[2] * up[0] - n[0] * up[2], n[0] * up[1] - n[1] * up[0]]; // forward × up
  let tip = [0, 1, 0];
  if (dot(tip, up) < 0) tip = [0, -1, 0];   // phone held upside down
  return Math.atan2(dot(tip, right), dot(tip, up)) * DEG;
}
