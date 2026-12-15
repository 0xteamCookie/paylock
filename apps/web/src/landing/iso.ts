// Isometric SVG scenes, ported from the mix D mockup. Each builder returns SVG markup for a fixed viewBox.
export type Pt = [number, number];
export interface Face { t: string; l: string; r: string }
export interface Kit {
  P(x: number, y: number, z: number): Pt;
  poly(a: Pt[], fill: string, stroke?: string): string;
  box(x: number, y: number, w: number, d: number, h: number, z0: number, c: Face): string;
  L(x: number, y: number, w: number, d: number, h: number, inner: string): string;
  R(x: number, y: number, w: number, d: number, h: number, inner: string): string;
}

export function kit(ox: number, oy: number, S: number): Kit {
  const C = Math.cos(Math.PI / 6), H = 0.5;
  const P = (x: number, y: number, z: number): Pt => [ox + (x - y) * C * S, oy + (x + y) * H * S - z * S];
  const pt = (a: Pt[]) => a.map((p) => `${p[0].toFixed(1)},${p[1].toFixed(1)}`).join(' ');
  const poly = (a: Pt[], f: string, s?: string) => `<polygon points="${pt(a)}" fill="${f}"${s ? ` stroke="${s}" stroke-width="1"` : ''}/>`;
  const box = (x: number, y: number, w: number, d: number, h: number, z0: number, c: Face) => {
    const t = z0 + h;
    return poly([P(x, y + d, z0), P(x + w, y + d, z0), P(x + w, y + d, t), P(x, y + d, t)], c.l)
      + poly([P(x + w, y + d, z0), P(x + w, y, z0), P(x + w, y, t), P(x + w, y + d, t)], c.r)
      + poly([P(x, y, t), P(x + w, y, t), P(x + w, y + d, t), P(x, y + d, t)], c.t);
  };
  const L = (x: number, y: number, _w: number, d: number, h: number, inner: string) => { const o = P(x, y + d, h); return `<g transform="matrix(${C},${H},0,1,${o[0].toFixed(1)},${o[1].toFixed(1)})">${inner}</g>`; };
  const R = (x: number, y: number, w: number, d: number, h: number, inner: string) => { const o = P(x + w, y + d, h); return `<g transform="matrix(${C},${-H},0,1,${o[0].toFixed(1)},${o[1].toFixed(1)})">${inner}</g>`; };
  return { P, poly, box, L, R };
}

export const CB = { t: '#a3b2ff', l: '#2340ff', r: '#1428b8' }, CBL = { t: '#eef1ff', l: '#d3dbff', r: '#a3b2ff' }, CBM = { t: '#d3dbff', l: '#7e92ff', r: '#4a63f2' };
export const DR = { t: '#ef6f5f', l: '#e5341d', r: '#b5200d' }, DG = { t: '#4dbd84', l: '#0b8a4b', r: '#066434' }, DA = { t: '#f7c84d', l: '#f0a500', r: '#b87800' };
const t = 'font-family="Geist Mono,monospace"', g = 'font-family="Schibsted Grotesk,sans-serif"';

