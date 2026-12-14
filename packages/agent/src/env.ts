// Loads dev secrets. Paylock's root .env wins; the earlier project's .env is a dev-only fallback.
// Values are only ever put in process.env, never logged.

import { existsSync, readFileSync } from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';

export const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const FALLBACK_ENV = path.resolve(REPO_ROOT, '..', 'forge-hk', '.env');

function parse(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq < 1) continue;
    const key = line.slice(0, eq).trim();
    let val = line.slice(eq + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) val = val.slice(1, -1);
    out[key] = val;
  }
  return out;
}

let loaded = false;

/** Load .env into process.env without overriding values that are already set. */
export function loadEnv(): void {
  if (loaded) return;
  loaded = true;
  const file = existsSync(path.join(REPO_ROOT, '.env')) ? path.join(REPO_ROOT, '.env') : FALLBACK_ENV;
  if (!existsSync(file)) return;
  for (const [k, v] of Object.entries(parse(readFileSync(file, 'utf8')))) {
    if (v && process.env[k] === undefined) process.env[k] = v;
  }
}
