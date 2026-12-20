// All sound is synthesised with Web Audio. The incoming ball is panned clearly to the
// side it's going to (earbuds) and the count-in notes are higher for right, lower for
// left (works on the speaker too). Distance = volume + brightness.

export class Sound {
  constructor() {
    this.ctx = null;
    this.latency = 0;      // ms: play incoming sounds this much earlier (Bluetooth delay)
    this.distance = 3.5;   // metres to the opponent (scaled by table length)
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

  // A "place" in the room: clear stereo pan for the side, volume + brightness for distance.
  // (Real 3D/HRTF sound turned out too subtle: far away, the side was barely audible.)
  // pos = { pan: -1 left … +1 right, dist: metres }
  _panner(pos) {
    const ctx = this.ctx;
    const input = ctx.createGain();
    const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.Q.value = 0.5;
    const sp = ctx.createStereoPanner ? ctx.createStereoPanner() : null;
    input.connect(lp);
    if (sp) { lp.connect(sp); sp.connect(this.master); } else lp.connect(this.master);
    input._lp = lp; input._sp = sp;
    this._pos(input, pos, ctx.currentTime, false);
    return input;
  }

  _pos(node, { pan, dist }, t, ramp) {
    const m = ramp ? 'linearRampToValueAtTime' : 'setValueAtTime';
    const near = Math.max(0, Math.min(1, 1 - (dist - 0.3) / 3.5));   // 0 far … 1 at your paddle
    node.gain[m](0.3 + 0.9 * near, t);
    node._lp.frequency[m](1800 + 14000 * near * near, t);
    if (node._sp) node._sp.pan[m](Math.max(-1, Math.min(1, pan)), t);
  }

  // How far left/right a ball at x sounds at the moment it reaches you.
  // Exaggerated on purpose: any ball off-centre is clearly on its side.
  static sidePan(x) {
    if (Math.abs(x) < 0.2) return x * 0.6;
    return Math.sign(x) * Math.min(1, 0.5 + 0.55 * Math.abs(x));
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
  // The ball is on its final side from the moment it's hit (already ~60% of the way
  // over) and drifts further out as it comes closer. Sidespin only bends it later
  // within that side; it never starts on the wrong side.
  _path(b) {
    const D = this.distance;
    const end = Sound.sidePan(b.x);
    const ss = Math.min(1, Math.abs(b.sidespin || 0));
    const start = end * (0.6 - 0.3 * ss);
    const k = 1 + ss * 1.5;
    return (u) => ({ pan: start + (end - start) * Math.pow(u, k), dist: D - (D - 0.3) * u });
  }

  // Count-in notes by side: left = lower, middle = mid, right = higher.
  // A second side cue that also works on the phone speaker, without earbuds.
  // [beat1, beat2, beat3, PING]: a rising arpeggio ending an octave above the first note.
  static cueNotes(x) {
    if (x <= -0.25) return [659, 784, 988, 1319];   // E5 G5 B5 → E6   (left: low)
    if (x >= 0.25) return [988, 1175, 1480, 1976];  // B5 D6 F#6 → B6  (right: high)
    return [784, 988, 1175, 1568];                  // G5 B5 D6 → G6   (middle)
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

    // the flight: a moving sound source that follows the ball's path
    const p = this._panner(path(0));
    const start = Math.max(t0, now);
    this._pos(p, path(Math.max(0, (start - t0) / T)), start, false);
    for (let i = 1; i <= 12; i++) {
      const u = i / 12, t = t0 + u * T;
      if (t > start) this._pos(p, path(u), t, true);
    }
    const spin = b.spin || 0, aspin = Math.abs(spin);
    // Count-in tempo: never faster than 0.2 s a beat, so the PING is always easy to anticipate.
    const beat = Math.min(0.32, Math.max(0.2, 0.22 * T));
    const duck = t1 - 3 * beat - 0.08;     // flight sounds get out of the way of the count-in

    if (b.sitter) this._sitterFlight(start, t0, t1, p, list);
    else if (b.smash) this._smashFlight(start, t1, p, list);
    else {
      // Spin = the same whirr, in opposite directions (rising vs falling, fast vs slow flutter).
      if (Math.abs(spin) > 0.15) this._spinWhirr(Math.sign(spin), start, t0, t1, p, aspin, list, t0 > now - 0.15, duck);
      else this._air(start, t1, p, 0.08, list);
      this._whistle(start, t0, t1, p, list);
    }

    // Countdown at a steady tempo:  TOK … tok … tok … PING!   -> swing on the PING.
    // It speeds up with the ball. The first TOK is the bounce on your side.
    const near = this._panner(path(0.97));
    if (b.sitter) { this._smashChance(t1, beat, path, near, list); return; }
    const notes = Sound.cueNotes(b.x);
    for (let k = 3; k >= 1; k--) {
      const t = t1 - k * beat;
      if (t <= now) continue;
      if (k === 3) this.tok(t, this._panner(path(0.75)), { freq: 1050, gain: 1.4, decay: 0.09, noise: 0.45 }, list);
      this.note(t, near, notes[3 - k], 0.3 + 0.1 * (3 - k), 0.08, list);
    }
    if (t1 > now - 0.02) this.note(Math.max(t1, now), near, notes[3], 1.0, 0.4, list, true); // bright: HIT NOW
  }

  // ---- building blocks for the flight sounds ----
  _src(list) { const s = this.ctx.createBufferSource(); s.buffer = this.noise; s.loop = true; list.push(s); return s; }
  _osc(type, list) { const o = this.ctx.createOscillator(); o.type = type; list.push(o); return o; }

  _air(start, t1, dest, level, list) {
    const ctx = this.ctx;
    const src = this._src(list);
    const f = ctx.createBiquadFilter(); f.type = 'lowpass'; f.Q.value = 0.7;
    f.frequency.setValueAtTime(700, start); f.frequency.linearRampToValueAtTime(1600, t1);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, start); g.gain.linearRampToValueAtTime(level, t1 - 0.02); g.gain.linearRampToValueAtTime(0.0001, t1 + 0.06);
    src.connect(f); f.connect(g); g.connect(dest);
    src.start(start, Math.random()); src.stop(t1 + 0.1);
  }

  // Smooth rising whistle that peaks exactly at the hit moment.
  _whistle(start, t0, t1, dest, list) {
    const ctx = this.ctx, T = t1 - t0;
    const wh = this._osc('sine', list);
    const wg = ctx.createGain();
    wh.frequency.setValueAtTime(260 * Math.pow(1200 / 260, Math.max(0, (start - t0) / T)), start);
    wh.frequency.exponentialRampToValueAtTime(1200, t1);
    wg.gain.setValueAtTime(0.0001, start);
    wg.gain.exponentialRampToValueAtTime(0.1, t1 - 0.01);
    wg.gain.exponentialRampToValueAtTime(0.0001, t1 + 0.04);
    wh.connect(wg); wg.connect(dest);
    wh.start(start); wh.stop(t1 + 0.06);
  }

  // SPIN WHIRR: filtered air with a flutter, the same family for both spins, but in
  // opposite directions so they're easy to tell apart:
  //   topspin  (dir +1): sweeps UP 500→4000 Hz, fast tight flutter ("brrrr↑"), quick flick up at the hit
  //   backspin (dir -1): sweeps DOWN 4000→400 Hz, slow deep wobble ("wub-wub↓"), quick flick down at the hit
  // More spin = louder and stronger flutter.
  _spinWhirr(dir, start, t0, t1, dest, amt, list, signature, duck = t1) {
    const ctx = this.ctx;
    const up = dir > 0;
    const level = 0.16 + 0.3 * amt;
    const lo = up ? 500 : 400, hi = up ? 4000 : 4000;
    if (signature) {                       // flick in the spin's direction
      const s = this._src(list), sf = ctx.createBiquadFilter(), sg = ctx.createGain();
      sf.type = 'bandpass'; sf.Q.value = 6;
      sf.frequency.setValueAtTime(up ? 600 : 5000, start);
      sf.frequency.exponentialRampToValueAtTime(up ? 5000 : 500, start + 0.16);
      sg.gain.setValueAtTime(0.0001, start); sg.gain.exponentialRampToValueAtTime(0.6, start + 0.01); sg.gain.exponentialRampToValueAtTime(0.0001, start + 0.2);
      s.connect(sf); sf.connect(sg); sg.connect(dest); s.start(start, Math.random()); s.stop(start + 0.22);
    }
    const src = this._src(list), f = ctx.createBiquadFilter(), amp = ctx.createGain();
    f.type = 'bandpass'; f.Q.value = 7;
    f.frequency.setValueAtTime(up ? lo : hi, start);
    f.frequency.exponentialRampToValueAtTime(up ? hi : lo, t1);
    amp.gain.setValueAtTime(0.0001, start);
    amp.gain.linearRampToValueAtTime(level * 0.45, start + 0.15);
    if (duck > start + 0.2) {
      // full whirr through the flight, then it sinks under the count-in so it can't sound like beats
      amp.gain.linearRampToValueAtTime(level, duck);
      amp.gain.linearRampToValueAtTime(level * 0.3, duck + 0.1);
      amp.gain.linearRampToValueAtTime(level * 0.3, t1 - 0.02);
    } else amp.gain.linearRampToValueAtTime(level * 0.3, t1 - 0.02);
    amp.gain.linearRampToValueAtTime(0.0001, t1 + 0.06);
    const lfo = this._osc('sine', list), lg = ctx.createGain();
    if (up) { lfo.frequency.setValueAtTime(28 + 20 * amt, start); lfo.frequency.linearRampToValueAtTime(40 + 25 * amt, t1); }
    else { lfo.frequency.setValueAtTime(16 + 4 * amt, start); lfo.frequency.linearRampToValueAtTime(12, t1); }  // a warble, not a pulse you could count
    lg.gain.value = level * 0.6;           // deep flutter: clearly audible
    lfo.connect(lg); lg.connect(amp.gain);
    src.connect(f); f.connect(amp); amp.connect(dest);
    src.start(start, Math.random()); src.stop(t1 + 0.1);
    lfo.start(start); lfo.stop(t1 + 0.1);
  }

  // SITTER: the ball pops up and floats lazily: cartoon "boing" + slow wavering hum.
  _sitterFlight(start, t0, t1, dest, list) {
    const ctx = this.ctx;
    const b = this._osc('sine', list), bg = ctx.createGain();
    b.frequency.setValueAtTime(300, start); b.frequency.exponentialRampToValueAtTime(900, start + 0.25);
    const vib = this._osc('sine', list), vg = ctx.createGain(); vib.frequency.value = 9; vg.gain.value = 40;
    vib.connect(vg); vg.connect(b.frequency);
    bg.gain.setValueAtTime(0.0001, start); bg.gain.exponentialRampToValueAtTime(0.4, start + 0.02); bg.gain.exponentialRampToValueAtTime(0.0001, start + 0.45);
    b.connect(bg); bg.connect(dest); b.start(start); b.stop(start + 0.5); vib.start(start); vib.stop(start + 0.5);
    const h = this._osc('triangle', list), hg = ctx.createGain();
    h.frequency.setValueAtTime(380, start); h.frequency.linearRampToValueAtTime(620, t1);
    const v2 = this._osc('sine', list), v2g = ctx.createGain(); v2.frequency.value = 3; v2g.gain.value = 25;
    v2.connect(v2g); v2g.connect(h.frequency);
    hg.gain.setValueAtTime(0.0001, start + 0.3); hg.gain.linearRampToValueAtTime(0.07, t1 - 0.4); hg.gain.linearRampToValueAtTime(0.0001, t1);
    h.connect(hg); hg.connect(dest); h.start(start); h.stop(t1 + 0.05); v2.start(start); v2.stop(t1 + 0.05);
  }

  // SITTER countdown: drum roll + rising whoosh into a big golden chord. Swing HARD on the chord.
  _smashChance(t1, beat, path, near, list) {
    const ctx = this.ctx, now = ctx.currentTime;
    // (no separate first tok: straight into the rise)
    // accelerating drum roll
    let t = t1 - 1.1, gap = 0.16;
    while (t < t1 - 0.04) {
      if (t > now) this.tok(t, near, { freq: 700, gain: 0.25 + 0.6 * (1 - (t1 - t) / 1.1), decay: 0.05, noise: 0.9 }, list);
      t += gap; gap = Math.max(0.035, gap * 0.8);
    }
    // rising whoosh
    const rs = Math.max(now, t1 - 1.2);
    const src = this._src(list), f = ctx.createBiquadFilter(), g = ctx.createGain();
    f.type = 'bandpass'; f.Q.value = 2;
    f.frequency.setValueAtTime(400, rs); f.frequency.exponentialRampToValueAtTime(6000, t1);
    g.gain.setValueAtTime(0.0001, rs); g.gain.exponentialRampToValueAtTime(0.35, t1 - 0.01); g.gain.exponentialRampToValueAtTime(0.0001, t1 + 0.05);
    src.connect(f); f.connect(g); g.connect(near); src.start(rs, Math.random()); src.stop(t1 + 0.08);
    // the golden chord: SMASH NOW
    const ct = Math.max(t1, now);
    [523, 659, 784, 1047].forEach((fr, i) => this.note(ct, near, fr, i === 3 ? 0.5 : 0.45, 0.6, list, i === 3));
  }

  // INCOMING SMASH: a roaring jet: low rumble + fast rising noise. Danger.
  _smashFlight(start, t1, dest, list) {
    const ctx = this.ctx;
    const r = this._osc('sawtooth', list), rf = ctx.createBiquadFilter(), rg = ctx.createGain();
    r.frequency.setValueAtTime(55, start); r.frequency.exponentialRampToValueAtTime(110, t1);
    rf.type = 'lowpass'; rf.frequency.value = 400;
    rg.gain.setValueAtTime(0.0001, start); rg.gain.exponentialRampToValueAtTime(0.35, t1 - 0.02); rg.gain.exponentialRampToValueAtTime(0.0001, t1 + 0.05);
    r.connect(rf); rf.connect(rg); rg.connect(dest); r.start(start); r.stop(t1 + 0.08);
    const src = this._src(list), f = ctx.createBiquadFilter(), g = ctx.createGain();
    f.type = 'bandpass'; f.Q.value = 3;
    f.frequency.setValueAtTime(300, start); f.frequency.exponentialRampToValueAtTime(4000, t1);
    g.gain.setValueAtTime(0.0001, start); g.gain.exponentialRampToValueAtTime(0.3, t1 - 0.02); g.gain.exponentialRampToValueAtTime(0.0001, t1 + 0.05);
    src.connect(f); f.connect(g); g.connect(dest); src.start(start, Math.random()); src.stop(t1 + 0.08);
  }

  // Someone else's rally (group mode): a quiet distant hit from their direction.
  spectateHit(pan) {
    this.tok(this.ctx.currentTime, this._panner({ pan, dist: 3 }), { freq: 2200, gain: 0.8, decay: 0.06, noise: 0.5 });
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
  testBall(x, spin = 0, extra = {}) {
    const now = performance.now() + this.latency;
    const flight = extra.sitter ? 3300 : extra.smash ? 1000 : 2100;
    this.playIncoming({ hit: now + 100, arrive: now + 100 + flight, x, x0: 0, spin, sidespin: 0, strength: 0.5, ...extra });
  }

  stopIncoming() {
    for (const n of this.flight) { try { n.stop(); } catch { /* already stopped */ } }
    this.flight = [];
  }

  // After I hit: ball flies away and bounces on their side.
  playOutgoing(o) {
    const ctx = this.ctx, now = ctx.currentTime;
    const t0 = this.at(o.hit, false), t1 = this.at(o.arrive, false), T = t1 - t0;
    // Their right is my left (we face each other), and it's far away, so a smaller pan.
    const D = this.distance;
    const endPan = o.outPan != null ? o.outPan : -Sound.sidePan(o.x) * 0.6;
    const path = (u) => ({ pan: endPan * u, dist: 0.3 + (D - 0.3) * u });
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
    if (shot.smash) { this.smashHit(); return; }
    const ctx = this.ctx, t = ctx.currentTime;
    this.tok(t, this.master, { freq: 1700 + 900 * shot.strength, gain: 1.3, decay: 0.07, noise: 0.7 });
    if (Math.abs(shot.spin) > 0.15) {  // my spin: the same flick up / down my opponent hears
      const up = shot.spin > 0;
      const n = ctx.createBufferSource(); n.buffer = this.noise;
      const f = ctx.createBiquadFilter(); f.type = 'bandpass'; f.Q.value = 6;
      f.frequency.setValueAtTime(up ? 600 : 5000, t); f.frequency.exponentialRampToValueAtTime(up ? 5000 : 500, t + 0.16);
      const g = ctx.createGain(); g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(0.5, t + 0.01); g.gain.exponentialRampToValueAtTime(0.0001, t + 0.2);
      n.connect(f); f.connect(g); g.connect(this.master); n.start(t, Math.random()); n.stop(t + 0.22);
    }
    if (shot.grade === 'perfect') this._tone(1568, 1568, 0.12, 0.18, 'sine', 0.02);   // tiny "nice" sparkle
  }

  // THE SMASH: crack + bass boom + rising victory stinger. (Kept within normal game volume.)
  smashHit() {
    const ctx = this.ctx, t = ctx.currentTime;
    const n = ctx.createBufferSource(); n.buffer = this.noise;
    const nf = ctx.createBiquadFilter(); nf.type = 'highpass'; nf.frequency.value = 1500;
    const ng = ctx.createGain(); ng.gain.setValueAtTime(0.9, t); ng.gain.exponentialRampToValueAtTime(0.0001, t + 0.12);
    n.connect(nf); nf.connect(ng); ng.connect(this.master); n.start(t); n.stop(t + 0.14);
    this._tone(150, 38, 0.5, 1.0, 'sine');                                     // boom
    this.tok(t, this.master, { freq: 2600, gain: 1.2, decay: 0.08, noise: 1 }); // crack
    [[523, 0.08], [659, 0.14], [784, 0.2], [1047, 0.26]].forEach(([f, d]) => this._tone(f, f, 0.5, 0.22, 'triangle', d));
  }

  // Returned a smash: a short "whoa" stinger.
  retrieved() { this._tone(392, 784, 0.25, 0.35, 'triangle'); this._tone(784, 784, 0.3, 0.25, 'sine', 0.2); }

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
