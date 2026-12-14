// data/settings.json: what the user changed in the app. It holds only keys that were set, and overrides env defaults.
// The MCP server reads the same file (rails, limits, packs) when it loads a case and pays.
import path from 'node:path';
import { defaultPolicy, limitFor } from '../../../core/src/policy.js';
import type { Policy } from '../../../core/src/types.js';
import { RAILS, railSetting } from '../../../mcp/src/bank/index.js';
import { readJsonFile, writeJsonFile } from '../../../mcp/src/workspaceData.js';
import { watchdogMsFromEnv } from '../runCase.js';
import { effectiveModel } from '../setup.js';
import { addEvent, file, type WorkspaceCtx } from './ctx.js';
import type { Ccy, Settings } from './types.js';

export const CCYS: Ccy[] = ['INR', 'GBP', 'EUR', 'USD'];
export const DEFAULT_SOURCE = 'samples/global-run';
const MODEL_RE = /^[A-Za-z0-9](?:[A-Za-z0-9._/-]{0,99})$/;
const EMAIL_RE = /^[^\s@,;]+@[^\s@,;]+\.[^\s@,;]+$/;
const CASE_TTL_MS = 30_000;

export type StoredSettings = Partial<Omit<Settings, 'notify'>> & { notify?: Partial<Settings['notify']> };

export function readStored(ctx: WorkspaceCtx): StoredSettings {
  const v = readJsonFile<unknown>(file(ctx, 'settings.json'), {});
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as StoredSettings) : {};
}

export function sourceDir(ctx: WorkspaceCtx, source: string): string | undefined {
  if (!source || source.includes('\0')) return undefined;
  const abs = path.resolve(ctx.repoRoot, source);
  const rel = path.relative(ctx.repoRoot, abs);
  return rel === '' || rel.startsWith('..') || path.isAbsolute(rel) ? undefined : abs;
}

/** Source of the active vendor master: settings, else PAYLOCK_VENDOR_SOURCE, else samples/global-run. */
export function activeSource(ctx: WorkspaceCtx): string {
  return readStored(ctx).schedule?.source || ctx.env.PAYLOCK_VENDOR_SOURCE || DEFAULT_SOURCE;
}

export async function activeCase(ctx: WorkspaceCtx) {
  const dir = sourceDir(ctx, activeSource(ctx));
  if (!dir) return undefined;
  const c = ctx.state.caseCache;
  if (c && c.dir === dir && ctx.now().getTime() - c.at < CASE_TTL_MS) return c.input;
  try {
    const input = await ctx.loadCase(dir);
    ctx.state.caseCache = { dir, at: ctx.now().getTime(), input };
    return input;
  } catch {
    return undefined;
  }
}

function limits(policy: Policy, name: 'dualApprovalLimit' | 'newVendorLimit'): Record<Ccy, number> {
  return Object.fromEntries(CCYS.map((c) => [c, limitFor(policy, name, c) ?? 0])) as Record<Ccy, number>;
}

