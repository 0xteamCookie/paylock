// Renders the press kit artboards at /press (dev only) to docs/img/press/*.png.
// Usage: npm run press [-- --only flow,results] [-- --shots <dir with product screenshots>]
// Needs Playwright with Chromium. If it is not installed in the repo, set PLAYWRIGHT_DIR to a node_modules that has it.
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';

const root = resolve(import.meta.dirname, '..');
const out = join(root, 'docs/img/press');
const arg = (k: string) => { const i = process.argv.indexOf(`--${k}`); return i > 0 ? process.argv[i + 1] : undefined; };
const only = arg('only')?.split(',');
const shots = arg('shots') ?? process.env.PRESS_SHOTS;
const port = Number(process.env.PRESS_PORT || 5199);

// Typed loosely so the repo does not need Playwright's types to typecheck.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function loadPlaywright(): any {
  const req = createRequire(import.meta.url);
  try { return req('playwright'); } catch { /* fall through */ }
  const dir = process.env.PLAYWRIGHT_DIR;
  if (dir) return req(join(dir, 'playwright'));
  throw new Error('Playwright not found. Install it, or set PLAYWRIGHT_DIR to a node_modules folder that has it.');
}

async function waitFor(url: string, ms = 30000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    try { if ((await fetch(url)).ok) return; } catch { /* not up yet */ }
    await new Promise((r) => setTimeout(r, 300));
  }
  throw new Error(`Vite did not start at ${url}`);
}

const { chromium } = loadPlaywright();
const vite = spawn('npx', ['vite', '--host', '127.0.0.1', '--port', String(port), '--strictPort'], { cwd: join(root, 'apps/web'), stdio: 'ignore', detached: true });
try {
  const base = `http://127.0.0.1:${port}`;
  await waitFor(`${base}/press`);
  mkdirSync(out, { recursive: true });
  const browser = await chromium.launch();
  for (const scale of [2, 1]) {
    const page = await browser.newPage({ viewport: { width: 1800, height: 1000 }, deviceScaleFactor: scale, reducedMotion: 'reduce' });
    if (shots) await page.route('**/press-shots/*', (r: any) => { const f = join(shots, String(r.request().url()).split('/').pop()!); return existsSync(f) ? r.fulfill({ path: f }) : r.fulfill({ status: 404 }); });
    await page.goto(`${base}/press`, { waitUntil: 'networkidle' });
    await page.evaluate(() => document.fonts.ready);
    const names = await page.$$eval('[data-press]', (els: Element[]) => els.map((e) => e.getAttribute('data-press')!));
    for (const name of names) {
      // Framed product screenshots keep the captures' own 1x pixels; artboards render at 2x.
      const isShot = name.startsWith('screen-');
      if ((scale === 1) !== isShot || (only && !only.includes(name))) continue;
      if (isShot && (!shots || !existsSync(shots))) { console.log(`skip ${name}: no --shots dir`); continue; }
      const file = join(out, `${name}.png`);
      await page.locator(`[data-press="${name}"]`).screenshot({ path: file });
      console.log(`${name}.png  ${Math.round(statSync(file).size / 1024)} KB`);
    }
    await page.close();
  }
  await browser.close();
} finally {
  // npx starts vite as a child; kill the whole group so no dev server is left behind.
  try { process.kill(-vite.pid!); } catch { vite.kill(); }
}
