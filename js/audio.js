// All sound is synthesised with Web Audio. The incoming ball is a 3D (HRTF) source that
// flies from the opponent to you, so with earbuds you hear which side it comes to.
// Listener sits at the origin facing -z; +x is your right.

export class Sound {
  constructor() {
    this.ctx = null;
    this.latency = 0;      // ms: play incoming sounds this much earlier (Bluetooth delay)
    this.distance = 2.6;   // metres to the opponent (scaled by table length)
    this.flight = [];      // nodes of the ball currently in the air
  }

  // Call synchronously inside a tap.
  init() {
    try { if (navigator.audioSession) navigator.audioSession.type = 'playback'; } catch { /* older iOS */ }
    const AC = window.AudioContext || window.webkitAudioContext;
    const ctx = this.ctx = new AC({ latencyHint: 'interactive' });
    const b = ctx.createBuffer(1, 1, 22050);
    const s = ctx.createBufferSource(); s.buffer = b; s.connect(ctx.destination); s.start(0);

    this.master = ctx.createGain(); this.master.gain.value = 0.9;
    const comp = ctx.createDynamicsCompressor();
    this.master.connect(comp); comp.connect(ctx.destination);

    const len = ctx.sampleRate * 2;
    this.noise = ctx.createBuffer(1, len, ctx.sampleRate);
    const d = this.noise.getChannelData(0);
    for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;

    const L = ctx.listener;
    if (L.forwardX) {
      L.positionX.value = 0; L.positionY.value = 0; L.positionZ.value = 0;
      L.forwardX.value = 0; L.forwardY.value = 0; L.forwardZ.value = -1;
      L.upX.value = 0; L.upY.value = 1; L.upZ.value = 0;
    } else if (L.setOrientation) { L.setPosition(0, 0, 0); L.setOrientation(0, 0, -1, 0, 1, 0); }
    return ctx.resume();
  }

  // iOS pauses ("interrupted"/"suspended") web audio after an app switch, call or
  // notification, and only allows restarting it from inside a tap.
  resume() {
    if (!this.ctx) return;
    try { if (navigator.audioSession) navigator.audioSession.type = 'playback'; } catch { /* ignore */ }
    if (this.ctx.state !== 'running') this.ctx.resume().catch(() => {});
  }
  get running() { return !!this.ctx && this.ctx.state === 'running'; }

  // performance.now() ms -> audio clock seconds
  at(ms, compensate = true) {
    return this.ctx.currentTime + (ms - performance.now()) / 1000 - (compensate ? this.latency / 1000 : 0);
  }

  _panner(pos) {
    const p = this.ctx.createPanner();
    p.panningModel = 'HRTF';
    p.distanceModel = 'inverse';
    p.refDistance = 0.7;
    p.rolloffFactor = 1.1;
    this._pos(p, pos, this.ctx.currentTime, false);
    p.connect(this.master);
    return p;
  }

  _pos(p, [x, y, z], t, ramp) {
    if (p.positionX) {
      const m = ramp ? 'linearRampToValueAtTime' : 'setValueAtTime';
      p.positionX[m](x, t); p.positionY[m](y, t); p.positionZ[m](z, t);
    } else p.setPosition(x, y, z);
  }

  // A short percussive "tok" (ball on paddle / table).
  tok(when, dest, { freq = 2000, gain = 1, decay = 0.06, noise = 0.5 } = {}, list) {
    const ctx = this.ctx;
    when = Math.max(when, ctx.currentTime);
    const o = ctx.createOscillator();
    o.type = 'sine';
    o.frequency.setValueAtTime(freq * 1.35, when);
    o.frequency.exponentialRampToValueAtTime(freq, when + 0.012);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, when);
    g.gain.exponentialRampToValueAtTime(gain, when + 0.002);
    g.gain.exponentialRampToValueAtTime(0.0001, when + decay);
    o.connect(g); g.connect(dest);
    o.start(when); o.stop(when + decay + 0.03);

