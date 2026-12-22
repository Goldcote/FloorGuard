// Vector figures for the FloorGuard design paper.
// Every figure is an SVG string drawn on the dark "vault" panel, so the same
// artwork serves the PDF (inline) and the Word file (rendered to PNG).

export const C = {
  bg: '#0A1014',
  panel: '#0F1A1F',
  panel2: '#13222A',
  line: '#203039',
  grid: '#15232B',
  text: '#E8F0F0',
  muted: '#9DB2B7',
  dim: '#7D9299',
  mint: '#3DE8B4',
  mintDim: '#1F7F66',
  gold: '#F5B94A',
  coral: '#FF7A6B',
  violet: '#8B7BFF',
};

const F = `font-family="Space Grotesk, sans-serif"`;
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

function frame(w, h, body, { grid = true } = {}) {
  const g = grid
    ? `<defs><pattern id="g" width="40" height="40" patternUnits="userSpaceOnUse"><path d="M40 0H0V40" fill="none" stroke="${C.grid}" stroke-width="1"/></pattern>
       <radialGradient id="glow" cx="80%" cy="0%" r="90%"><stop offset="0" stop-color="${C.mint}" stop-opacity=".10"/><stop offset="1" stop-color="${C.mint}" stop-opacity="0"/></radialGradient></defs>
       <rect width="${w}" height="${h}" fill="url(#g)"/><rect width="${w}" height="${h}" fill="url(#glow)"/>`
    : '';
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w} ${h}" width="${w}" height="${h}" ${F}>
  <rect width="${w}" height="${h}" rx="22" fill="${C.bg}"/>
  <g clip-path="url(#clip)"><clipPath id="clip"><rect width="${w}" height="${h}" rx="22"/></clipPath>${g}</g>
  <defs>
    <marker id="ah" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0 0L10 5L0 10z" fill="${C.mint}"/></marker>
    <marker id="ahm" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0 0L10 5L0 10z" fill="${C.muted}"/></marker>
    <marker id="ahg" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0 0L10 5L0 10z" fill="${C.gold}"/></marker>
    <filter id="soft" x="-50%" y="-50%" width="200%" height="200%"><feGaussianBlur stdDeviation="6"/></filter>
  </defs>
  ${body}
</svg>`;
}

// On GitHub a figure is about 800 pixels wide, two thirds of its drawn size: nothing is set smaller than 15.
const t = (x, y, s, { size = 16, fill = C.text, weight = 500, anchor = 'start', ls = 0, op = 1 } = {}) =>
  `<text x="${x}" y="${y}" font-size="${Math.max(15, size)}" fill="${fill}" font-weight="${weight}" text-anchor="${anchor}" letter-spacing="${ls}" opacity="${op}">${esc(s)}</text>`;
const label = (x, y, s, o = {}) => t(x, y, s.toUpperCase(), { size: 15, fill: C.muted, weight: 600, ls: 1.6, ...o });
const box = (x, y, w, h, { fill = C.panel, stroke = C.line, r = 14, sw = 1.5, dash = '' } = {}) =>
  `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${r}" fill="${fill}" stroke="${stroke}" stroke-width="${sw}" ${dash ? `stroke-dasharray="${dash}"` : ''}/>`;

// Deterministic 5x5 mirrored pixel avatar, like the app's demo tokens.
export function pixelTile(seed, x, y, size, { color = C.mint, bg = C.panel2, stroke = C.line, r = 8 } = {}) {
  let s = seed * 9301 + 49297;
  const rnd = () => ((s = (s * 9301 + 49297) % 233280) / 233280);
  const cell = size / 7;
  let out = `<rect x="${x}" y="${y}" width="${size}" height="${size}" rx="${r}" fill="${bg}" stroke="${stroke}" stroke-width="1.5"/>`;
  for (let row = 0; row < 5; row++)
    for (let col = 0; col < 3; col++)
      if (rnd() > 0.45) {
        for (const c of col === 2 ? [2] : [col, 4 - col])
          out += `<rect x="${(x + cell * (c + 1)).toFixed(1)}" y="${(y + cell * (row + 1)).toFixed(1)}" width="${cell.toFixed(1)}" height="${cell.toFixed(1)}" fill="${color}"/>`;
      }
  return out;
}

export function shield(cx, cy, s, { fill = 'none', stroke = C.mint, sw = 3 } = {}) {
  const k = s / 100;
  return `<g transform="translate(${cx - 50 * k} ${cy - 55 * k}) scale(${k})"><path d="M50 4 L92 20 V52 C92 80 72 98 50 106 C28 98 8 80 8 52 V20 Z" fill="${fill}" stroke="${stroke}" stroke-width="${sw / k}" stroke-linejoin="round"/>
  <path d="M30 70 L50 34 L70 70 Z" fill="none" stroke="${stroke}" stroke-width="${sw / k}" stroke-linejoin="round"/><path d="M22 70 H78" stroke="${stroke}" stroke-width="${sw / k}" stroke-linecap="round"/></g>`;
}

