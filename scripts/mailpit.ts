// npm run mailpit [-- start|stop|status]: runs Mailpit in Docker for supplier emails (SMTP 1025, UI http://127.0.0.1:8025).
// Without Mailpit, supplier queries are written to .runs/<runId>/outbox instead.
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

export const MAILPIT_NAME = 'paylock-mailpit';
export const MAILPIT_UI = 'http://127.0.0.1:8025';

function docker(...a: string[]): { ok: boolean; out: string } {
  const r = spawnSync('docker', a, { encoding: 'utf8' });
  return { ok: r.status === 0, out: `${r.stdout ?? ''}${r.stderr ?? r.error?.message ?? ''}`.trim() };
}

export async function messageCount(base = MAILPIT_UI): Promise<number | undefined> {
  try {
    const r = await fetch(`${base}/api/v1/info`, { signal: AbortSignal.timeout(2000) });
    return r.ok ? ((await r.json()) as { Messages?: number }).Messages : undefined;
  } catch {
    return undefined;
  }
}

async function status(): Promise<void> {
  const n = await messageCount();
  console.log(n === undefined ? 'Mailpit is not running.' : `Mailpit is running: ${n} message${n === 1 ? '' : 's'}. UI ${MAILPIT_UI}, SMTP 127.0.0.1:1025.`);
}

async function main(): Promise<void> {
  const cmd = process.argv[2] ?? 'start';
  if (cmd === 'status') return status();
  if (cmd === 'stop') {
    const r = docker('rm', '-f', MAILPIT_NAME);
    console.log(r.ok ? 'Mailpit stopped.' : `Could not stop Mailpit: ${r.out}`);
    process.exit(r.ok ? 0 : 1);
  }
  if (cmd !== 'start') {
    console.error('Usage: npm run mailpit [-- start|stop|status]');
    process.exit(2);
  }
  if ((await messageCount()) !== undefined) return status();
  docker('rm', '-f', MAILPIT_NAME);
  const r = docker('run', '-d', '--name', MAILPIT_NAME, '-p', '127.0.0.1:1025:1025', '-p', '127.0.0.1:8025:8025', 'axllent/mailpit');
  if (!r.ok) {
    console.error(`Could not start Mailpit (is Docker running?): ${r.out}`);
    process.exit(1);
  }
  for (let i = 0; i < 30; i++) {
    if ((await messageCount()) !== undefined) return status();
    await new Promise((res) => setTimeout(res, 500));
  }
  console.error('Mailpit started but does not answer on 8025.');
  process.exit(1);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
