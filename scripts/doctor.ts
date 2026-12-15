// npm run doctor: checks the machine is ready to run Paylock. Prints one pass/fail line per check and never
// prints a secret value. Exits 1 when a required check fails. Optional things only warn.
import { existsSync, readFileSync, statfsSync } from 'node:fs';
import { createServer } from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadCase } from '../packages/core/src/index.js';
import { REPO_ROOT, loadEnv } from '../packages/agent/src/env.js';
import { mcpPort } from './lib/services.js';
import { TRUEFORGE_VERSION, resolveTrueForge } from '../packages/agent/src/startTrueForge.js';

type Level = 'ok' | 'fail' | 'warn';
interface Result {
  level: Level;
  name: string;
  detail: string;
}

const REQUIRED_ENV = ['TF_HOST', 'TF_API_KEY'];
const OPTIONAL_ENV = ['DAYTONA_API_KEY', 'CASHFREE_CLIENT_ID', 'CASHFREE_CLIENT_SECRET', 'WISE_SANDBOX_TOKEN', 'PAYLOCK_BANK'];
const MIN_FREE_BYTES = 1024 ** 3;

const set = (k: string) => !!process.env[k]?.trim();

function parseVersion(v: string): number[] {
  return v.replace(/^[^\d]*/, '').split('.').map((n) => parseInt(n, 10) || 0);
}
function gte(a: string, b: string): boolean {
  const x = parseVersion(a);
  const y = parseVersion(b);
  for (let i = 0; i < 3; i++) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) > (y[i] ?? 0);
  return true;
}

export function checkNode(): Result {
  const pkg = JSON.parse(readFileSync(path.join(REPO_ROOT, 'package.json'), 'utf8')) as { engines?: { node?: string } };
  const want = pkg.engines?.node ?? '';
  const min = want.replace(/^>=\s*/, '');
  const ok = !min || gte(process.version, min);
  return { level: ok ? 'ok' : 'fail', name: 'Node version', detail: `${process.version}, engines wants ${want || 'any'}` };
}

export function checkInstall(): Result {
  const missing = ['node_modules', 'node_modules/.bin/tsx', 'node_modules/.package-lock.json'].filter((p) => !existsSync(path.join(REPO_ROOT, p)));
  return missing.length
    ? { level: 'fail', name: 'npm ci', detail: `not done (missing ${missing.join(', ')}); run npm ci` }
    : { level: 'ok', name: 'npm ci', detail: 'node_modules is installed' };
}

export function checkTrueForge(): Result {
  try {
    const tf = resolveTrueForge();
    const ok = tf.version === TRUEFORGE_VERSION && existsSync(tf.entry);
    return {
      level: ok ? 'ok' : 'fail',
      name: 'TrueForge binary',
      detail: ok ? `version ${tf.version}` : `found ${tf.version}${existsSync(tf.entry) ? '' : ' (entry file missing)'}, need ${TRUEFORGE_VERSION}; run npm ci`,
    };
  } catch {
    return { level: 'fail', name: 'TrueForge binary', detail: `not installed, need ${TRUEFORGE_VERSION}; run npm ci` };
  }
}

export function checkEnv(): Result[] {
  const file = path.join(REPO_ROOT, '.env');
  const hasFile = existsSync(file);
  if (hasFile) loadEnv();
  const out: Result[] = [
    hasFile
      ? { level: 'ok', name: '.env file', detail: 'present' }
      : { level: 'fail', name: '.env file', detail: 'missing; copy .env.example to .env and fill it in' },
  ];
  for (const k of REQUIRED_ENV) out.push({ level: set(k) ? 'ok' : 'fail', name: `env ${k}`, detail: set(k) ? 'set' : 'not set (required)' });
  const unset = OPTIONAL_ENV.filter((k) => !set(k));
  const on = OPTIONAL_ENV.filter(set);
  out.push({
    level: 'ok',
    name: 'optional env',
    detail: `set: ${on.join(', ') || 'none'}; not set: ${unset.join(', ') || 'none'}`,
  });
  return out;
}

export async function checkGateway(): Promise<Result> {
  const name = 'gateway reachable';
  if (!set('TF_HOST') || !set('TF_API_KEY')) return { level: 'fail', name, detail: 'skipped, TF_HOST or TF_API_KEY not set' };
  try {
    const url = new URL('/api/llm/models', process.env.TF_HOST!.trim());
    const res = await fetch(url, { headers: { Authorization: `Bearer ${process.env.TF_API_KEY!.trim()}` }, signal: AbortSignal.timeout(5000) });
    return { level: res.ok ? 'ok' : 'fail', name, detail: `GET /api/llm/models returned ${res.status}` };
  } catch (e) {
    return { level: 'fail', name, detail: `no answer (${(e as Error).name === 'TimeoutError' ? 'timed out after 5s' : 'connection failed'})` };
  }
}