/* ---------- Figure: why now ---------- */
export function figContext() {
  const W = 1200, H = 600;
  let b = '';
  b += label(48, 58, 'Blur · monthly trading volume');
  const base = 470, top = 130, hBig = base - top;
  b += `<line x1="60" y1="${base}" x2="440" y2="${base}" stroke="${C.line}" stroke-width="2"/>`;
  b += `<rect x="90" y="${top}" width="120" height="${hBig}" rx="6" fill="url(#bar1)"/>`;
  b += `<defs><linearGradient id="bar1" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${C.violet}"/><stop offset="1" stop-color="${C.violet}" stop-opacity=".25"/></linearGradient></defs>`;
  b += t(150, top - 16, '$1.43B', { size: 28, weight: 700, anchor: 'middle' });
  const hSmall = Math.max(2, (hBig * 7) / 1430);
  b += `<rect x="290" y="${base - hSmall}" width="120" height="${hSmall}" fill="${C.coral}"/>`;
  b += t(350, base - 22, '<$7M', { size: 28, weight: 700, anchor: 'middle', fill: C.coral });
  b += t(150, base + 30, 'March 2023', { size: 15, fill: C.muted, anchor: 'middle' });
  b += t(350, base + 30, 'March 2026', { size: 15, fill: C.muted, anchor: 'middle' });
  b += t(350, 250, '−99.5%', { size: 54, weight: 700, anchor: 'middle', fill: C.text });
  b += t(350, 280, 'in three years', { size: 15, fill: C.muted, anchor: 'middle' });
  b += t(48, 560, 'Source: CoinDesk, 13 October 2026', { size: 13, fill: C.dim });

  const X = 540, x0 = 600;
  b += label(X, 58, 'What ends, and what still flows');
  const ev = [
    ['2023', 'OpenSea Pro: no fee, and rewards for trading', C.muted],
    ['Feb 2026', 'Magic Eden announces the end of its Ethereum marketplace', C.coral],
    ['Mar 2026', 'OpenSea puts off its SEA token, with no new date', C.muted],
    ['6 Oct 2026', 'Abstract announces that it will shut down', C.coral],
    ['12 Oct 2026', 'Blur announces that its website will close', C.coral],
  ];
  const y0 = 110, dy = 64;
  b += `<line x1="${x0}" y1="${y0 - 10}" x2="${x0}" y2="${y0 + dy * ev.length + 8}" stroke="${C.line}" stroke-width="2"/>`;
  ev.forEach(([d, s, col], i) => {
    const y = y0 + i * dy;
    b += `<circle cx="${x0}" cy="${y}" r="6" fill="${C.bg}" stroke="${col}" stroke-width="3"/>`;
    b += t(x0 + 28, y - 4, d, { size: 13, fill: col === C.muted ? C.dim : col, weight: 700, ls: 1 });
    b += t(x0 + 28, y + 18, s, { size: 17 });
  });
  const y = y0 + ev.length * dy + 4;
  b += `<circle cx="${x0}" cy="${y + 34}" r="16" fill="${C.mint}" opacity=".15"/><circle cx="${x0}" cy="${y + 34}" r="8" fill="${C.mint}"/>`;
  b += `<line x1="${x0}" y1="${y}" x2="${x0}" y2="${y + 24}" stroke="${C.line}" stroke-width="2"/>`;
  b += box(x0 + 28, y - 12, 520, 96, { fill: C.panel2, stroke: C.mint, sw: 2 });
  b += t(x0 + 48, y + 14, '22 DECEMBER 2026', { size: 12, fill: C.mint, weight: 700, ls: 1.5 });
  b += t(x0 + 48, y + 57, '460 ETH', { size: 38, weight: 700, fill: C.mint });
  b += t(x0 + 218, y + 38, 'of royalties paid on Seaport in 90 days,', { size: 15.5 });
  b += t(x0 + 218, y + 60, 'to the creators of 4,068 collections', { size: 15.5 });
  b += t(X, 560, 'Sources in section 2. The royalties: research/royalties.', { size: 13, fill: C.dim });
  return frame(W, H, b);
}

