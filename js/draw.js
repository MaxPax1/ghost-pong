// Animated drawings for calibration, seen through YOUR eyes: your hand holding the phone like a
// paddle, the table in front of you, and the swing it should do (backswing → hit → follow-through).
// Faint "ghost" hands show where the swing starts and ends.

const SKIN = '#e8b48f', SKIN_D = '#c98f68', PHONE = '#1d2530', EDGE = '#ff7a1a';
let uid = 0;

// One hand holding a phone, grip point at (0,0), phone pointing up. armDir: forearm angle.
function handPhone(id, { armDir = 28, back = true } = {}) {
  return `<g id="${id}">
    <g transform="rotate(${armDir})"><rect x="-15" y="18" width="30" height="170" rx="15" fill="${SKIN_D}"/><rect x="-13" y="18" width="24" height="170" rx="12" fill="${SKIN}"/></g>
    <rect x="-17" y="-102" width="34" height="122" rx="8" fill="${PHONE}" stroke="${EDGE}" stroke-width="3"/>
    ${back ? `<rect x="-11" y="-95" width="15" height="15" rx="4" fill="#2d3946"/><circle cx="-6.5" cy="-90.5" r="3" fill="#0e1318"/><circle cx="-0.5" cy="-84.5" r="3" fill="#0e1318"/>`
      : `<rect x="-13" y="-96" width="26" height="100" rx="4" fill="#24303d"/>`}
    <rect x="-24" y="-10" width="48" height="44" rx="16" fill="${SKIN}" stroke="${SKIN_D}" stroke-width="2"/>
    <path d="M-20 3 Q0 7 20 3 M-21 14 Q0 18 21 14 M-20 25 Q0 29 20 25" stroke="${SKIN_D}" stroke-width="2" fill="none" stroke-linecap="round"/>
    <rect x="-7" y="-44" width="14" height="40" rx="7" fill="${SKIN}" stroke="${SKIN_D}" stroke-width="2"/>
    <rect x="-4" y="-41" width="8" height="9" rx="3" fill="#f3cfb4"/>
  </g>`;
}

function table() {
  return `<path d="M58 22 L182 22 L222 112 L18 112 Z" fill="#123a5e" stroke="#dfe7ef" stroke-width="2.5" stroke-linejoin="round"/>
    <path d="M120 22 L120 112" stroke="#dfe7ef" stroke-width="1" opacity=".55"/>
    <path d="M44 54 L196 54" stroke="#dfe7ef" stroke-width="4"/>`;
}

// Hold it like a paddle.
export function gripArt() {
  const id = 'g' + (++uid);
  return `<svg viewBox="0 0 240 240" class="art-svg" aria-label="Hold the bottom of the phone like a paddle handle">
  <defs>${handPhone(id + 'h', { armDir: 14, back: false })}</defs>
  <style>
    .${id}-pad { animation: ${id}-a 3.4s ease-in-out infinite; }
    .${id}-ph { animation: ${id}-b 3.4s ease-in-out infinite; transform-box: view-box; transform-origin: 120px 150px; }
    @keyframes ${id}-a { 0%,25% { opacity: .9 } 50%,100% { opacity: 0 } }
    @keyframes ${id}-b { 0%,25% { opacity: 0; transform: scale(.96) } 50%,85% { opacity: 1; transform: scale(1) } 100% { opacity: 1; transform: rotate(-4deg) } }
  </style>
  <g class="${id}-pad" transform="translate(120 150) scale(1.25)">
    <ellipse cx="0" cy="-62" rx="48" ry="52" fill="#c0392b"/><rect x="-10" y="-14" width="20" height="60" rx="7" fill="#8e5a2b"/>
  </g>
  <g class="${id}-ph"><use href="#${id}h" transform="translate(120 150) scale(1.25)"/></g>
  <g font-size="13" font-weight="800" fill="#9aa7b4">
    <text x="190" y="84">screen</text><text x="190" y="99">= face</text>
    <text x="178" y="210">bottom</text><text x="178" y="225">= handle</text>
  </g>
  <path d="M186 88 L146 92" stroke="#9aa7b4" stroke-width="2"/>
  <path d="M174 212 L152 196" stroke="#9aa7b4" stroke-width="2"/>
</svg>`;
}