function portFree(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const s = createServer();
    s.once('error', () => resolve(false));
    s.listen(port, '127.0.0.1', () => s.close(() => resolve(true)));
  });
}

async function probe(url: string): Promise<boolean> {
  try {
    await fetch(url, { signal: AbortSignal.timeout(2000) });
    return true;
  } catch {
    return false;
  }
}

export async function checkPorts(): Promise<Result[]> {
  const ports: Array<[number, string, string]> = [
    [mcpPort(), 'MCP server', `http://127.0.0.1:${mcpPort()}/mcp`],
    [Number(process.env.PAYLOCK_API_PORT || 8788), 'agent API', `http://127.0.0.1:${process.env.PAYLOCK_API_PORT || 8788}/`],
    [8790, 'TrueForge', 'http://127.0.0.1:8790/'],
    [5173, 'web app', 'http://127.0.0.1:5173/'],
  ];
  const out: Result[] = [];
  for (const [port, what, url] of ports) {
    const name = `port ${port} (${what})`;
    if (await portFree(port)) out.push({ level: 'ok', name, detail: 'free' });
    else if (await probe(url)) out.push({ level: 'ok', name, detail: `in use, answers HTTP (assumed to be ${what})` });
    else out.push({ level: 'fail', name, detail: 'in use by something that does not answer HTTP' });
  }
  return out;
}

export async function checkSamples(): Promise<Result> {
  const dir = path.join(REPO_ROOT, 'samples');
  const names = ['clean-week', 'messy-week', 'fraud-week'];
  const bad: string[] = [];
  for (const n of names) {
    try {
      await loadCase(path.join(dir, n));
    } catch (e) {
      bad.push(`${n}: ${(e as Error).message.split('\n')[0]}`);
    }
  }
  return bad.length
    ? { level: 'fail', name: 'samples load', detail: bad.join('; ') }
    : { level: 'ok', name: 'samples load', detail: `${names.length} samples loaded with loadCase` };
}

export function checkDisk(): Result {
  try {
    const s = statfsSync(REPO_ROOT);
    const free = s.bavail * s.bsize;
    const gb = (free / 1024 ** 3).toFixed(1);
    return { level: free >= MIN_FREE_BYTES ? 'ok' : 'fail', name: 'disk space', detail: `${gb} GB free, need 1 GB` };
  } catch (e) {
    return { level: 'warn', name: 'disk space', detail: `could not check (${(e as Error).message})` };
  }
}

export async function checkMailpit(): Promise<Result> {
  const name = 'Mailpit (optional)';
  try {
    const r = await fetch('http://127.0.0.1:8025/api/v1/info', { signal: AbortSignal.timeout(2000) });
    if (r.ok) {
      const n = ((await r.json()) as { Messages?: number }).Messages ?? 0;
      return { level: 'ok', name, detail: `running on 8025 (SMTP 1025), ${n} message${n === 1 ? '' : 's'}` };
    }
  } catch { /* not running */ }
  return { level: 'warn', name, detail: 'not running; supplier emails fall back to .runs/<run>/outbox. Start it with npm run mailpit' };
}

async function main(): Promise<void> {
  const results: Result[] = [checkNode(), checkInstall()];
  const installed = results[1]!.level === 'ok';
  results.push(checkTrueForge());
  results.push(...checkEnv());
  results.push(await checkGateway());
  results.push(...(await checkPorts()));
  results.push(installed ? await checkSamples() : { level: 'fail', name: 'samples load', detail: 'skipped, npm ci not done' });
  results.push(checkDisk());
  results.push(await checkMailpit());

  const tag = { ok: 'PASS', fail: 'FAIL', warn: 'WARN' } as const;
  for (const r of results) console.log(`${tag[r.level]}  ${r.name}: ${r.detail}`);
  const failed = results.filter((r) => r.level === 'fail').length;
  console.log(`\n${failed ? `${failed} required check${failed === 1 ? '' : 's'} failed` : 'All required checks passed'}`);
  process.exit(failed ? 1 : 0);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((e) => {
    console.error((e as Error).message);
    process.exit(1);
  });
}