/* ---------- Figure: the system ---------- */
export function figSystem() {
  const W = 1200, H = 650;
  let b = '';
  const col = (i) => 34 + i * 236, w = 188, y = 214, h = 190, mid = y + h / 2;
  const arrow = (d, c, id, dash = '') => `<path d="${d}" fill="none" stroke="${c}" stroke-width="2.5" ${dash ? `stroke-dasharray="${dash}"` : ''} marker-end="url(#${id})"/>`;

  // sales
  b += box(col(0), y, w, h, { fill: C.panel });
  b += label(col(0) + 20, y + 34, 'Sales');
  b += t(col(0) + 20, y + 68, 'On any', { size: 21, weight: 700 });
  b += t(col(0) + 20, y + 94, 'marketplace', { size: 21, weight: 700 });
  for (let i = 0; i < 4; i++) b += pixelTile(i + 21, col(0) + 20 + i * 38, y + 114, 32, { color: '#5E7880', r: 6 });
  b += t(col(0) + 20, y + 172, 'that pays the royalty', { size: 14, fill: C.muted });

  // pledge
  b += arrow(`M${col(0) + w} ${mid} H ${col(1) - 6}`, C.mint, 'ah');
  b += t((col(0) + w + col(1)) / 2, mid - 12, 'ETH', { size: 13, fill: C.mint, anchor: 'middle', weight: 600 });
  b += box(col(1), y, w, h, { fill: C.panel2, stroke: C.mint, sw: 2 });
  b += label(col(1) + 20, y + 34, 'Floor Pledge', { fill: C.mint });
  b += t(col(1) + 20, y + 68, 'Splits what', { size: 21, weight: 700 });
  b += t(col(1) + 20, y + 94, 'arrives', { size: 21, weight: 700 });
  b += `<rect x="${col(1) + 20}" y="${y + 116}" width="${w - 40}" height="18" rx="9" fill="${C.bg}" stroke="${C.line}"/>`;
  b += `<path d="M${col(1) + 29} ${y + 116} h ${(w - 40) / 2 - 10} v 18 h -${(w - 40) / 2 - 10} a 9 9 0 0 1 0 -18 z" fill="${C.mint}"/>`;
  b += t(col(1) + 20, y + 158, 'the share is the', { size: 14, fill: C.muted });
  b += t(col(1) + 20, y + 176, 'project’s choice', { size: 14, fill: C.muted });

  // project
  const py = 498;
  b += box(col(1), py, w, 92, { fill: C.panel, r: 46 });
  b += t(col(1) + w / 2, py + 41, 'The project', { size: 19, weight: 700, anchor: 'middle' });
  b += t(col(1) + w / 2, py + 64, 'gets the rest', { size: 14, fill: C.muted, anchor: 'middle' });
  b += arrow(`M${col(1) + w / 2} ${y + h} V ${py - 6}`, C.mint, 'ah');
  b += t(col(1) + w / 2 + 12, (y + h + py) / 2 + 5, 'ETH', { size: 13, fill: C.mint, weight: 600 });

  // treasury
  b += arrow(`M${col(1) + w} ${mid} H ${col(2) - 6}`, C.mint, 'ah');
  b += box(col(2), y, w, h, { fill: C.panel2, stroke: C.mintDim, sw: 2 });
  b += label(col(2) + 20, y + 34, 'Treasury');
  b += t(col(2) + 20, y + 68, 'One budget for', { size: 19.5, weight: 700 });
  b += t(col(2) + 20, y + 94, 'each collection', { size: 19.5, weight: 700 });
  b += `<rect x="${col(2) + 20}" y="${y + 116}" width="${w - 40}" height="18" rx="9" fill="${C.bg}" stroke="${C.line}"/>`;
  b += `<rect x="${col(2) + 20}" y="${y + 116}" width="${(w - 40) * 0.62}" height="18" rx="9" fill="${C.mint}"/>`;
  b += t(col(2) + 20, y + 158, 'spent on its tokens', { size: 14, fill: C.muted });
  b += t(col(2) + 20, y + 176, 'and nothing else', { size: 14, fill: C.muted });

  // the full version
  b += box(col(2) - 8, 44, w + 16, 96, { fill: C.bg, stroke: C.dim, dash: '5 5' });
  b += t(col(2) + w / 2, 80, 'The full version', { size: 17, weight: 700, anchor: 'middle', fill: C.muted });
  b += t(col(2) + w / 2, 103, 'fees of a marketplace,', { size: 14, fill: C.dim, anchor: 'middle' });
  b += t(col(2) + w / 2, 121, 'games and raffles', { size: 14, fill: C.dim, anchor: 'middle' });
  b += `<path d="M${col(2) + w / 2} 140 V ${y - 8}" stroke="${C.muted}" stroke-width="1.8" stroke-dasharray="4 6" marker-end="url(#ahm)"/>`;

  // the bid
  b += arrow(`M${col(2) + w} ${mid} H ${col(3) - 6}`, C.mint, 'ah');
  b += box(col(3), y, w, h, { fill: C.panel2, stroke: C.mint, sw: 2 });
  b += label(col(3) + 20, y + 34, 'BuybackEngine', { fill: C.mint, ls: 1.2 });
  b += t(col(3) + 20, y + 68, 'The climbing bid', { size: 18.5, weight: 700 });
  const sx = col(3) + 20, sw = w - 40, sy = y + 150;
  const seg = [[0, 0], [0.16, -8], [0.26, -26], [0.34, -46], [0.52, -58], [0.52, -40], [0.76, -58], [0.76, -40], [1, -58]];
  b += `<path d="${seg.map(([fx, fy], i) => (i ? 'L' : 'M') + (sx + fx * sw).toFixed(1) + ' ' + (sy + fy)).join(' ')}" fill="none" stroke="${C.mint}" stroke-width="3" stroke-linejoin="round"/>`;
  b += `<line x1="${sx}" y1="${sy - 58}" x2="${sx + sw}" y2="${sy - 58}" stroke="${C.gold}" stroke-dasharray="4 5" stroke-width="1.5"/>`;
  b += t(col(3) + 20, y + 176, 'only time raises it', { size: 14, fill: C.muted });

  // holder
  const hy = 44, hh = 92, hx = col(3) + w / 2;
  b += box(col(3), hy, w, hh, { fill: C.panel, r: 46 });
  b += t(hx, hy + 41, 'Any holder', { size: 19, weight: 700, anchor: 'middle' });
  b += t(hx, hy + 64, 'sells when content', { size: 14, fill: C.muted, anchor: 'middle' });
  b += arrow(`M${hx + 24} ${hy + hh} V ${y - 6}`, C.gold, 'ahg');
  b += t(hx + 36, (hy + hh + y) / 2 + 5, 'NFT', { size: 13, fill: C.gold, weight: 600 });
  b += arrow(`M${hx - 24} ${y} V ${hy + hh + 8}`, C.mint, 'ah');
  b += t(hx - 36, (hy + hh + y) / 2 + 5, 'ETH', { size: 13, fill: C.mint, weight: 600, anchor: 'end' });

  // vault
  b += arrow(`M${col(3) + w} ${mid} H ${col(4) - 6}`, C.gold, 'ahg');
  b += box(col(4), y, w, h, { fill: C.panel2, stroke: C.gold, sw: 2 });
  b += label(col(4) + 20, y + 34, 'Vault', { fill: C.gold });
  b += shield(col(4) + w - 44, y + 44, 44, { stroke: C.gold, sw: 2.5 });
  b += t(col(4) + 20, y + 92, 'The moving', { size: 21, weight: 700 });
  b += t(col(4) + 20, y + 118, 'lock', { size: 21, weight: 700 });
  b += t(col(4) + 20, y + 150, '90 days, then a', { size: 14, fill: C.muted });
  b += t(col(4) + 20, y + 170, 'random daily draw', { size: 14, fill: C.muted });

  // auction
  const ax = col(3), ay = py - 10, ah = 112;
  b += box(ax, ay, w, ah, { fill: C.panel });
  b += label(ax + 20, ay + 32, 'Public auction');
  let ac = '';
  for (let i = 0; i <= 40; i++) ac += (i ? ' L' : 'M') + (ax + 20 + (i / 40) * (w - 40)).toFixed(1) + ' ' + (ay + 46 + 34 * (1 - Math.pow(0.5, i / 8))).toFixed(1);
  b += `<path d="${ac}" fill="none" stroke="${C.text}" stroke-width="2"/>`;
  b += t(ax + 20, ay + ah - 10, 'halves every day', { size: 14, fill: C.muted });
  b += arrow(`M${col(4) + w / 2} ${y + h} V ${ay + ah / 2 - 16} Q ${col(4) + w / 2} ${ay + ah / 2} ${col(4) + w / 2 - 16} ${ay + ah / 2} H ${ax + w + 6}`, C.gold, 'ahg');
  b += arrow(`M${ax} ${ay + ah / 2} H ${col(2) + w / 2 + 16} Q ${col(2) + w / 2} ${ay + ah / 2} ${col(2) + w / 2} ${ay + ah / 2 - 16} V ${y + h + 6}`, C.mint, 'ah');
  b += t(col(2) + w / 2 + 14, ay + ah / 2 + 26, 'buys the next', { size: 14, fill: C.mint, weight: 600 });
  b += t(34, H - 24, 'ETH', { size: 13, fill: C.mint, weight: 700 }) + `<line x1="66" y1="${H - 29}" x2="96" y2="${H - 29}" stroke="${C.mint}" stroke-width="3"/>`;
  b += t(118, H - 24, 'NFT', { size: 13, fill: C.gold, weight: 700 }) + `<line x1="150" y1="${H - 29}" x2="180" y2="${H - 29}" stroke="${C.gold}" stroke-width="3"/>`;
  return frame(W, H, b);
}

