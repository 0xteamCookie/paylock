// Isometric scenes for the press kit, built on the landing's kit (iso.ts) and its face colours.
import { CB, CBL, CBM, DG, kit, type Face, type Kit } from '../landing/iso';
import { brandSvg, type BrandName } from './brands';

const mono = 'font-family="Geist Mono,monospace"', grot = 'font-family="Schibsted Grotesk,sans-serif"';
const DEEP: Face = { t: '#2340ff', l: '#1428b8', r: '#0c1a85' };
const INK: Face = { t: '#2b2b2b', l: '#000', r: '#151515' };

/** Text line on a face: [text, size, colour, grotesk?]. */
type Line = [string, number, string, boolean?];
const lines = (ls: Line[], x = 10, y0 = 0): string => {
  let y = y0;
  return ls.map(([s, size, c, big]) => {
    y += size + (big ? 4 : 6);
    return `<text x="${x}" y="${y}" fill="${c}" ${big ? grot : mono} font-size="${size}"${big ? ' letter-spacing="-1"' : ' letter-spacing=".5"'}>${s}</text>`;
  }).join('');
};

interface Block {
  c: number; r: number; w: number; d: number; h: number; f: Face;
  left?: Line[]; right?: Line[]; icon?: BrandName; top?: Face; tiles?: number;
}

/** A block centred on screen column c and row r: c runs left to right, r runs back to front. */
function block(k: Kit, S: number, b: Block): string {
  const x = b.c + b.r - b.w / 2, y = b.r - b.c - b.d / 2;
  let s = k.box(x, y, b.w, b.d, b.h, 0, b.f);
  if (b.top) s += k.box(x + 0.3, y + 0.3, b.w - 0.6, b.d - 0.6, 0.14, b.h, b.top);
  if (b.tiles) {
    const n = b.tiles, g = (b.w - 0.5) / n;
    for (let a = 0; a < n; a++) for (let e = 0; e < n; e++) s += k.box(x + 0.25 + a * g + 0.06, y + 0.25 + e * ((b.d - 0.5) / n) + 0.06, g - 0.12, (b.d - 0.5) / n - 0.12, 0.12, b.h, CBL);
  }
  const ico = b.icon ? brandSvg(b.icon, 18, 10, 9) : '';
  if (b.left || ico) s += k.L(x, y, b.w, b.d, b.h, ico + lines(b.left ?? [], 10, ico ? 26 : 2));
  if (b.right) s += k.R(x, y, b.w, b.d, b.h, lines(b.right, 10, 2));
  void S;
  return s;
}

/** Points along a segment in (c, r) space, for the floor track. */
const near = (c: number, r: number, segs: [number, number, number, number][], tol: number) => segs.some(([c1, r1, c2, r2]) => {
  const dc = c2 - c1, dr = r2 - r1, L2 = dc * dc + dr * dr || 1;
  const t = Math.max(0, Math.min(1, ((c - c1) * dc + (r - r1) * dr) / L2));
  return Math.hypot(c - (c1 + t * dc), r - (r1 + t * dr)) < tol;
});

function floor(k: Kit, segs: [number, number, number, number][]): string {
  let s = '';
  for (let i = -18; i < 34; i++) for (let j = -34; j < 18; j++) {
    const c = (i - j) / 2, r = (i + j + 1) / 2;
    if (c < -6 || c > 27 || r < -7 || r > 8) continue;
    const on = near(c, r, segs, 0.75);
    s += k.poly([k.P(i, j, 0), k.P(i + 1, j, 0), k.P(i + 1, j + 1, 0), k.P(i, j + 1, 0)], on ? '#d3dbff' : (i + j) % 2 ? '#f6f8ff' : '#fff', '#dde3ff');
  }
  return s;
}

/** A flat arrow on the floor pointing to +c. */
function chevron(k: Kit, c: number, r = 0): string {
  const p = (cc: number, rr: number) => k.P(cc + rr, rr - cc, 0.01);
  return k.poly([p(c - 0.3, r - 0.32), p(c + 0.32, r), p(c - 0.3, r + 0.32), p(c - 0.12, r)], '#2340ff');
}

/** The real-world flow: bills in, checks, agent, signature, rails, write-back. */
export function flowScene(): string {
  const S = 38;
  const k = kit(110, 250, S);
  const W = '#fff', T = '#d3dbff', K = '#000', G = '#333';
  const segs: [number, number, number, number][] = [[0, 0, 20, 0], [0, -1.9, 0, 1.9], [8, 0, 8, 3.1], [16, -2.6, 16, 2.6], [20, -1.7, 20, 1.7]];
  const blocks: Block[] = [
    { c: 0, r: -1.9, w: 2.8, d: 1.5, h: 1.4, f: CBL, left: [['XERO', 14, K], ['BILLS, OAUTH', 10, G]] },
    { c: 0, r: 1.9, w: 2.8, d: 1.5, h: 1.4, f: CBL, left: [['AP MAILBOX', 14, K], ['FORWARDED', 10, G]] },
    { c: 4, r: 0, w: 2.7, d: 2.7, h: 1.9, f: CB, tiles: 3, left: [['27', 34, W, true], ['CODE CHECKS', 11, T]], right: [['C01–C27', 11, W], ['NO MODEL', 10, T]] },
    { c: 8, r: 0, w: 2.7, d: 2.7, h: 3.3, f: DEEP, left: [['Agent', 30, W, true], ['TRUEFORGE', 11, T], ['CLAUDE HAIKU', 11, T]], right: [['ADDS HOLDS', 11, W], ['NEVER', 11, T], ['REMOVES ONE', 11, T]] },
    { c: 8, r: 3.1, w: 2.8, d: 1.3, h: 1.1, f: CB, left: [['PAYLOCK MCP', 12, W], ['18 TOOLS', 10, T]] },
    { c: 12, r: 0, w: 2.6, d: 2.6, h: 2.3, f: INK, top: DG, left: [['Signed', 30, W, true], ['HASH-BOUND', 11, '#cfcfcf']], right: [['2ND SIGNER', 11, W], ['ABOVE LIMIT', 11, '#bbb']] },
    { c: 16, r: -2.6, w: 2.8, d: 1.3, h: 1.1, f: CB, top: DG, left: [['WISE', 13, W], ['GBP', 10, T]] },
    { c: 16, r: 0, w: 2.8, d: 1.3, h: 1.1, f: CB, top: DG, left: [['AIRWALLEX', 13, W], ['EUR', 10, T]] },
    { c: 16, r: 2.6, w: 2.8, d: 1.3, h: 1.1, f: CB, top: DG, left: [['INCREASE', 13, W], ['USD', 10, T]] },
    { c: 20, r: -1.7, w: 2.8, d: 1.5, h: 1.4, f: CBL, left: [['XERO', 14, K], ['PAID OR HELD', 10, G]] },
    { c: 20, r: 1.7, w: 2.8, d: 1.5, h: 1.4, f: CB, left: [['AUDIT', 14, W], ['EVERY STEP', 10, T]] },
  ];
  let s = floor(k, segs);
  for (const c of [2, 6, 10, 14, 18]) s += chevron(k, c);
  for (const b of [...blocks].sort((a, z) => a.r - z.r || a.c - z.c)) s += `<g>${block(k, S, b)}</g>`;
  return s;
}

/** A small cube for a column header. */
export function cubeIcon(f: Face, h = 1): string {
  const k = kit(30, 18, 15);
  return k.box(0, 0, 1.6, 1.6, 1.6 * h, 0, f);
}

export const FACES = { CB, CBL, CBM, DG, DEEP, INK };
