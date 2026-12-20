// The table, seen from above: you at the bottom, everyone else across. Shows the ball in
// flight (side, speed, pop-ups and smashes), the count-in rings where it will land, and an
// icon for every hit. Used live in the game and to replay points in the game review.
import { othersLeftToRight, BEAT, GRADE_ICON } from './game.js';

const COL = {
  bg: '#0b0f14', table: '#123a5e', line: 'rgba(223,231,239,.75)', seat: '#2a333e', me: '#ff7a1a',
  ball: '#ffffff', sitter: '#ffd34d', smash: '#ff4d4d', good: '#6bff9e', dim: '#7b8794', text: '#e8edf2',
};

export class TableView {
  constructor(canvas) {
    this.c = canvas; this.g = canvas.getContext('2d');
    this.seats = []; this.ball = null; this.bursts = []; this.speed = null; this.center = null;
  }

  // names: player names by index, me: my index, alive: bools
  setPlayers(names, me, alive = names.map(() => true)) {
    this.names = names; this.me = me; this.alive = alive; this.n = names.length;
  }

  _layout() {
    const dpr = window.devicePixelRatio || 1;
    const w = this.c.clientWidth || 300, h = this.c.clientHeight || 300;
    if (this.c.width !== Math.round(w * dpr) || this.c.height !== Math.round(h * dpr)) {
      this.c.width = Math.round(w * dpr); this.c.height = Math.round(h * dpr);
    }
    this.g.setTransform(dpr, 0, 0, dpr, 0, 0);
    this.w = w; this.h = h;
    const tw = Math.min(w * 0.6, h * 0.48), th = h * 0.58;
    this.T = { x: (w - tw) / 2, y: h * 0.2, w: tw, h: th };
    // seats: me bottom centre; the others from left to right along the top
    const pos = {};
    pos[this.me] = { x: w / 2, y: this.T.y + th + h * 0.1 };
    const others = othersLeftToRight(this.me, this.n);
    const k = others.length;
    others.forEach((p, i) => {
      if (k === 1) { pos[p] = { x: w / 2, y: this.T.y - h * 0.1 }; return; }
      const ang = Math.PI - 0.25 - (Math.PI - 0.5) * (i / (k - 1));   // left → right over the top
      pos[p] = { x: w / 2 + Math.cos(ang) * w * 0.4, y: this.T.y + th * 0.35 - Math.sin(ang) * h * 0.3 };
    });
    this.pos = pos;
  }

  // Where a ball to `to` lands. x is from the receiver's view (-1 left … +1 right).
  _land(to, x) {
    const p = this.pos[to];
    if (to === this.me) return { x: p.x + x * this.T.w * 0.38, y: this.T.y + this.T.h * 0.86 };
    if (this.n === 2) return { x: p.x - x * this.T.w * 0.38, y: this.T.y + this.T.h * 0.14 };
    const c = { x: this.w / 2, y: this.T.y + this.T.h / 2 };
    return { x: c.x + (p.x - c.x) * 0.62, y: c.y + (p.y - c.y) * 0.62 };
  }
  _from(from) {
    const p = this.pos[from];
    if (from === this.me) return { x: p.x, y: this.T.y + this.T.h + 6 };
    if (this.n === 2) return { x: p.x, y: this.T.y - 6 };
    const c = { x: this.w / 2, y: this.T.y + this.T.h / 2 };
    return { x: c.x + (p.x - c.x) * 0.8, y: c.y + (p.y - c.y) * 0.8 };
  }

  burst(seat, icon, color, now = performance.now()) { this.bursts.push({ seat, icon, color, t: now }); }

