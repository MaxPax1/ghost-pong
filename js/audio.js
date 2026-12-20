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

    // opponent's hit, far away: a woody knock, no clear pitch (so it never sounds like a cue note)
    if (t0 > now - 0.15) {
      if (b.sitter) this._popUp(Math.max(t0, now), this._panner(path(0)), list);
      else this.tok(Math.max(t0, now), this._panner(path(0)), { freq: b.smash ? 900 : 1300, gain: b.smash ? 1.8 : 1.3, decay: 0.05, noise: 1.2 }, list);
      if (b.smash) this.shatter(Math.max(t0, now), this._panner(path(0.1)), 0.8, list);
    }
    if (b.sitter) { this._sitterIncoming(b, t0, t1, path, list); return; }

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
    const level = 0.06 + 0.4 * aspin + 0.1 * (b.strength || 0);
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

    // Rising whistle: a steady glide upward that peaks exactly at the hit moment.
    const wh = ctx.createOscillator(); wh.type = 'sine';
    const wg = ctx.createGain();
    wh.frequency.setValueAtTime(260 * Math.pow(1200 / 260, Math.max(0, (start - t0) / T)), start);
    wh.frequency.exponentialRampToValueAtTime(1200, t1);
    wg.gain.setValueAtTime(0.0001, start);
    wg.gain.exponentialRampToValueAtTime(0.12, t1 - 0.01);
    wg.gain.exponentialRampToValueAtTime(0.0001, t1 + 0.04);
    wh.connect(wg); wg.connect(p);
    wh.start(start); wh.stop(t1 + 0.06);
    list.push(wh);

    if (b.smash) this._roar(start, t1, p, list);

    // Countdown:  TOK … tok … tok … PING!  -> swing on the PING. Up to 50 km/h it has one tempo
    // (speed only shortens the quiet flight before it); faster balls speed the count-in up too.
    // Notes rise; their pitch also tells the side.
    const beat = b.beat || 0.3;   // from game.js beatFor()
    const near = this._panner(path(0.97));
    const notes = Sound.cueNotes(b.x);
    const nd = Math.min(0.08, beat * 0.6);
    for (let k = 3; k >= 1; k--) {
      const t = t1 - k * beat;
      if (t <= now) continue;
      if (k === 3) this.tok(t, this._panner(path(0.75)), { freq: 1050, gain: 1.4, decay: Math.min(0.09, beat * 0.5), noise: 0.45 }, list);
      this.note(t, near, notes[3 - k], 0.3 + 0.1 * (3 - k), nd, list);
    }
    if (t1 > now - 0.02) this.note(Math.max(t1, now), near, notes[3], 1.0, 0.4, list, true); // bright: HIT NOW
  }

  // The ball pops up off a mis-hit: a low "boing" upward (stays well below the cue notes).
  _popUp(when, dest, list) {
    const ctx = this.ctx;
    const o = ctx.createOscillator(); o.type = 'sine';
    o.frequency.setValueAtTime(220, when); o.frequency.exponentialRampToValueAtTime(520, when + 0.22);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, when); g.gain.exponentialRampToValueAtTime(0.45, when + 0.015); g.gain.exponentialRampToValueAtTime(0.0001, when + 0.3);
    o.connect(g); g.connect(dest); o.start(when); o.stop(when + 0.32);
    list?.push(o);
    this.tok(when, dest, { freq: 700, gain: 0.9, decay: 0.06, noise: 1.2 }, list);
  }

  // SMASH CHANCE: the ball floats up slowly. Same count-in TEMPO as always, but the three
  // beats are deep drum hits climbing C-E-G with a rising whoosh under them, and the PING is
  // a big golden C-major chord. Its top note (C6) is heard only once: on the chord.
  _sitterIncoming(b, t0, t1, path, list) {
    const ctx = this.ctx, now = ctx.currentTime;
    const p = this._panner(path(0));
    const start = Math.max(t0, now);
    const beat = b.beat || 0.3, near = this._panner(path(0.97));
    for (let i = 1; i <= 8; i++) { const u = i / 8, t = t0 + u * (t1 - t0); if (t > start) this._pos(p, path(u), t, true); }
    // lazy floating hum
    const h = ctx.createOscillator(); h.type = 'triangle';
    h.frequency.setValueAtTime(196, start); h.frequency.linearRampToValueAtTime(262, t1);
    const v = ctx.createOscillator(); v.frequency.value = 4; const vg = ctx.createGain(); vg.gain.value = 8;
    v.connect(vg); vg.connect(h.frequency);
    const hg = ctx.createGain();
    const hEnd = Math.max(start + 0.1, t1 - 3 * beat);
    hg.gain.setValueAtTime(0.0001, start); hg.gain.linearRampToValueAtTime(0.06, Math.min(start + 0.4, (start + hEnd) / 2)); hg.gain.linearRampToValueAtTime(0.0001, hEnd);
    h.connect(hg); hg.connect(p); h.start(start); h.stop(t1); v.start(start); v.stop(t1);
    list.push(h, v);
    // rising whoosh across the count-in
    const rs = Math.max(now, t1 - 3 * beat - 0.1);
    const src = ctx.createBufferSource(); src.buffer = this.noise; src.loop = true;
    const f = ctx.createBiquadFilter(); f.type = 'bandpass'; f.Q.value = 2;
    f.frequency.setValueAtTime(300, rs); f.frequency.exponentialRampToValueAtTime(5000, t1);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, rs); g.gain.exponentialRampToValueAtTime(0.3, t1 - 0.01); g.gain.exponentialRampToValueAtTime(0.0001, t1 + 0.05);
    src.connect(f); f.connect(g); g.connect(near); src.start(rs, Math.random()); src.stop(t1 + 0.08);
    list.push(src);
    // three deep drum beats climbing C5 E5 G5, then the chord
    [523, 659, 784].forEach((fr, i) => {
      const t = t1 - (3 - i) * beat;
      if (t <= now) return;
      this.tok(t, near, { freq: 160 + 40 * i, gain: 1.4, decay: 0.12, noise: 0.6 }, list);
      this.note(t, near, fr, 0.3 + 0.1 * i, 0.12, list);
    });
    const ct = Math.max(t1, now);
    [523, 659, 784, 1047].forEach((fr, i) => this.note(ct, near, fr, i === 3 ? 0.55 : 0.4, 0.6, list, i === 3));
  }

  // INCOMING SMASH: a low roar under the normal count-in. Danger.
  _roar(start, t1, dest, list) {
    const ctx = this.ctx;
    const r = ctx.createOscillator(); r.type = 'sawtooth';
    r.frequency.setValueAtTime(55, start); r.frequency.exponentialRampToValueAtTime(110, t1);
    const rf = ctx.createBiquadFilter(); rf.type = 'lowpass'; rf.frequency.value = 380;
    const rg = ctx.createGain();
    rg.gain.setValueAtTime(0.0001, start); rg.gain.exponentialRampToValueAtTime(0.3, t1 - 0.02); rg.gain.exponentialRampToValueAtTime(0.0001, t1 + 0.05);
    r.connect(rf); rf.connect(rg); rg.connect(dest); r.start(start); r.stop(t1 + 0.08);
    list.push(r);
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
    const kmh = extra.speed || (extra.smash ? 140 : 25);
    const beat = kmh <= 50 ? 0.3 : Math.max(0.1, 0.3 * 50 / kmh);
    const flight = Math.round(Math.max(120, kmh >= 50 ? 0 : 1000 * (50 - kmh) / 35) + 3 * beat * 1000);
    this.playIncoming({ hit: now + 100, arrive: now + 100 + flight, x, x0: 0, spin, sidespin: 0, strength: 0.5, beat, ...extra, speed: kmh });
  }

  // ---- coach voice (pre-made mp3s in /voice) ----
  async loadVoice(ids) {
    this.voices = this.voices || {};
    await Promise.all(ids.filter((id) => !this.voices[id]).map(async (id) => {
      try {
        const buf = await (await fetch(`voice/${id}.mp3`)).arrayBuffer();
        this.voices[id] = await this.ctx.decodeAudioData(buf);
      } catch (e) { console.warn('voice', id, e); }
    }));
  }

  // Plays a line; resolves when it has finished (or right away if it is missing).
  say(id) {
    this.hush();
    const buf = this.voices?.[id];
    if (!buf || !this.ctx) return Promise.resolve();
    const src = this.ctx.createBufferSource(); src.buffer = buf;
    const g = this.ctx.createGain(); g.gain.value = 1.4;
    src.connect(g); g.connect(this.master); src.start();
    this.voiceSrc = src;
    return new Promise((res) => { src.onended = () => { if (this.voiceSrc === src) this.voiceSrc = null; res(); }; });
  }

  hush() { try { this.voiceSrc?.stop(); } catch { /* done */ } this.voiceSrc = null; }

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

  // My own paddle hit, right here. It tells you how you hit:
  //   perfect = crisp bright crack · good = normal tok · just made it = dull thud + the ball popping up
  //   smash = crack + bass boom
  myHit(shot) {
    const ctx = this.ctx, t = ctx.currentTime;
    if (shot.smash) { this.smashHit(); return; }
    if (shot.sitter) { this.tok(t, this.master, { freq: 650, gain: 1.2, decay: 0.09, noise: 1.4 }); this._popUp(t + 0.05, this.master); return; }
    if (shot.grade === 'perfect') {
      this.tok(t, this.master, { freq: 3000, gain: 1.4, decay: 0.05, noise: 1 });
      this._tone(2093, 2093, 0.12, 0.12, 'sine', 0.03);
    } else this.tok(t, this.master, { freq: 1900, gain: 1.3, decay: 0.07, noise: 0.7 });
    if (Math.abs(shot.spin) > 0.15) {
      const n = ctx.createBufferSource(); n.buffer = this.noise;
      const f = ctx.createBiquadFilter(); f.type = 'bandpass'; f.Q.value = 3;
      f.frequency.setValueAtTime(shot.spin > 0 ? 1500 : 5000, t);
      f.frequency.exponentialRampToValueAtTime(shot.spin > 0 ? 5000 : 1200, t + 0.12);
      const g = ctx.createGain(); g.gain.setValueAtTime(0.5, t); g.gain.exponentialRampToValueAtTime(0.0001, t + 0.14);
      n.connect(f); f.connect(g); g.connect(this.master); n.start(t); n.stop(t + 0.15);
    }
  }

  smashHit() {
    const ctx = this.ctx, t = ctx.currentTime;
    const n = ctx.createBufferSource(); n.buffer = this.noise;
    const nf = ctx.createBiquadFilter(); nf.type = 'highpass'; nf.frequency.value = 1500;
    const ng = ctx.createGain(); ng.gain.setValueAtTime(0.9, t); ng.gain.exponentialRampToValueAtTime(0.0001, t + 0.12);
    n.connect(nf); nf.connect(ng); ng.connect(this.master); n.start(t); n.stop(t + 0.14);
    this.tok(t, this.master, { freq: 2600, gain: 1.3, decay: 0.08, noise: 1 });
    this._tone(150, 40, 0.5, 1.0, 'sine');
    this.shatter(t, this.master, 1);
  }

  // Glass shattering: a sharp crack, then a spray of tiny shards tinkling down.
  shatter(when, dest, gain = 1, list) {
    const ctx = this.ctx;
    when = Math.max(when, ctx.currentTime);
    const n = ctx.createBufferSource(); n.buffer = this.noise;
    const nf = ctx.createBiquadFilter(); nf.type = 'highpass'; nf.frequency.value = 2500;
    const ng = ctx.createGain();
    ng.gain.setValueAtTime(0.0001, when); ng.gain.exponentialRampToValueAtTime(1.1 * gain, when + 0.003);
    ng.gain.exponentialRampToValueAtTime(0.15 * gain, when + 0.06); ng.gain.exponentialRampToValueAtTime(0.0001, when + 0.7);
    n.connect(nf); nf.connect(ng); ng.connect(dest); n.start(when, Math.random()); n.stop(when + 0.75);
    list?.push(n);
    for (let i = 0; i < 32; i++) {
      const r = Math.random(), t = when + 0.008 + r * r * 0.6;
      const o = ctx.createOscillator(); o.type = 'sine'; o.frequency.value = 2400 + Math.random() * 7000;
      const g = ctx.createGain(), d = 0.03 + Math.random() * 0.12, a = (0.06 + 0.22 * Math.random()) * gain * (1 - 0.7 * r);
      g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(a, t + 0.002); g.gain.exponentialRampToValueAtTime(0.0001, t + d);
      o.connect(g); g.connect(dest); o.start(t); o.stop(t + d + 0.02);
      list?.push(o);
    }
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