/* ---------- Figure: the climbing bid ---------- */
// The rules of BuybackEngine, with royalties arriving evenly and sellers who accept at the floor.
export function simulateBid() {
  const dt = 1 / 96, days = 60, MIN = 0.0001;
  const growth = 0.10, step = 0.15, cap = 1.5, inflow = 0.062;
  let budget = 2.2, base = 0.9, from = MIN, since = 0;
  const floor = (d) => 1 + 0.07 * Math.sin(d / 8.5) - 0.0015 * d;
  const climb = (d) => {
    const k = (d - since) * 4; // doublings of six hours
    if (from >= base) return Math.min(cap, from + base * growth * (d - since));
    const n = Math.floor(k), v = from * 2 ** n * (1 + k - n);
    if (v <= base) return Math.min(cap, v);
    let m = 0;
    while (from * 2 ** (m + 1) <= base) m++;
    const met = m + base / (from * 2 ** m) - 1;
    return Math.min(cap, base * (1 + (growth * (k - met)) / 4));
  };
  const pts = [], sales = [];
  for (let i = 0; i <= days / dt; i++) {
    const d = i * dt, before = budget;
    budget += inflow * dt;
    if (before < climb(d)) { from = Math.max(MIN, before); since = d; }
    const c = climb(d), bid = Math.min(c, budget);
    pts.push({ d, bid, fl: floor(d), budget });
    if (bid >= floor(d)) {
      sales.push({ d, price: bid });
      budget -= bid;
      base = Math.max(bid, base * (1 - Math.min(3 * step, 0.5))) * (1 - step);
      from = bid * (1 - step);
      since = d;
    }
  }
  return { pts, sales, cap, days };
}

export function figBid() {
  const W = 1200, H = 600;
  const { pts, sales, cap, days } = simulateBid();
  const L = 90, R = 1150, T = 104, B = 500;
  const X = (d) => L + (d / days) * (R - L);
  const Y = (v) => B - (v / 1.65) * (B - T);
  let b = '';
  b += label(48, 48, 'The climbing bid · a model of the rules');
  for (const v of [0, 0.5, 1, 1.5]) {
    b += `<line x1="${L}" y1="${Y(v)}" x2="${R}" y2="${Y(v)}" stroke="${C.line}" stroke-width="1"/>`;
    b += t(L - 14, Y(v) + 5, v.toFixed(1), { size: 13, fill: C.dim, anchor: 'end' });
  }
  for (let d = 0; d <= days; d += 10) b += t(X(d), B + 26, d === 0 ? 'day 0' : `${d}`, { size: 13, fill: C.dim, anchor: 'middle' });
  b += t(L - 14, T - 22, 'ETH', { size: 12, fill: C.dim, anchor: 'end' });
  b += `<line x1="${L}" y1="${Y(cap)}" x2="${R}" y2="${Y(cap)}" stroke="${C.coral}" stroke-dasharray="6 6" stroke-width="1.5" opacity=".8"/>`;
  b += t(R, Y(cap) - 10, 'the project’s cap, 1.5', { size: 13, fill: C.coral, anchor: 'end' });
  const thin = pts.filter((_, i) => i % 4 === 0 || sales.some((s) => Math.abs(s.d - pts[i].d) < 0.03));
  const path = (key) => thin.map((p, i) => (i ? 'L' : 'M') + X(p.d).toFixed(1) + ' ' + Y(Math.min(2, p[key])).toFixed(1)).join(' ');
  b += `<clipPath id="plot"><rect x="${L}" y="${T - 30}" width="${R - L}" height="${B - T + 32}"/></clipPath><g clip-path="url(#plot)">`;
  b += `<path d="${path('budget')} L ${X(days)} ${B} L ${L} ${B} Z" fill="${C.violet}" opacity=".10"/>`;
  b += `<path d="${path('budget')}" fill="none" stroke="${C.violet}" stroke-width="1.5" opacity=".7"/>`;
  b += `<path d="${path('fl')}" fill="none" stroke="${C.gold}" stroke-width="2.5"/>`;
  b += `<path d="${path('bid')}" fill="none" stroke="${C.mint}" stroke-width="9" opacity=".12"/>`;
  b += `<path d="${path('bid')}" fill="none" stroke="${C.mint}" stroke-width="3.5" stroke-linejoin="round"/>`;
  b += `</g>`;
  sales.forEach((s, i) => {
    b += `<circle cx="${X(s.d)}" cy="${Y(s.price)}" r="9" fill="${C.bg}" stroke="${C.gold}" stroke-width="3"/>`;
    b += `<circle cx="${X(s.d)}" cy="${Y(s.price)}" r="3.5" fill="${C.gold}"/>`;
    if (i > 1) b += t(X(s.d), Y(s.price) - 18, `sale ${s.price.toFixed(2)}`, { size: 12, fill: C.gold, anchor: 'middle', weight: 600 });
  });
  const note = (x, y, tx, ty, lines, col) => {
    b += `<path d="M${tx} ${ty} L ${x} ${y + 8}" stroke="${col}" stroke-width="1.2" opacity=".8"/><circle cx="${tx}" cy="${ty}" r="3" fill="${col}"/>`;
    lines.forEach((l, k) => (b += t(x + 6, y - 22 + k * 18, l, { size: 13.5, fill: col, weight: 600 })));
  };
  const at = (d) => pts.find((p) => p.d >= d);
  note(X(7.3), Y(0.24), X(2.75), Y(at(2.75).bid), ['from nearly 0,', 'doubling every', 'six hours'], C.muted);
  note(X(sales[1].d) + 34, Y(1.30), X(sales[1].d) + 7, Y(sales[1].price) - 8, ['two sales while there is money;', 'after each the bid climbs again'], C.muted);
  const dm = sales[2].d + (sales[3].d - sales[2].d) * 0.6;
  note(X(dm) + 26, Y(1.30), X(dm), Y(at(dm).bid), ['little money: the bid is the budget', 'and rises as royalties arrive'], C.mint);
  const lg = [[C.mint, 'the bid'], [C.gold, 'the floor: what the cheapest seller accepts'], [C.violet, 'the budget']];
  let lx = L;
  lg.forEach(([c, s]) => {
    b += `<line x1="${lx}" y1="${H - 40}" x2="${lx + 28}" y2="${H - 40}" stroke="${c}" stroke-width="3"/>`;
    b += t(lx + 38, H - 35, s, { size: 14, fill: C.muted });
    lx += 66 + s.length * 7.4;
  });
  b += t(R, H - 35, 'Royalties of 0.06 ETH a day arrive evenly', { size: 12, fill: C.dim, anchor: 'end' });
  return frame(W, H, b);
}