export async function readSettings(ctx: WorkspaceCtx): Promise<Settings> {
  const s = readStored(ctx);
  const policy = (await activeCase(ctx))?.policy ?? defaultPolicy();
  const rails = Object.fromEntries(CCYS.map((c) => [c, s.railsByCurrency?.[c] ?? railSetting(c, ctx.env)])) as Record<Ccy, string>;
  const demoEnv = ctx.env.PAYLOCK_DEMO?.trim().toLowerCase();
  const out: Settings = {
    workspaceName: s.workspaceName?.trim() || ctx.env.PAYLOCK_WORKSPACE_NAME?.trim() || 'Paylock workspace',
    demo: s.demo ?? (demoEnv ? ['1', 'true', 'yes'].includes(demoEnv) : false),
    defaultModel: s.defaultModel ?? effectiveModel().replace(/^tfgateway\//, ''),
    railsByCurrency: rails,
    countryPacks: s.countryPacks ?? policy.countryPacks,
    homeCountry: s.homeCountry ?? policy.homeCountry,
    dualApprovalLimit: { ...limits(policy, 'dualApprovalLimit'), ...s.dualApprovalLimit },
    newVendorLimit: { ...limits(policy, 'newVendorLimit'), ...s.newVendorLimit },
    watchdogSeconds: s.watchdogSeconds ?? watchdogMsFromEnv(ctx.env) / 1000,
    notify: {
      email: s.notify?.email ?? (ctx.env.PAYLOCK_NOTIFY_EMAIL ?? '').split(',').map((e) => e.trim()).filter(Boolean),
      slack: s.notify?.slack ?? false,
      inApp: true,
    },
  };
  if (s.schedule) out.schedule = s.schedule;
  return out;
}

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

function ccyRecord(v: unknown, name: string, check: (x: unknown) => string | undefined): { value?: Record<string, unknown>; error?: string } {
  if (!isObj(v)) return { error: `${name} must be an object keyed by currency.` };
  const out: Record<string, unknown> = {};
  for (const [k, x] of Object.entries(v)) {
    if (!(CCYS as string[]).includes(k)) return { error: `${name}: ${k} is not a supported currency.` };
    const e = check(x);
    if (e) return { error: `${name}.${k}: ${e}` };
    out[k] = x;
  }
  return { value: out };
}

/** Validates a partial update. Returns what to store, or an error message. */
export function validatePatch(ctx: WorkspaceCtx, body: Record<string, unknown>): { patch?: StoredSettings; error?: string } {
  const p: StoredSettings = {};
  for (const [k, v] of Object.entries(body)) {
    switch (k) {
      case 'workspaceName': {
        const n = typeof v === 'string' ? v.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim() : '';
        if (!n || n.length > 80) return { error: 'workspaceName must be 1 to 80 characters.' };
        p.workspaceName = n;
        break;
      }
      case 'demo':
        if (typeof v !== 'boolean') return { error: 'demo must be true or false.' };
        p.demo = v;
        break;
      case 'defaultModel':
        if (typeof v !== 'string' || !MODEL_RE.test(v) || v.includes('..')) return { error: 'defaultModel must be a model name from GET /models.' };
        p.defaultModel = v;
        break;
      case 'railsByCurrency': {
        const r = ccyRecord(v, k, (x) => (typeof x === 'string' ? undefined : 'must be a rail name.'));
        if (r.error) return { error: r.error };
        for (const [c, rail] of Object.entries(r.value!) as [Ccy, string][]) {
          const name = rail.trim().toLowerCase();
          if (name !== 'mock' && !RAILS[c].includes(name)) return { error: `railsByCurrency.${c}: ${rail} is not a rail for ${c}.` };
          (p.railsByCurrency ??= {} as Record<Ccy, string>)[c] = name;
        }
        break;
      }
      case 'countryPacks':
        if (!Array.isArray(v) || !v.every((x) => typeof x === 'string' && /^[A-Za-z]{2}$/.test(x))) return { error: 'countryPacks must be a list of two-letter country codes.' };
        p.countryPacks = [...new Set(v.map((x: string) => x.toUpperCase()))];
        break;
      case 'homeCountry':
        if (typeof v !== 'string' || !/^[A-Za-z]{2}$/.test(v)) return { error: 'homeCountry must be a two-letter country code.' };
        p.homeCountry = v.toUpperCase();
        break;
      case 'dualApprovalLimit':
      case 'newVendorLimit': {
        const r = ccyRecord(v, k, (x) => (Number.isInteger(x) && (x as number) >= 0 ? undefined : 'must be a whole number of minor units, 0 or more.'));
        if (r.error) return { error: r.error };
        p[k] = r.value as Record<Ccy, number>;
        break;
      }
      case 'watchdogSeconds':
        if (typeof v !== 'number' || !Number.isFinite(v) || v < 0 || v > 24 * 3600) return { error: 'watchdogSeconds must be a number from 0 to 86400. 0 turns the watchdog off.' };
        p.watchdogSeconds = v;
        break;
      case 'notify': {
        if (!isObj(v)) return { error: 'notify must be an object.' };
        const n: NonNullable<StoredSettings['notify']> = {};
        if (v.email !== undefined) {
          if (!Array.isArray(v.email) || !v.email.every((e) => typeof e === 'string' && EMAIL_RE.test(e.trim())) || v.email.length > 20) return { error: 'notify.email must be a list of email addresses.' };
          n.email = [...new Set((v.email as string[]).map((e) => e.trim()))];
        }
        if (v.slack !== undefined) {
          if (typeof v.slack !== 'boolean') return { error: 'notify.slack must be true or false.' };
          n.slack = v.slack;
        }
        if (v.inApp !== undefined && v.inApp !== true) return { error: 'notify.inApp is always true.' };
        p.notify = n;
        break;
      }
      case 'schedule':
        if (v === null) { p.schedule = undefined; break; }
        if (!isObj(v) || typeof v.cron !== 'string' || !/^\S+(\s+\S+){4}$/.test(v.cron.trim()) || typeof v.source !== 'string') return { error: 'schedule must be {cron, source}, with a 5-field cron.' };
        if (!sourceDir(ctx, v.source)) return { error: 'schedule.source must be a folder inside the Paylock repo.' };
        p.schedule = { cron: v.cron.trim(), source: v.source };
        break;
      default:
        return { error: `Unknown setting: ${k}.` };
    }
  }
  return { patch: p };
}

export function updateSettings(ctx: WorkspaceCtx, patch: StoredSettings): void {
  const cur = readStored(ctx);
  const next: StoredSettings = { ...cur };
  for (const [k, v] of Object.entries(patch)) {
    const key = k as keyof StoredSettings;
    if (key === 'schedule') { if (v === undefined) delete next.schedule; else next.schedule = v as Settings['schedule']; continue; }
    if (isObj(v) && isObj(next[key])) (next as Record<string, unknown>)[key] = { ...(next[key] as object), ...v };
    else (next as Record<string, unknown>)[key] = v;
  }
  writeJsonFile(file(ctx, 'settings.json'), next);
  ctx.state.caseCache = undefined;
  addEvent(ctx, { actor: 'user', action: 'settings_changed', detail: `Changed ${Object.keys(patch).join(', ')}.` });
}
