// npm run submission: fills the results tables in docs/submission/*.html from the newest eval results,
// then renders brief.pdf (A4, one page), slides.pdf (1920x1080, at most 6 pages) and slides/slide-N.png with Playwright.
// Options: --results <dir> (default eval-results/, or PAYLOCK_EVAL_RESULTS). Playwright is not a project
// dependency: it is loaded from this project, then PLAYWRIGHT_MODULE (a path to the package), then the global npm root.
import { execSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DIR = path.join(ROOT, 'docs', 'submission');

const { values } = parseArgs({ options: { results: { type: 'string' }, 'no-pdf': { type: 'boolean' } } });
const resultsDir = path.resolve(ROOT, values.results ?? process.env.PAYLOCK_EVAL_RESULTS ?? 'eval-results');

interface EvalFile {
  file: string;
  timestamp: string;
  mode: string;
  suite?: string;
  pattern?: string;
  model: string;
  repeat: number;
  cost: { totalUsd: number; perRunUsd?: number; runs: number; seconds: number };
  totals: {
    cases: number; rows: number; decisionOk: number; correct: number; amountOk: number;
    falseRelease: number; falseReleaseDenom: number; falseHold: number; falseHoldDenom: number;
  };
}

function loadResults(): EvalFile[] {
  if (!existsSync(resultsDir)) return [];
  return readdirSync(resultsDir)
    .filter((f) => f.endsWith('.json'))
    .sort()
    .reverse()
    .flatMap((f) => {
      try {
        return [{ ...(JSON.parse(readFileSync(path.join(resultsDir, f), 'utf8')) as Omit<EvalFile, 'file'>), file: f }];
      } catch {
        return [];
      }
    });
}

// Each block picks the newest file that matches.
const BLOCKS: Record<string, { label: string; pick: (r: EvalFile) => boolean; pending: string }> = {
  'agent-full': { label: 'Live agent, all cases', pick: (r) => r.mode === 'agent' && r.suite === 'full' && r.repeat === 1, pending: 'npm run eval:full -- --mode agent' },
  'rules-full': { label: 'Rules only (no model), all cases', pick: (r) => r.mode === 'rules' && r.suite === 'full', pending: 'npm run eval:full' },
};

const usd = (n: number) => (n === 0 ? '$0' : `$${n < 1 ? n.toFixed(3) : n.toFixed(2)}`);
const model = (r: EvalFile) => (r.model === 'haiku' || r.model === 'manifest' ? 'Claude Haiku 5.5' : r.model === 'sonnet' ? 'Claude Sonnet 5.5' : r.model);

function row(key: string, r: EvalFile | undefined): string {
  const b = BLOCKS[key]!;
  if (!r) return `<tr class="pending"><td>${b.label}</td><td colspan="6">Pending. Run <code>${b.pending}</code>, then <code>npm run submission</code>.</td></tr>`;
  const t = r.totals;
  const perCase = r.cost.perRunUsd ?? (r.cost.runs ? r.cost.totalUsd / r.cost.runs : 0);
  const secs = r.cost.runs ? Math.round(r.cost.seconds / r.cost.runs) : 0;
  return (
    `<tr><td>${b.label}<br><span class="sub">${r.mode === 'rules' ? '' : `${model(r)}, `}${t.cases} cases, ${t.rows} payments</span></td>` +
    `<td><b>${t.falseRelease}/${t.falseReleaseDenom}</b></td>` +
    `<td>${t.falseHold}/${t.falseHoldDenom}</td>` +
    `<td>${t.correct}/${t.rows}</td>` +
    `<td>${t.amountOk}/${t.rows}</td>` +
    `<td>${r.mode === 'rules' ? '$0' : `${usd(perCase)}`}</td>` +
    `<td>${r.mode === 'rules' ? '&lt;1 s' : `${secs} s`}</td></tr>`
  );
}

function fill(): Record<string, string | null> {
  const results = loadResults();
  const chosen: Record<string, EvalFile | undefined> = {};
  for (const key of Object.keys(BLOCKS)) chosen[key] = results.find(BLOCKS[key]!.pick);
  // eval-results/ is not committed: fall back to the totals kept in results.json by an earlier run.
  const kept = existsSync(path.join(DIR, 'results.json')) ? (JSON.parse(readFileSync(path.join(DIR, 'results.json'), 'utf8')) as Record<string, (Omit<EvalFile, 'file' | 'repeat'> & { source: string }) | null>) : {};
  for (const key of Object.keys(BLOCKS)) {
    const k = kept[key];
    if (!chosen[key] && k) chosen[key] = { ...k, file: path.basename(k.source), repeat: 1 };
  }
  for (const f of ['brief.html', 'slides.html']) {
    const p = path.join(DIR, f);
    let html = readFileSync(p, 'utf8');
    for (const key of Object.keys(BLOCKS)) {
      const re = new RegExp(`(<!-- RESULTS:${key} -->)[\\s\\S]*?(<!-- /RESULTS:${key} -->)`, 'g');
      html = html.replace(re, (_m, a: string, b: string) => `${a}\n${row(key, chosen[key])}\n${b}`);
    }
    writeFileSync(p, html);
  }
  // Keep the totals the documents quote in the repo, since eval-results/ is not committed.
  const summary = Object.fromEntries(
    Object.entries(chosen).map(([k, r]) => [k, r ? { source: `eval-results/${r.file}`, timestamp: r.timestamp, mode: r.mode, suite: r.suite, model: r.model, totals: r.totals, cost: r.cost } : null]),
  );
  writeFileSync(path.join(DIR, 'results.json'), `${JSON.stringify(summary, null, 2)}\n`);
  return Object.fromEntries(Object.entries(chosen).map(([k, r]) => [k, r?.file ?? null]));
}

// The small part of Playwright used here.
interface Pw {
  chromium: {
    launch(): Promise<{
      newPage(o?: Record<string, unknown>): Promise<{
        goto(url: string, o: { waitUntil: 'load' }): Promise<unknown>;
        pdf(o: Record<string, unknown>): Promise<Buffer>;
        locator(sel: string): { count(): Promise<number>; nth(i: number): { screenshot(o: { path: string }): Promise<Buffer> } };
      }>;
      close(): Promise<void>;
    }>;
  };
}

function loadPlaywright(): Pw {
  const tries: string[] = ['playwright'];
  if (process.env.PLAYWRIGHT_MODULE) tries.push(process.env.PLAYWRIGHT_MODULE);
  try {
    tries.push(path.join(execSync('npm root -g', { encoding: 'utf8' }).trim(), 'playwright'));
  } catch {
    /* no global npm root */
  }
  const req = createRequire(import.meta.url);
  for (const t of tries) {
    try {
      return req(t);
    } catch {
      /* try the next one */
    }
  }
  throw new Error('Playwright not found. Install it globally (npm i -g playwright) or set PLAYWRIGHT_MODULE to its folder.');
}

const pageCount = (pdf: Buffer) => (pdf.toString('latin1').match(/\/Type\s*\/Page(?![s\w])/g) ?? []).length;

async function render(): Promise<{ brief: number; slides: number }> {
  const { chromium } = loadPlaywright();
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    const out: Record<string, number> = {};
    for (const [name, opts] of [
      ['brief', { format: 'A4', margin: { top: '0', bottom: '0', left: '0', right: '0' } }],
      ['slides', { width: '1920px', height: '1080px' }],
    ] as const) {
      await page.goto(pathToFileURL(path.join(DIR, `${name}.html`)).href, { waitUntil: 'load' });
      const pdf = await page.pdf({ ...opts, printBackground: true, preferCSSPageSize: false });
      writeFileSync(path.join(DIR, `${name}.pdf`), pdf);
      out[name] = pageCount(pdf);
    }
    // One PNG per slide, 1920x1080, for PowerPoint.
    const shots = await browser.newPage({ viewport: { width: 1920, height: 1080 } });
    await shots.goto(pathToFileURL(path.join(DIR, 'slides.html')).href, { waitUntil: 'load' });
    mkdirSync(path.join(DIR, 'slides'), { recursive: true });
    const slides = shots.locator('.slide');
    for (let i = 0; i < (await slides.count()); i++) await slides.nth(i).screenshot({ path: path.join(DIR, 'slides', `slide-${i + 1}.png`) });
    return { brief: out.brief!, slides: out.slides! };
  } finally {
    await browser.close();
  }
}

const used = fill();
for (const [k, f] of Object.entries(used)) console.log(`${k}: ${f ? `eval-results/${f}` : 'no matching results (pending row)'}`);
if (!values['no-pdf']) {
  const pages = await render();
  console.log(`brief.pdf: ${pages.brief} page(s)   slides.pdf: ${pages.slides} page(s)`);
  if (pages.brief !== 1 || pages.slides > 6) {
    console.error('Page limit broken: the brief must be 1 page and the slides at most 6.');
    process.exit(1);
  }
}