/* ---------- Figure: what the bid did with its money ---------- */
export function figResults() {
  const W = 1200, H = 650;
  const rows = [
    ['Royalties of 0.02 floors a day', '', 7, 4.1],
    ['0.10 floors a day', '', 36, 1.4],
    ['0.50 floors a day', '', 181, 0.8],
    ['The floor falls 70% in the year', '0.10 floors a day', 37, 0.2],
    ['60 days without money', 'then 30 floors at once', 29, 3],
    ['The floor halves in 30 days', 'then 10 floors at once', 9, 10],
    ['The floor triples, higher cap', 'cap at four times the first floor', 35, 4],
    ['The floor triples, same cap', 'cap at one and a half times', 13, 76],
    ['Royalties of 2 floors a day', 'more than these terms can spend', 204, 72],
  ];
  const L = 400, R = 930, T = 100, rh = 55;
  const X = (v) => L + (v / 100) * (R - L);
  let b = '';
  b += label(48, 50, 'Where the money went in a simulated year');
  b += `<rect x="${W - 372}" y="38" width="22" height="12" rx="3" fill="${C.mint}"/>` + t(W - 342, 49, 'spent at the floor', { size: 13, fill: C.muted });
  b += `<rect x="${W - 190}" y="38" width="22" height="12" rx="3" fill="${C.panel2}" stroke="${C.dim}"/>` + t(W - 160, 49, 'not spent', { size: 13, fill: C.muted });
  rows.forEach(([a, s, n, left], i) => {
    const y = T + i * rh + (i > 6 ? 18 : 0), low = left > 50;
    b += t(48, y + (s ? 16 : 24), a, { size: 17, weight: 600 });
    if (s) b += t(48, y + 35, s, { size: 13, fill: C.muted });
    b += `<rect x="${L}" y="${y + 6}" width="${R - L}" height="24" rx="4" fill="${C.panel2}" stroke="${C.line}"/>`;
    b += `<rect x="${L}" y="${y + 6}" width="${Math.max(4, X(100 - left) - L)}" height="24" rx="4" fill="${C.mint}"/>`;
    b += t(R + 18, y + 24, `${n} tokens`, { size: 17, weight: 700 });
    b += t(W - 48, y + 24, `${left < 10 ? left.toFixed(1).replace('.0', '') : left}% left`, { size: 15, fill: low ? C.coral : C.muted, anchor: 'end', weight: low ? 700 : 500 });
  });
  const cut = T + 7 * rh + 2;
  b += `<line x1="40" y1="${cut}" x2="${W - 40}" y2="${cut}" stroke="${C.line}" stroke-dasharray="4 6"/>`;
  b += t(48, H - 24, 'The real contracts, hour by hour; sellers accept at the floor. 10% climb a day, 15% drop, cap at 1.5 times the first floor unless stated.', { size: 13, fill: C.dim });
  return frame(W, H, b);
}