  draw(now = performance.now()) {
    if (!this.names) return;
    this._layout();
    const g = this.g, T = this.T;
    g.clearRect(0, 0, this.w, this.h);
    // table
    g.fillStyle = COL.table; rr(g, T.x, T.y, T.w, T.h, 10); g.fill();
    g.strokeStyle = COL.line; g.lineWidth = 2; rr(g, T.x, T.y, T.w, T.h, 10); g.stroke();
    g.lineWidth = 1; g.beginPath(); g.moveTo(T.x + T.w / 2, T.y); g.lineTo(T.x + T.w / 2, T.y + T.h); g.stroke();
    g.lineWidth = 4; g.beginPath(); g.moveTo(T.x - 8, T.y + T.h / 2); g.lineTo(T.x + T.w + 8, T.y + T.h / 2); g.stroke();

    // speed in the middle of the table
    const b = this.ball;
    const label = this.center || (b ? (b.sitter ? '💥' : String(Math.round(b.speed || 0))) : this.speed != null ? String(this.speed) : '');
    if (label) {
      g.textAlign = 'center'; g.textBaseline = 'middle';
      g.fillStyle = b?.smash ? COL.smash : b?.sitter ? COL.sitter : 'rgba(232,237,242,.9)';
      g.font = `900 ${Math.round(T.w * 0.24)}px -apple-system, Segoe UI, sans-serif`;
      g.fillText(label, T.x + T.w / 2, T.y + T.h * 0.3);
      if (!this.center && b && !b.sitter) {
        g.font = `800 ${Math.round(T.w * 0.07)}px -apple-system, Segoe UI, sans-serif`; g.fillStyle = COL.dim;
        g.fillText('SPEED', T.x + T.w / 2, T.y + T.h * 0.3 + T.w * 0.16);
      }
    }

    // seats
    for (let i = 0; i < this.n; i++) {
      const p = this.pos[i];
      const meSeat = i === this.me, out = this.alive && !this.alive[i];
      g.globalAlpha = out ? 0.3 : 1;
      g.fillStyle = meSeat ? COL.me : COL.seat;
      g.beginPath(); g.arc(p.x, p.y, 14, 0, Math.PI * 2); g.fill();
      if (b && b.to === i && !b.done) { g.strokeStyle = b.sitter ? COL.sitter : b.smash ? COL.smash : COL.me; g.lineWidth = 3; g.beginPath(); g.arc(p.x, p.y, 19, 0, Math.PI * 2); g.stroke(); }
      g.fillStyle = COL.text; g.font = '800 12px -apple-system, Segoe UI, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'top';
      g.fillText(meSeat ? 'YOU' : String(this.names[i]).slice(0, 10).toUpperCase(), p.x, p.y + 18);
      // the score (1v1), lives (group) or streak (training), big next to the seat
      const v = this.vals?.[i];
      if (v != null && v !== '') {
        const big = this.n === 2;
        g.font = `900 ${big ? Math.round(Math.min(this.w * 0.13, 56)) : 15}px -apple-system, Segoe UI, sans-serif`;
        g.fillStyle = big ? COL.text : '#ff6b8a';
        g.textBaseline = 'middle';
        if (big) { g.textAlign = 'right'; g.fillText(String(v), p.x - 34, p.y); }
        else { g.textAlign = 'center'; g.fillText(String(v), p.x, p.y + 40); }
      }
      if (this.server === i) { g.fillStyle = COL.me; g.beginPath(); g.arc(p.x + 26, p.y, 5, 0, Math.PI * 2); g.fill(); }
      g.globalAlpha = 1;
    }

    // the ball
    if (b && b.hit != null) {
      const u = (now - b.hit) / Math.max(1, b.arrive - b.hit);
      const A = this._from(b.from), B = this._land(b.to, b.x || 0);
      const color = b.smash ? COL.smash : b.sitter ? COL.sitter : COL.ball;
      // count-in rings at the landing spot: 3 beats + the hit moment (same tempo as the sound)
      const tIn = (b.arrive - now) / 1000;
      if (b.to === this.me && !this.noRings) {
        if (tIn <= 3 * BEAT + 0.15 && tIn > -0.3) {
          const beatsLeft = Math.ceil(tIn / BEAT - 1e-6);
          const frac = 1 - ((tIn / BEAT) - Math.floor(tIn / BEAT));
          g.strokeStyle = color; g.lineWidth = 3;
          g.globalAlpha = 0.85; g.beginPath(); g.arc(B.x, B.y, 26 - 4 * Math.max(0, Math.min(3, 3 - beatsLeft)), 0, Math.PI * 2); g.stroke();
          g.globalAlpha = Math.max(0, 1 - frac) * 0.7; g.beginPath(); g.arc(B.x, B.y, 26 + 18 * frac, 0, Math.PI * 2); g.stroke();
          g.globalAlpha = 1;
          if (tIn <= 0.06 && tIn > -0.25) { g.fillStyle = color; g.globalAlpha = 0.5; g.beginPath(); g.arc(B.x, B.y, 30, 0, Math.PI * 2); g.fill(); g.globalAlpha = 1; }
        }
      }
      if (u >= 0 && u <= 1.15) {
        const uu = Math.min(1, u);
        const x = A.x + (B.x - A.x) * uu, y = A.y + (B.y - A.y) * uu;
        const lift = (b.sitter ? 2.2 : b.smash ? 0.4 : 1) * Math.sin(Math.PI * Math.min(1, uu));
        // trail
        for (let k = 1; k <= 6; k++) {
          const v = Math.max(0, uu - k * 0.025);
          g.globalAlpha = 0.12 * (7 - k) / 6 * (b.smash ? 2 : 1);
          g.fillStyle = color; g.beginPath(); g.arc(A.x + (B.x - A.x) * v, A.y + (B.y - A.y) * v, 5, 0, Math.PI * 2); g.fill();
        }
        g.globalAlpha = 0.35; g.fillStyle = '#000';
        g.beginPath(); g.ellipse(x, y + 4, 6, 3, 0, 0, Math.PI * 2); g.fill();
        g.globalAlpha = 1; g.fillStyle = color;
        g.beginPath(); g.arc(x, y - 18 * lift, 6 + 4 * lift, 0, Math.PI * 2); g.fill();
      }
    }

    // hit icons
    this.bursts = this.bursts.filter((z) => now - z.t < 1300);
    for (const z of this.bursts) {
      const p = this.pos[z.seat]; if (!p) continue;
      const k = (now - z.t) / 1300;
      g.globalAlpha = 1 - k; g.fillStyle = z.color;
      g.font = `900 ${Math.round(30 + 14 * Math.min(1, k * 4))}px -apple-system, Segoe UI, sans-serif`;
      g.textAlign = 'center'; g.textBaseline = 'middle';
      g.fillText(z.icon, p.x + (p.x > this.w / 2 + 5 ? -38 : p.x < this.w / 2 - 5 ? 38 : 40), p.y - 6 - 22 * k);
      g.globalAlpha = 1;
    }
  }
}

