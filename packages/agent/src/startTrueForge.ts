// Starts and stops the pinned TrueForge release as a child process. Data lives under .trueforge/.
// If a TrueForge already answers on the port it is used and left alone.
// Adapted from the earlier project's server manager (Apache-2.0, same team).

import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { mkdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import * as path from 'node:path';
import { REPO_ROOT } from './env.js';

export const TRUEFORGE_VERSION = '0.189.0';
export const TRUEFORGE_PORT = 8790;
export const TRUEFORGE_URL = `http://127.0.0.1:${TRUEFORGE_PORT}`;
export const TRUEFORGE_DATA_DIR = process.env.PAYLOCK_TRUEFORGE_DIR || path.join(REPO_ROOT, '.trueforge');

const TRUEFORGE_PACKAGE = '@truefoundry/trueforge';

/** Locate the installed TrueForge: its package root, installed version and CLI entry. Throws when it is not installed. */
export function resolveTrueForge(): { root: string; version: string; entry: string } {
  const pkgJson = createRequire(import.meta.url).resolve(`${TRUEFORGE_PACKAGE}/package.json`);
  const root = path.dirname(pkgJson);
  const pkg = JSON.parse(readFileSync(pkgJson, 'utf8')) as { version: string; bin?: string | Record<string, string> };
  const bin = typeof pkg.bin === 'string' ? pkg.bin : (pkg.bin?.trueforge ?? Object.values(pkg.bin ?? {})[0]);
  if (!bin) throw new Error(`${TRUEFORGE_PACKAGE} has no bin entry`);
  return { root, version: pkg.version, entry: path.join(root, bin) };
}

export type ServerState = 'idle' | 'starting' | 'running' | 'external' | 'failed';

export interface StartOptions {
  port?: number;
  dataDir?: string;
  log?: (line: string) => void;
  readyTimeoutMs?: number;
}

let proc: ChildProcess | undefined;
let state: ServerState = 'idle';
let pending: Promise<ServerState> | undefined;

export function trueforgeState(): ServerState {
  return state;
}

async function reachable(url: string): Promise<boolean> {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(2000) });
    return res.status < 500;
  } catch {
    return false;
  }
}

/** Make sure a TrueForge answers on the port; start one when none does. Concurrent calls share one start. */
export function startTrueForge(opts: StartOptions = {}): Promise<ServerState> {
  pending ??= doStart(opts).finally(() => (pending = undefined));
  return pending;
}

async function doStart(opts: StartOptions): Promise<ServerState> {
  const port = opts.port ?? TRUEFORGE_PORT;
  const dir = opts.dataDir ?? TRUEFORGE_DATA_DIR;
  const log = opts.log ?? ((l) => console.log(l));
  const url = `http://127.0.0.1:${port}`;
  if (await reachable(url)) {
    state = proc ? 'running' : 'external';
    return state;
  }
  if (!proc) {
    mkdirSync(dir, { recursive: true });
    const win = process.platform === 'win32';
    let entry: string;
    try {
      entry = resolveTrueForge().entry;
    } catch (e) {
      log(`TrueForge ${TRUEFORGE_VERSION} is not installed (run npm ci): ${(e as Error).message}`);
      state = 'failed';
      return state;
    }
    log(`starting TrueForge ${TRUEFORGE_VERSION} on 127.0.0.1:${port} (data: ${dir})`);
    state = 'starting';
    // Run the installed CLI with this Node, so there is no npx, no download and no .cmd shim on any platform.
    const child = spawn(process.execPath, [entry, '--port', String(port)], {
      cwd: dir,
      env: {
        ...process.env,
        HOST: '127.0.0.1',
        OUTBOUND_URL_ALLOWED_HOSTS: '["127.0.0.1"]',
        SQLITE_PATH: path.join(dir, 'trueforge.db'),
      },
      windowsHide: true,
      detached: !win,
    });
    proc = child;
    const pipe = (chunk: Buffer) =>
      chunk
        .toString()
        .split(/\r?\n/)
        .filter((l) => l.trim())
        .forEach((l) => log(`[trueforge] ${l}`));
    child.stdout?.on('data', pipe);
    child.stderr?.on('data', pipe);
    child.on('error', (e) => {
      log(`Could not start TrueForge: ${e.message}`);
      if (proc === child) proc = undefined;
      state = 'failed';
    });
    child.on('exit', (code, signal) => {
      log(`TrueForge exited (${signal ?? `code ${code}`})`);
      if (proc !== child) return;
      proc = undefined;
      if (state !== 'idle') state = 'failed';
    });
  }
  const until = Date.now() + (opts.readyTimeoutMs ?? 180_000);
  while (Date.now() < until) {
    if (state === 'failed') return state;
    if (await reachable(url)) {
      log('TrueForge is ready');
      state = 'running';
      return state;
    }
    await new Promise((r) => setTimeout(r, 1500));
  }
  state = 'failed';
  return state;
}

/** Stop the TrueForge this process started. An external one is left alone. */
export function stopTrueForge(): void {
  const child = proc;
  proc = undefined;
  state = 'idle';
  if (!child?.pid) return;
  try {
    if (process.platform === 'win32') spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true });
    else process.kill(-child.pid, 'SIGTERM'); // detached made the child a process-group leader
  } catch {
    child.kill();
  }
}

// Clean up on exit and on signals, so a Ctrl+C or kill of the parent never leaves TrueForge running.
process.on('exit', stopTrueForge);

// `npm run trueforge` starts it and keeps running until Ctrl+C.
if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(import.meta.filename)) {
  const s = await startTrueForge();
  console.log(`TrueForge: ${s} at ${TRUEFORGE_URL}`);
  if (s === 'failed') process.exit(1);
  for (const sig of ['SIGINT', 'SIGTERM'] as const) {
    process.on(sig, () => {
      stopTrueForge();
      process.exit(0);
    });
  }
  await new Promise(() => {});
}