// The swing, through your eyes. opts: stroke 'fh'|'bh', hand 'R'|'L', kind: flat|top|back|aimL|aimR|hard|soft
export function swingArt({ stroke = 'fh', hand = 'R', kind = 'flat' } = {}) {
  const id = 's' + (++uid);
  const dur = kind === 'hard' ? 1.0 : kind === 'soft' ? 2.8 : 1.8;
  const fh = stroke === 'fh';
  // grip positions [x, y, rotation, scale]: start (backswing), contact, finish
  let A = fh ? [168, 212, 34, 1] : [86, 212, -38, 1];
  const B = fh ? [126, 158, 0, 0.82] : [116, 158, 0, 0.82];
  let Cc = fh ? [70, 128, -38, 0.74] : [178, 128, 36, 0.74];
  if (kind === 'top') { A = [A[0], A[1] + 18, A[2], A[3]]; Cc = [Cc[0], Cc[1] - 34, Cc[2], Cc[3]]; }
  if (kind === 'back') { A = [A[0], A[1] - 36, A[2], A[3]]; Cc = [Cc[0], Cc[1] + 44, Cc[2], Cc[3]]; }
  const B2 = kind === 'aimL' ? [B[0], B[1], -26, B[3]] : kind === 'aimR' ? [B[0], B[1], 26, B[3]] : B;
  const tf = ([x, y, r, s]) => `translate(${x}px, ${y}px) rotate(${r}deg) scale(${s})`;
  const tfa = ([x, y, r, s]) => `translate(${x} ${y}) rotate(${r}) scale(${s})`;
  const face = ([x, y, r, s]) => [x + Math.sin(r * Math.PI / 180) * 52 * s, y - Math.cos(r * Math.PI / 180) * 52 * s];
  const pa = face(A), pb = face(B2), pc = face(Cc);
  // a curve through the three face positions
  const ctrl = [2 * pb[0] - (pa[0] + pc[0]) / 2, 2 * pb[1] - (pa[1] + pc[1]) / 2];
  const out = kind === 'aimL' ? [62, 40] : kind === 'aimR' ? [178, 40] : [120, 36];
  const chip = { top: '↗ BRUSH UP', back: '↘ CHOP DOWN', aimL: '↖ TIP LEFT', aimR: '↗ TIP RIGHT', hard: '💥 HARD', soft: '🪶 SOFT' }[kind];
  const flip = hand === 'L' ? 'transform="translate(240 0) scale(-1 1)"' : '';
  return `<svg viewBox="0 0 240 240" class="art-svg" aria-label="${fh ? 'Forehand' : 'Backhand'} swing">
  <defs>
    ${handPhone(id + 'h', { armDir: fh ? 28 : -10 })}
    <marker id="${id}-ar" viewBox="0 0 10 10" refX="6" refY="5" markerWidth="7" markerHeight="7" orient="auto"><path d="M0 0 L10 5 L0 10 z" fill="${EDGE}"/></marker>
  </defs>
  <style>
    .${id}-hand { transform-box: view-box; transform-origin: 0 0; animation: ${id}-sw ${dur}s cubic-bezier(.45,0,.35,1) infinite; }
    @keyframes ${id}-sw {
      0%, 28% { transform: ${tf(A)} } 52% { transform: ${tf(B2)} }
      68%, 84% { transform: ${tf(Cc)} } 100% { transform: ${tf(A)} } }
    .${id}-ball { transform-box: view-box; transform-origin: 0 0; animation: ${id}-b ${dur}s linear infinite; }
    @keyframes ${id}-b {
      0% { transform: translate(120px, 30px) scale(.35); opacity: 0 } 12% { opacity: 1 }
      52% { transform: translate(${pb[0]}px, ${pb[1]}px) scale(1); opacity: 1 }
      72% { transform: translate(${out[0]}px, ${out[1]}px) scale(.35); opacity: 1 } 74%, 100% { opacity: 0 } }
    .${id}-hit { transform-box: view-box; transform-origin: ${pb[0]}px ${pb[1]}px; animation: ${id}-h ${dur}s linear infinite; }
    @keyframes ${id}-h { 0%, 50% { opacity: 0; transform: scale(.4) } 53% { opacity: 1; transform: scale(1) } 64%, 100% { opacity: 0; transform: scale(1.7) } }
  </style>
  ${table()}
  <g ${flip}>
    <use href="#${id}h" transform="${tfa(A)}" opacity=".16"/>
    <use href="#${id}h" transform="${tfa(Cc)}" opacity=".16"/>
    <path d="M${pa[0].toFixed(1)} ${pa[1].toFixed(1)} Q${ctrl[0].toFixed(1)} ${ctrl[1].toFixed(1)} ${pc[0].toFixed(1)} ${pc[1].toFixed(1)}"
      fill="none" stroke="${EDGE}" stroke-width="3" stroke-dasharray="7 6" opacity=".8" marker-end="url(#${id}-ar)"/>
    <g class="${id}-hand"><use href="#${id}h"/></g>
    <circle class="${id}-hit" cx="${pb[0]}" cy="${pb[1]}" r="20" fill="none" stroke="#6bff9e" stroke-width="4"/>
    <g class="${id}-ball"><circle cx="0" cy="0" r="9" fill="#fff" stroke="#c9d2db" stroke-width="1.5"/></g>
  </g>
  ${chip ? `<g><rect x="8" y="200" width="${chip.length * 8.6 + 14}" height="30" rx="15" fill="#151b23" stroke="#2a333e"/><text x="${15 + chip.length * 4.3}" y="220" fill="#e8edf2" font-size="14" font-weight="900" text-anchor="middle">${chip}</text></g>` : ''}
</svg>`;
}

export function bigTick(ok = true) {
  return `<svg viewBox="0 0 240 240" class="art-svg"><circle cx="120" cy="118" r="80" fill="none" stroke="${ok ? '#6bff9e' : '#ff6b6b'}" stroke-width="10"/>
  ${ok ? '<path d="M80 121 L108 148 L162 92" fill="none" stroke="#6bff9e" stroke-width="14" stroke-linecap="round" stroke-linejoin="round"/>'
    : '<path d="M88 86 L152 150 M152 86 L88 150" stroke="#ff6b6b" stroke-width="14" stroke-linecap="round"/>'}</svg>`;
}
