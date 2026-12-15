// Brand marks from docs/img/brands (see SOURCES.md there). Shown unaltered, for nominative use only.
import xero from '../../../../docs/img/brands/xero.svg?raw';
import wise from '../../../../docs/img/brands/wise.svg?raw';
import airwallex from '../../../../docs/img/brands/airwallex.svg?raw';
import increase from '../../../../docs/img/brands/increase.svg?raw';
import resend from '../../../../docs/img/brands/resend.svg?raw';
import react from '../../../../docs/img/brands/react.svg?raw';
import vite from '../../../../docs/img/brands/vite.svg?raw';
import nodejs from '../../../../docs/img/brands/nodejs.svg?raw';
import typescript from '../../../../docs/img/brands/typescript.svg?raw';
import sqlite from '../../../../docs/img/brands/sqlite.svg?raw';
import mcp from '../../../../docs/img/brands/mcp.svg?raw';
import anthropic from '../../../../docs/img/brands/anthropic.svg?raw';
import claude from '../../../../docs/img/brands/claude.svg?raw';
import caddy from '../../../../docs/img/brands/caddy.svg?raw';
import betterAuth from '../../../../docs/img/brands/better-auth.svg?raw';
import trueforge from '../../../../docs/img/brands/trueforge.svg?raw';
import trueforgeWhite from '../../../../docs/img/brands/trueforge-light-on-dark.svg?raw';
import truefoundryPng from '../../../../docs/img/brands/truefoundry.png?url';

const svgs = { xero, wise, airwallex, increase, resend, react, vite, nodejs, typescript, sqlite, mcp, anthropic, claude, caddy, betterAuth, trueforge, trueforgeWhite };
export type BrandName = keyof typeof svgs | 'truefoundry';

/** SVG markup sized by height; width follows the mark's viewBox. Optional x/y for nesting inside another SVG. */
export function brandSvg(name: BrandName, h: number, x?: number, y?: number): string {
  if (name === 'truefoundry') return `<image href="${truefoundryPng}" ${x !== undefined ? `x="${x}" y="${y}"` : ''} width="${h}" height="${h}"/>`;
  const raw = svgs[name].replace(/<title>[^<]*<\/title>/, '').replace(/<\?xml[^>]*>/, '');
  const vb = /viewBox="([^"]+)"/.exec(raw)![1]!.split(/\s+/).map(Number);
  const w = (h * vb[2]!) / vb[3]!;
  const pos = x !== undefined ? ` x="${x}" y="${y}"` : '';
  return raw.replace(/<svg([^>]*?)\s(width|height)="[^"]*"/g, '<svg$1').replace(/<svg([^>]*?)\s(width|height)="[^"]*"/g, '<svg$1')
    .replace('<svg', `<svg${pos} width="${w.toFixed(1)}" height="${h}"`);
}

export const brandAspect = (name: BrandName): number => {
  if (name === 'truefoundry') return 1;
  const vb = /viewBox="([^"]+)"/.exec(svgs[name])![1]!.split(/\s+/).map(Number);
  return vb[2]! / vb[3]!;
};