/* ---------- Figure: vault lifecycle ---------- */
export function figVault() {
  const W = 1200, H = 620;
  let b = '';
  b += label(48, 50, 'The life of a holding');
  const y = 80, h = 250;
  b += box(48, y, 230, h, { fill: C.panel2 });
  b += pixelTile(7, 70, y + 24, 78, { color: C.gold });
  b += t(166, y + 58, 'Bought', { size: 22, weight: 700 });
  b += t(166, y + 84, 'at price P', { size: 15, fill: C.muted });
  b += `<rect x="70" y="${y + 128}" width="186" height="92" rx="10" fill="${C.bg}" stroke="${C.gold}"/>`;
  b += t(90, y + 166, '90 days', { size: 26, weight: 700, fill: C.gold });
  b += t(90, y + 190, 'before anything', { size: 14, fill: C.muted });
  b += t(90, y + 208, 'can unlock it', { size: 14, fill: C.muted });

  const bx = 298, bw = 560;
  b += `<path d="M280 ${y + h / 2} H 292" stroke="${C.gold}" stroke-width="2.5" marker-end="url(#ahg)"/>`;
  b += box(bx, y, bw, h, { fill: C.panel2, stroke: C.gold, sw: 2 });
  b += t(bx + 22, y + 34, 'Then a daily draw nobody can predict', { size: 18, weight: 700 });
  const px = bx + 40, pw = bw - 80, py = y + 56, ph = 132;
  const X = (d) => px + (Math.min(d, 400) / 400) * pw;
  b += `<rect x="${X(0)}" y="${py}" width="${X(90) - X(0)}" height="${ph}" fill="${C.bg}" opacity=".85"/>`;
  b += t((X(0) + X(90)) / 2, py + ph / 2 + 5, 'locked', { size: 12, fill: C.dim, anchor: 'middle', weight: 600, op: 0.8 });
  b += `<line x1="${px}" y1="${py + ph}" x2="${px + pw}" y2="${py + ph}" stroke="${C.line}"/>`;
  for (const [d, l] of [[0, '0'], [90, '90 days'], [182, '6 months'], [365, '1 year']]) b += t(X(d), py + ph + 18, l, { size: 12, fill: C.dim, anchor: 'middle' });
  const Yf = (v) => py + 10 + (1.3 - v) / 0.3 * (ph - 30);
  const Yc = (v) => py + ph - 6 - (v / 5) * (ph - 40);
  const ramp = (d, a, z) => (d <= 90 ? a : d >= 365 ? z : a + (z - a) * (d - 90) / 275);
  let pf = '', pc = '';
  for (let d = 90; d <= 400; d += 5) {
    pf += (pf ? 'L' : 'M') + X(d).toFixed(1) + ' ' + Yf(ramp(d, 1.3, 1.0)).toFixed(1) + ' ';
    pc += (pc ? 'L' : 'M') + X(d).toFixed(1) + ' ' + Yc(ramp(d, 0.5, 5)).toFixed(1) + ' ';
  }
  b += `<path d="${pf}" fill="none" stroke="${C.gold}" stroke-width="3"/>`;
  b += `<path d="${pc}" fill="none" stroke="${C.mint}" stroke-width="3"/>`;
  b += t(X(86), Yf(1.3) + 5, '130% of P', { size: 13, fill: C.gold, weight: 600, anchor: 'end' });
  b += t(X(400), Yf(1.0) - 10, '100% of P', { size: 13, fill: C.gold, weight: 600, anchor: 'end' });
  b += t(X(86), Yc(0.5) + 5, '0.5% a day', { size: 13, fill: C.mint, weight: 600, anchor: 'end' });
  b += t(X(400), Yc(5) + 22, '5% a day', { size: 13, fill: C.mint, weight: 600, anchor: 'end' });
  b += `<line x1="${bx + 22}" y1="${y + h - 18}" x2="${bx + 44}" y2="${y + h - 18}" stroke="${C.gold}" stroke-width="3"/>`;
  b += t(bx + 52, y + h - 13, 'median floor it needs', { size: 13, fill: C.muted });
  b += `<line x1="${bx + 232}" y1="${y + h - 18}" x2="${bx + 254}" y2="${y + h - 18}" stroke="${C.mint}" stroke-width="3"/>`;
  b += t(bx + 262, y + h - 13, 'chance of being drawn that day', { size: 13, fill: C.muted });

  const cx = 878, cw = 274;
  b += `<path d="M${bx + bw + 4} ${y + h / 2} H ${cx - 6}" stroke="${C.gold}" stroke-width="2.5" marker-end="url(#ahg)"/>`;
  b += box(cx, y, cw, h, { fill: C.panel2, stroke: C.mint, sw: 2 });
  b += label(cx + 20, y + 34, 'Then a public auction', { fill: C.mint, ls: 1.4 });
  const ax = cx + 20, aw = cw - 40, ay = y + 56, ah2 = 100;
  let pth = '';
  for (let i = 0; i <= 60; i++) {
    const d = (i / 60) * 4.5, price = Math.max(1, 16 * Math.pow(0.5, d));
    pth += (i ? ' L' : 'M') + (ax + (i / 60) * aw).toFixed(1) + ' ' + (ay + ah2 - (Math.log2(price) / 4) * ah2).toFixed(1);
  }
  b += `<path d="${pth}" fill="none" stroke="${C.text}" stroke-width="2.5"/>`;
  b += `<line x1="${ax}" y1="${ay + ah2}" x2="${ax + aw}" y2="${ay + ah2}" stroke="${C.mint}" stroke-width="2"/>`;
  b += t(ax + aw, ay + 16, 'opens 16× its reserve', { size: 13, weight: 600, anchor: 'end' });
  b += t(ax + aw, ay + ah2 + 18, 'halves daily, down to it', { size: 13, fill: C.mint, weight: 600, anchor: 'end' });
  b += t(cx + 20, y + 208, 'What it brings buys', { size: 15, weight: 700 });
  b += t(cx + 20, y + 229, 'the next token', { size: 15, weight: 700 });

  const ry = 352;
  const chips = [
    ['A random draw', 'no date is known in advance', C.mint],
    ['A month’s median', 'one moment cannot move it', C.gold],
    ['A weekly cap', '5% of the holdings at most', C.text],
    ['A day’s notice', 'before any auction opens', C.violet],
  ];
  chips.forEach(([a, z, c], i) => {
    const x = 48 + i * 278;
    b += box(x, ry, 262, 82, { fill: C.panel });
    b += `<circle cx="${x + 22}" cy="${ry + 30}" r="6" fill="${c}"/>`;
    b += t(x + 38, ry + 36, a, { size: 17, weight: 700 });
    b += t(x + 38, ry + 60, z, { size: 14, fill: C.muted });
  });

  const fy = 460;
  b += t(48, fy + 48, '7 to 17', { size: 50, weight: 700, fill: C.mint });
  b += t(236, fy + 24, 'tokens at most come back in one week,', { size: 16 });
  b += t(236, fy + 48, 'against 11 to 50 under a fixed lock.', { size: 15, fill: C.muted });
  b += t(620, fy + 48, '371 of 375', { size: 50, weight: 700, fill: C.gold });
  b += t(884, fy + 24, 'are in the vault after three', { size: 16 });
  b += t(884, fy + 48, 'years, in a flat market.', { size: 15, fill: C.muted });
  b += t(48, H - 24, 'Model: test/econ/sim_moving_lock.py. 10,000 tokens, 5,000 sales a year that pay, 2.5% of each price pledged; 375 tokens bought with royalties.', { size: 13, fill: C.dim });
  return frame(W, H, b);
}