/** The hero: Supplier run · 19 Dec (samples/global-run), 7 release, 1 adjust, 7 hold. */
export function heroScene(): string {
  const k = kit(470, 70, 40);
  let s = '';
  for (let i = -2; i < 19; i++) for (let j = -2; j < 19; j++) {
    const hl = (i + j) % 7 === 0 && i > 1; const c = (i + j) % 2 ? '#f6f8ff' : '#fff';
    s += k.poly([k.P(i, j, 0), k.P(i + 1, j, 0), k.P(i + 1, j + 1, 0), k.P(i, j + 1, 0)], hl ? '#e4e9ff' : c, '#dde3ff');
  }
  s += `<g class="blk">${k.box(8, -3.2, 3.2, 2.2, 1.2, 0, CBL)}${k.L(8, -3.2, 3.2, 2.2, 1.2, `<text x="10" y="32" fill="#000" ${g} font-size="22" letter-spacing="-.5">$0.03 / run</text>`)}${k.R(8, -3.2, 3.2, 2.2, 1.2, `<text x="10" y="32" fill="#000" ${t} font-size="11">HAIKU 5.5</text>`)}</g>`;
  s += `<g class="blk">${k.box(4.2, -0.2, 2.4, 2.4, 1.2, 0, CBL)}${k.L(4.2, -0.2, 2.4, 2.4, 1.2, `<text x="10" y="32" fill="#000" ${g} font-size="24" letter-spacing="-.5">45 s</text>`)}${k.R(4.2, -0.2, 2.4, 2.4, 1.2, `<text x="10" y="30" fill="#000" ${t} font-size="11">PER RUN</text>`)}</g>`;
  s += `<g class="blk">${k.box(5.6, 4.6, 2.6, 1.8, 0.9, 0, CBL)}${k.L(5.6, 4.6, 2.6, 1.8, 0.9, `<text x="10" y="26" fill="#000" ${t} font-size="12" letter-spacing=".5">27 CHECKS</text>`)}</g>`;
  const hx = 3, hy = 7, hw = 4, hd = 4, hh = 5;
  s += `<g class="blk">${k.box(hx, hy, hw, hd, hh, 0, CB)}`;
  for (let a = 0; a < 3; a++) for (let b = 0; b < 3; b++) if (a * 3 + b < 7) s += k.box(hx + 0.35 + a * 1.2, hy + 0.35 + b * 1.2, 1, 1, 0.18, hh, DR);
  s += k.L(hx, hy, hw, hd, hh, `<text x="14" y="${hh * 40 * 0.42}" fill="#fff" ${g} font-size="68" letter-spacing="-3">7</text><text x="14" y="${hh * 40 * 0.42 + 30}" fill="#fff" ${t} font-size="22" letter-spacing="1">HOLD</text><text x="14" y="${hh * 40 - 20}" fill="#d3dbff" ${t} font-size="12">7 OF 15 PAYMENTS</text>`);
  s += `${k.R(hx, hy, hw, hd, hh, `<text x="14" y="34" fill="#fff" ${t} font-size="13" letter-spacing="1">REASONS</text>${['UNVERIFIED_BANK_CHANGE', 'SOCIAL_ENGINEERING x2', 'BANK_MISMATCH x2', 'DUPLICATE', 'NEW_VENDOR_LARGE', 'INVALID_ACCOUNT'].map((r, i) => `<text x="14" y="${60 + i * 22}" fill="#d3dbff" ${t} font-size="11">${r}</text>`).join('')}`)}</g>`;
  const nx = 8, ny = 8.5, nw = 4.2, nd = 4.2, nh = 3;
  s += `<g class="blk">${k.box(nx, ny, nw, nd, nh, 0, CB)}${k.box(nx + 0.4, ny + 0.4, nw - 0.8, nd - 0.8, 0.18, nh, DR)}`;
  s += k.L(nx, ny, nw, nd, nh, `<text x="12" y="48" fill="#fff" ${g} font-size="31" letter-spacing="-1">£48,000.00</text><text x="12" y="84" fill="#d3dbff" ${t} font-size="16" letter-spacing="1">NEW VENDOR</text><text x="12" y="106" fill="#d3dbff" ${t} font-size="11">VANTAGE CLOUD LABS LTD</text>`);
  s += `${k.R(nx, ny, nw, nd, nh, `<text x="12" y="34" fill="#fff" ${t} font-size="13">HOLD</text><text x="12" y="58" fill="#d3dbff" ${t} font-size="11">CREATED 02-12-2026</text>`)}</g>`;
  const rx = 13, ry = 3.5, rw = 3.4, rd = 3.4, rh = 2.6;
  s += `<g class="blk">${k.box(rx, ry, rw, rd, rh, 0, CB)}`;
  for (let a = 0; a < 3; a++) s += k.box(rx + 0.35 + a * 0.95, ry + 1.1, 0.8, 1.2, 0.18, rh, DG);
  s += k.L(rx, ry, rw, rd, rh, `<text x="12" y="62" fill="#fff" ${g} font-size="56" letter-spacing="-2">7</text><text x="56" y="62" fill="#fff" ${t} font-size="20" letter-spacing="1">RELEASE</text><text x="12" y="88" fill="#d3dbff" ${t} font-size="11">GBP, EUR AND USD</text>`);
  s += `${k.R(rx, ry, rw, rd, rh, `<text x="12" y="34" fill="#fff" ${t} font-size="12">3 RAILS</text><text x="12" y="58" fill="#d3dbff" ${t} font-size="11">AIRWALLEX</text><text x="12" y="78" fill="#d3dbff" ${t} font-size="11">INCREASE</text>`)}</g>`;
  const ax = 10.6, ay = 2.3, aw = 2.3, ad = 2.3, ah = 1.7;
  s += `<g class="blk">${k.box(ax, ay, aw, ad, ah, 0, CBM)}${k.box(ax + 0.4, ay + 0.4, aw - 0.8, ad - 0.8, 0.16, ah, DA)}`;
  s += `${k.L(ax, ay, aw, ad, ah, `<text x="10" y="34" fill="#fff" ${g} font-size="30" letter-spacing="-1">1</text><text x="30" y="34" fill="#fff" ${t} font-size="14" letter-spacing="1">ADJUST</text><text x="10" y="54" fill="#fff" ${t} font-size="9.5">CREDIT NOTE</text>`)}</g>`;
  return s;
}

/** The three blocks behind the closing call to action. */
export function decoScene(): string {
  const k = kit(210, 40, 22);
  return k.box(2, 2, 3, 3, 4, 0, { t: '#2340ff', l: '#1428b8', r: '#0c1a85' })
    + k.box(6, 1, 2.4, 2.4, 2.4, 0, { t: '#a3b2ff', l: '#2340ff', r: '#1428b8' })
    + k.box(5.5, 5, 2.6, 2.6, 1.4, 0, { t: '#d3dbff', l: '#a3b2ff', r: '#7e92ff' });
}