    const n = ctx.createBufferSource(); n.buffer = this.noise;
    const f = ctx.createBiquadFilter(); f.type = 'bandpass'; f.frequency.value = freq * 1.6; f.Q.value = 1.2;
    const ng = ctx.createGain();
    ng.gain.setValueAtTime(0.0001, when);
    ng.gain.exponentialRampToValueAtTime(gain * noise, when + 0.001);
    ng.gain.exponentialRampToValueAtTime(0.0001, when + 0.018);
    n.connect(f); f.connect(ng); ng.connect(dest);
    n.start(when, Math.random()); n.stop(when + 0.03);
    if (list) list.push(o, n);
  }

  // Ball path from the opponent (u=0) to you (u=1).
  _path(b) {
    const D = this.distance;
    const xs = b.x0 * 0.5, xe = b.x * 0.65;
    const k = 1 + Math.abs(b.sidespin || 0) * 1.8;   // sidespin = late curve
    return (u) => {
      const x = xs + (xe - xs) * Math.pow(u, k);
      const z = -D + (D - 0.3) * u;
      const y = u < 0.72 ? 0.05 + 0.25 * Math.sin(Math.PI * u / 0.72) - 0.5 * u : -0.45 + 0.4 * (u - 0.72) / 0.28;
      return [x, y, z];
    };
  }

  // The ball flying towards me. b = { hit, arrive (perf ms), x, x0, spin, sidespin, strength }
  playIncoming(b) {
    this.stopIncoming();
    const ctx = this.ctx, now = ctx.currentTime;
    const t0 = this.at(b.hit), t1 = this.at(b.arrive), T = t1 - t0;
    const path = this._path(b);
    const list = this.flight = [];

    // opponent's hit, far away
    if (t0 > now - 0.15) this.tok(Math.max(t0, now), this._panner(path(0)), { freq: 2300, gain: 1.4, decay: 0.07, noise: 0.6 }, list);

    // the flight: noise shaped by spin, moving through 3D space
    const p = this._panner(path(0));
    const start = Math.max(t0, now);
    this._pos(p, path(Math.max(0, (start - t0) / T)), start, false);
    for (let i = 1; i <= 12; i++) {
      const u = i / 12, t = t0 + u * T;
      if (t > start) this._pos(p, path(u), t, true);
    }
    const src = ctx.createBufferSource(); src.buffer = this.noise; src.loop = true;
    const filt = ctx.createBiquadFilter();
    const amp = ctx.createGain();
    const spin = b.spin || 0, aspin = Math.abs(spin);
    const level = 0.12 + 0.5 * aspin + 0.15 * (b.strength || 0);
    if (spin > 0.15) {           // topspin: rising whirr
      filt.type = 'bandpass'; filt.Q.value = 7;
      filt.frequency.setValueAtTime(700, start); filt.frequency.exponentialRampToValueAtTime(2800, t1);
    } else if (spin < -0.15) {   // backspin: falling whoosh
      filt.type = 'bandpass'; filt.Q.value = 7;
      filt.frequency.setValueAtTime(2800, start); filt.frequency.exponentialRampToValueAtTime(600, t1);
    } else {                     // flat: soft air
      filt.type = 'lowpass'; filt.Q.value = 0.7;
      filt.frequency.setValueAtTime(700, start); filt.frequency.linearRampToValueAtTime(1600, t1);
    }
    amp.gain.setValueAtTime(0.0001, start);
    amp.gain.linearRampToValueAtTime(level * 0.35, start + 0.15 * T);
    amp.gain.linearRampToValueAtTime(level, t1 - 0.02);
    amp.gain.linearRampToValueAtTime(0.0001, t1 + 0.08);
    src.connect(filt); filt.connect(amp); amp.connect(p);
    src.start(start, Math.random()); src.stop(t1 + 0.12);
    list.push(src);
    if (aspin > 0.15) {          // spin flutter (amplitude modulation)
      const lfo = ctx.createOscillator(); lfo.frequency.value = 14 + 28 * aspin;
      const lg = ctx.createGain(); lg.gain.value = level * 0.6;
      lfo.connect(lg); lg.connect(amp.gain);
      lfo.start(start); lfo.stop(t1 + 0.12);
      list.push(lfo);
    }

    // Timing cue: a steady 3-beat count-in that always sounds the same:
    //   TOK (bounce on your side) . ti . PING!  -> swing on the PING.
    const beat = Math.min(0.2, Math.max(0.11, 0.15 * T));
    const tb = t1 - 2 * beat;
    const near = this._panner(path(0.97));
    if (tb > now) this.tok(tb, this._panner(path(0.72)), { freq: 1050, gain: 1.6, decay: 0.09, noise: 0.45 }, list);
    if (t1 - beat > now) this.note(t1 - beat, near, 1319, 0.35, 0.09, list);   // E6, soft
    if (t1 > now - 0.02) this.note(Math.max(t1, now), near, 1760, 1.0, 0.35, list, true); // A6, bright: HIT NOW
  }

  // A clean bell-like note (the "hit now" cue). accent adds a sparkle on top.
  note(when, dest, freq, gain, decay, list, accent = false) {
    const ctx = this.ctx;
    when = Math.max(when, ctx.currentTime);
    const parts = accent ? [[1, 1], [2, 0.35], [3.01, 0.15]] : [[1, 1]];
    for (const [mult, g0] of parts) {
      const o = ctx.createOscillator(); o.type = 'sine'; o.frequency.value = freq * mult;
      const g = ctx.createGain();
      g.gain.setValueAtTime(0.0001, when);
      g.gain.exponentialRampToValueAtTime(gain * g0, when + 0.004);
      g.gain.exponentialRampToValueAtTime(0.0001, when + decay / mult);
      o.connect(g); g.connect(dest);
      o.start(when); o.stop(when + decay + 0.02);
      list?.push(o);
    }
  }

  // Sound test: a full ball to one side (x: -1 left, +1 right).
  testBall(x, spin = 0) {
    const now = performance.now() + this.latency;
    this.playIncoming({ hit: now + 100, arrive: now + 1200, x, x0: 0, spin, sidespin: 0, strength: 0.5 });
  }

  stopIncoming() {
    for (const n of this.flight) { try { n.stop(); } catch { /* already stopped */ } }
    this.flight = [];
  }

  // After I hit: ball flies away and bounces on their side.
  playOutgoing(o) {
    const ctx = this.ctx, now = ctx.currentTime;
    const t0 = this.at(o.hit, false), t1 = this.at(o.arrive, false), T = t1 - t0;
    const fwd = this._path({ x: o.x0, x0: -o.x, sidespin: o.sidespin });
    const path = (u) => fwd(1 - u);
    const tb = t0 + 0.72 * T;
    if (tb > now) this.tok(tb, this._panner(path(0.72)), { freq: 1050, gain: 1.2, decay: 0.08, noise: 0.4 });
    const p = this._panner(path(0));
    const start = Math.max(t0, now);
    for (let i = 1; i <= 8; i++) { const u = i / 8; this._pos(p, path(u), t0 + u * T, true); }
    const src = ctx.createBufferSource(); src.buffer = this.noise; src.loop = true;
    const f = ctx.createBiquadFilter(); f.type = 'lowpass'; f.frequency.value = 1200;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.25, start); g.gain.linearRampToValueAtTime(0.0001, t1);
    src.connect(f); f.connect(g); g.connect(p);
    src.start(start, Math.random()); src.stop(t1 + 0.05);
  }

  // My own paddle hit: right here.
  myHit(shot) {
    const ctx = this.ctx, t = ctx.currentTime;
    this.tok(t, this.master, { freq: 1700 + 900 * shot.strength, gain: 1.3, decay: 0.07, noise: 0.7 });
    if (Math.abs(shot.spin) > 0.15) {
      const n = ctx.createBufferSource(); n.buffer = this.noise;
      const f = ctx.createBiquadFilter(); f.type = 'bandpass'; f.Q.value = 3;
      f.frequency.setValueAtTime(shot.spin > 0 ? 1500 : 5000, t);
      f.frequency.exponentialRampToValueAtTime(shot.spin > 0 ? 5000 : 1200, t + 0.12);
      const g = ctx.createGain(); g.gain.setValueAtTime(0.5, t); g.gain.exponentialRampToValueAtTime(0.0001, t + 0.14);
      n.connect(f); f.connect(g); g.connect(this.master); n.start(t); n.stop(t + 0.15);
    }
    if (shot.smash) this._tone(120, 60, 0.15, 0.9, 'sine');
  }

  whiff() {
    const ctx = this.ctx, t = ctx.currentTime;
    const n = ctx.createBufferSource(); n.buffer = this.noise;
    const f = ctx.createBiquadFilter(); f.type = 'bandpass'; f.Q.value = 1.5;
    f.frequency.setValueAtTime(400, t); f.frequency.exponentialRampToValueAtTime(1800, t + 0.15);
    const g = ctx.createGain(); g.gain.setValueAtTime(0.0001, t); g.gain.linearRampToValueAtTime(0.4, t + 0.06); g.gain.linearRampToValueAtTime(0.0001, t + 0.18);
    n.connect(f); f.connect(g); g.connect(this.master); n.start(t); n.stop(t + 0.2);
  }

  _tone(f0, f1, dur, gain, type = 'triangle', delay = 0) {
    const ctx = this.ctx, t = ctx.currentTime + delay;
    const o = ctx.createOscillator(); o.type = type;
    o.frequency.setValueAtTime(f0, t); o.frequency.exponentialRampToValueAtTime(f1, t + dur);
    const g = ctx.createGain(); g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(gain, t + 0.01); g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    o.connect(g); g.connect(this.master); o.start(t); o.stop(t + dur + 0.02);
  }

  win() { this._tone(660, 660, 0.12, 0.5); this._tone(990, 990, 0.22, 0.5, 'triangle', 0.11); }
  lose() { this._tone(260, 150, 0.35, 0.6); }
  serveCue() { this._tone(880, 880, 0.08, 0.35, 'sine'); this._tone(1320, 1320, 0.1, 0.3, 'sine', 0.09); }
  calTick() { this.tok(this.ctx.currentTime, this.master, { freq: 2000, gain: 1, decay: 0.06 }); }
}