/* ---------- Figure: one in forty ---------- */
export function figForty() {
  const W = 1200, H = 420;
  let b = '';
  b += label(48, 50, 'Forty sales that pay the royalty');
  const s = 52, g = 12, x0 = 48, y0 = 84;
  for (let i = 0; i < 40; i++) {
    const r = Math.floor(i / 10), c = i % 10;
    const x = x0 + c * (s + g), y = y0 + r * (s + g);
    if (i === 27) {
      b += `<rect x="${x - 6}" y="${y - 6}" width="${s + 12}" height="${s + 12}" rx="12" fill="${C.mint}" opacity=".18"/>`;
      b += pixelTile(i + 3, x, y, s, { color: C.bg, bg: C.mint, stroke: C.mint });
    } else b += pixelTile(i + 3, x, y, s, { color: '#2A3D45', bg: C.panel, stroke: C.line });
  }
  b += t(48, 368, 'Royalties grow with the price, and so does what a token costs. The price cancels out.', { size: 15, fill: C.muted });
  const rx = 740;
  b += t(rx, 152, '40 sales', { size: 88, weight: 700, fill: C.mint });
  b += t(rx, 198, 'pay for one token', { size: 24, weight: 600 });
  b += `<rect x="${rx}" y="230" width="410" height="106" rx="14" fill="${C.panel2}" stroke="${C.line}"/>`;
  b += t(rx + 22, 264, 'ROYALTY × PLEDGED SHARE × SALES', { size: 12, fill: C.muted, weight: 600, ls: 1.6 });
  b += t(rx + 22, 306, '5% × ½ × 40 = 1 token', { size: 26, weight: 700 });
  return frame(W, H, b);
}

/* ---------- Figure: what royalties were worth ---------- */
export function figRoyalties() {
  const W = 1200, H = 640;
  // research/royalties/collections.csv: name, royalties in ETH, floor NFTs, supply
  const rows = [
    ['Blokyz', 12.5, 238.4, 9996],
    ['Normies', 17.59, 87.48, 6829],
    ['Good Vibes Club', 12.6, 77.1, 6969],
    ['Koda', 17.97, 39.2, 8337],
    ['Quirkies', 21.86, 25.0, 5000],
    ['Chimpers', 6.05, 18.7, 4035],
    ['Moriusa', 6.47, 15.4, 2222],
    ['Pudgy Penguins', 5.09, 2.4, 8888],
    ['Bored Ape Yacht Club', 4.65, 0.8, 10000],
  ];
  const L = 330, R = 880, T = 96, rh = 54;
  const X = (v) => L + (v / 240) * (R - L);
  const num = (v) => (v < 10 ? v.toFixed(1) : String(Math.round(v)));
  let b = '';
  b += label(48, 50, '90 days of royalties, in the collection’s own floor NFTs');
  b += `<rect x="${W - 444}" y="38" width="22" height="12" rx="3" fill="${C.mint}"/>` + t(W - 414, 49, 'if half had been pledged', { size: 13, fill: C.muted });
  b += `<rect x="${W - 204}" y="38" width="22" height="12" rx="3" fill="${C.mintDim}"/>` + t(W - 174, 49, 'all of it', { size: 13, fill: C.muted });
  b += `<line x1="${L}" y1="${T - 6}" x2="${L}" y2="${T + rows.length * rh - 8}" stroke="${C.line}" stroke-width="1.5"/>`;
  rows.forEach(([name, eth, n, supply], i) => {
    const y = T + i * rh;
    b += t(48, y + 18, name, { size: 17, weight: 600 });
    b += t(48, y + 37, `${eth.toFixed(2)} ETH paid to its creators`, { size: 13, fill: C.muted });
    const half = Math.max(2, X(n / 2) - L), all = Math.max(4, X(n) - L);
    b += `<path d="M${L} ${y + 6} h ${(all - Math.min(4, all / 2)).toFixed(1)} a 4 4 0 0 1 4 4 v 16 a 4 4 0 0 1 -4 4 h -${(all - Math.min(4, all / 2)).toFixed(1)} z" fill="${C.mintDim}"/>`;
    b += `<rect x="${L}" y="${y + 6}" width="${half.toFixed(1)}" height="24" fill="${C.mint}"/>`;
    const tx = L + all + 16;
    b += t(tx, y + 26, num(n), { size: 20, weight: 700 });
    b += t(tx + 12 + num(n).length * 11.5, y + 26, `of ${supply.toLocaleString('en-US')}`, { size: 14, fill: C.muted });
  });
  b += t(48, H - 24, 'Seaport sales, 22 September to 22 December 2026, at each week’s floor. Past sales, not a forecast. Data: research/royalties.', { size: 13, fill: C.dim });
  return frame(W, H, b);
}

