// Workspace data shared by the agent API and the MCP server: data/settings.json (what the user changed in the app) and
// data/vendor-flags.json (vendors flagged by the forwarding inbox). Both are small JSON files; missing means "nothing set".
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { CaseInput, Currency, Policy, VendorWatchFlag } from '../../core/src/types.js';

const CCYS: Currency[] = ['INR', 'GBP', 'EUR', 'USD'];

/** The parts of data/settings.json that change how a run is loaded and paid. Only keys the user set are present. */
export interface StoredSettings {
  railsByCurrency?: Partial<Record<Currency, string>>;
  countryPacks?: string[];
  homeCountry?: string;
  dualApprovalLimit?: Partial<Record<Currency, number>>;
  newVendorLimit?: Partial<Record<Currency, number>>;
}

export function dataDir(): string {
  return process.env.PAYLOCK_DATA_DIR || path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'data');
}

/** Where the product workspace keeps its runs. The CLI and eval keep PAYLOCK_RUNS_DIR (default ./.runs). */
export function workspaceRunsDir(env: NodeJS.ProcessEnv = process.env, dir = dataDir()): string {
  return env.PAYLOCK_WORKSPACE_RUNS_DIR?.trim() || path.join(dir, 'runs');
}

export function readJsonFile<T>(file: string, fallback: T): T {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8')) as T;
  } catch {
    return fallback;
  }
}

export function writeJsonFile(file: string, value: unknown): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2));
  fs.renameSync(tmp, file);
}

export const settingsFile = (dir = dataDir()): string => path.join(dir, 'settings.json');
export const vendorFlagsFile = (dir = dataDir()): string => path.join(dir, 'vendor-flags.json');

export function readStoredSettings(dir = dataDir()): StoredSettings & Record<string, unknown> {
  const v = readJsonFile<unknown>(settingsFile(dir), {});
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as StoredSettings & Record<string, unknown>) : {};
}

export function readVendorFlags(dir = dataDir()): VendorWatchFlag[] {
  const v = readJsonFile<unknown>(vendorFlagsFile(dir), []);
  return Array.isArray(v) ? (v as VendorWatchFlag[]) : [];
}

/** process.env with the payout rails the user chose in settings (PAYLOCK_BANK for INR, PAYLOCK_BANK_<CCY> for the rest). */
export function effectiveEnv(dir = dataDir(), base: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const rails = readStoredSettings(dir).railsByCurrency;
  if (!rails) return base;
  const env = { ...base };
  for (const c of CCYS) {
    const r = rails[c]?.trim().toLowerCase();
    if (r) env[c === 'INR' ? 'PAYLOCK_BANK' : `PAYLOCK_BANK_${c}`] = r;
  }
  return env;
}

/** Settings limits, packs and home country laid over a policy. Only values the user set replace anything. */
export function applyWorkspacePolicy(policy: Policy, s: StoredSettings): Policy {
  const out: Policy = { ...policy, currencyLimits: structuredClone(policy.currencyLimits ?? {}) };
  if (s.homeCountry) out.homeCountry = s.homeCountry.toUpperCase();
  if (s.countryPacks) out.countryPacks = s.countryPacks.map((p) => p.toUpperCase());
  for (const name of ['dualApprovalLimit', 'newVendorLimit'] as const) {
    for (const [c, v] of Object.entries(s[name] ?? {}) as [Currency, number][]) {
      // 0 is what the Settings form shows for an unset limit, so it means "no limit set".
      if (!Number.isInteger(v) || v <= 0) continue;
      if (c === 'INR') out[name] = v;
      else out.currencyLimits[name] = { ...out.currencyLimits[name], [c]: v };
    }
  }
  return out;
}

/** What load_case adds to a freshly loaded case: the user's policy settings and the vendors flagged between runs. */
export function applyWorkspaceOverlay(input: CaseInput, dir = dataDir()): CaseInput {
  const flags = readVendorFlags(dir);
  const out: CaseInput = { ...input, policy: applyWorkspacePolicy(input.policy, readStoredSettings(dir)) };
  if (flags.length) out.vendorFlags = flags;
  return out;
}