export function shotIcon(shot) {
  if (shot.smash) return ['💥', COL.smash];
  if (shot.sitter) return ['↥', COL.sitter];
  if (shot.serve) return ['●', COL.text];
  return [GRADE_ICON[shot.grade] || '✓', shot.grade === 'perfect' ? COL.sitter : COL.good];
}

function rr(g, x, y, w, h, r) {
  g.beginPath(); g.moveTo(x + r, y); g.arcTo(x + w, y, x + w, y + h, r); g.arcTo(x + w, y + h, x, y + h, r);
  g.arcTo(x, y + h, x, y, r); g.arcTo(x, y, x + w, y, r); g.closePath();
}

// Timing bar for a fail card: green window, where you swung, early ← → late.
export function timingBarHTML(dt, hw) {
  if (dt == null || !hw) return '';
  const range = hw * 2.2;
  const pos = Math.max(0, Math.min(100, 50 + (dt / range) * 50));
  const win = (hw / range) * 50;
  return `<div class="tbar"><div class="tzone" style="left:${50 - win}%;width:${2 * win}%"></div><div class="tmid"></div>
    <div class="tmark" style="left:${pos}%"></div></div><div class="tlbl"><span>early</span><span>${dt > 0 ? '+' : ''}${Math.round(dt)} ms</span><span>late</span></div>`;
}