/* ---------- Figure: control ---------- */
export function figControl() {
  const W = 1200, H = 600;
  let b = '';
  b += label(48, 50, 'Who can do what in the core');
  const cross = (x, y, c) => `<circle cx="${x}" cy="${y - 5}" r="10" fill="none" stroke="${c}" stroke-width="2"/><path d="M${x - 4} ${y - 9} l8 8 M${x + 4} ${y - 9} l-8 8" stroke="${c}" stroke-width="2" stroke-linecap="round"/>`;
  const dot = (x, y, c) => `<circle cx="${x + 4}" cy="${y - 5}" r="3.5" fill="${c}"/>`;
  const list = (x, y, items, c, mark, dy, size) => items.map((s, i) => mark(x, y + i * dy, c) + t(x + 22, y + i * dy, s, { size })).join('');

  // nobody
  b += box(48, 78, 540, 474, { fill: C.bg, stroke: C.gold, sw: 2 });
  b += shield(98, 128, 54, { stroke: C.gold, sw: 3 });
  b += t(140, 122, 'Nobody, the owner included', { size: 24, weight: 700, fill: C.gold });
  b += t(140, 148, 'fixed in the contracts for good', { size: 14, fill: C.muted });
  b += list(88, 200, [
    'takes ETH out of a budget, except by',
    'changes where budgets go, or who may put',
    'raises the bid at once, or faster than it climbs',
    'takes an NFT out of the vault without a public',
    'unlocks more than 5% of a collection’s',
    'reaches into a pledge',
  ], C.gold, cross, 58, 16.5);
  const cont = ['selling a token into the bid', 'tokens into the vault', '', 'auction, or a raffle if the deployment allows it', 'holdings in a week (and at least one)', 'what was pledged goes to the budget'];
  cont.forEach((s, i) => { if (s) b += t(110, 221 + i * 58, s, { size: i === 5 ? 14 : 16.5, fill: i === 5 ? C.muted : C.text }); });

  const card = (x, y, w, h, title, sub, items, c) => {
    b += box(x, y, w, h, { fill: C.panel2 });
    b += `<rect x="${x}" y="${y + 18}" width="4" height="${h - 36}" rx="2" fill="${c}"/>`;
    b += t(x + 24, y + 36, title, { size: 20, weight: 700 });
    b += t(x + 24, y + 58, sub, { size: 14, fill: c });
    b += list(x + 24, y + 90, items, C.muted, dot, 25, 15);
  };
  card(612, 78, 540, 188, 'The owner', 'after at least two days in public', ['changes terms of a bid, price source, randomness', 'unlocks a token early, within the weekly cap', 'names a raffle, once, if the deployment allows it', 'lets a bid run again that the guardian paused'], C.coral);
  card(612, 282, 540, 116, 'The guardian', 'at once', ['lowers or pauses a bid, and nothing else'], C.violet);
  card(612, 414, 540, 138, 'A project, for its own collection', 'at once, without asking', ['opens, changes, lowers or pauses its bid', 'raises its pledge, or lowers it with 30 days’ notice'], C.mint);
  b += t(48, H - 20, 'On a real network the owner is a timelock with a multisig behind it. The deploy script refuses anything else.', { size: 13, fill: C.dim });
  return frame(W, H, b);
}

/* ---------- Figure: roadmap ---------- */
export function figRoadmap() {
  const W = 1200, H = 520;
  const ph = [
    ['0', ['Open'], ['Code, paper and', 'demo in public']],
    ['1', ['Test', 'network'], ['Strangers use it', 'for a few weeks']],
    ['2', ['Audit'], ['What it found', 'is fixed']],
    ['3', ['First', 'collections'], ['Two or three', 'say their share']],
    ['4', ['Launch'], ['The core, small,', 'on Ethereum']],
    ['5', ['Open to', 'everybody'], ['Pledge without', 'asking']],
    ['6', ['The full', 'version'], ['Module by', 'module, audited']],
  ];
  let b = '';
  b += label(48, 50, 'Roadmap · no dates, only what has to be true');
  const w = 150, gap = 9, base = 450;
  ph.forEach(([n, name, crit], i) => {
    const x = 48 + i * (w + gap), h = 172 + i * 32, y = base - h;
    const done = i === 0, next = i === 1;
    b += `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="14" fill="${next ? C.panel2 : C.panel}" stroke="${next ? C.mint : C.line}" stroke-width="${next ? 2 : 1.5}"/>`;
    b += t(x + 16, y + 48, n, { size: 40, weight: 700, fill: next ? C.mint : done ? C.muted : C.dim });
    name.forEach((s, k) => (b += t(x + 16, y + 80 + k * 21, s, { size: 18, weight: 700 })));
    crit.forEach((s, k) => (b += t(x + 16, y + 108 + (name.length - 1) * 21 + k * 18, s, { size: 13, fill: C.muted })));
    if (done || next) b += `<rect x="${x + w - 72}" y="${y + 20}" width="58" height="22" rx="11" fill="${next ? C.mint : 'none'}" stroke="${next ? C.mint : C.dim}"/>` + t(x + w - 43, y + 35.5, next ? 'NEXT' : 'DONE', { size: 11, weight: 700, fill: next ? C.bg : C.muted, anchor: 'middle', ls: 1 });
  });
  b += t(48, H - 30, 'Each stage starts when the one before is done.', { size: 14, fill: C.muted });
  return frame(W, H, b);
}

export const FIGURES = {
  context: figContext,
  system: figSystem,
  bid: figBid,
  results: figResults,
  vault: figVault,
  forty: figForty,
  royalties: figRoyalties,
  control: figControl,
  roadmap: figRoadmap,
};
