// One-time TrueForge setup: model provider, the Paylock MCP server, an optional sandbox, and the agent.

import { readFileSync } from 'node:fs';
import * as path from 'node:path';
import { REPO_ROOT, loadEnv } from './env.js';
import { TrueForgeClient } from './trueforgeClient.js';

export const AGENT_NAME = 'paylock-agent';
export const MCP_NAME = 'paylock';
export function mcpUrl(): string {
  loadEnv();
  return `http://127.0.0.1:${process.env.PAYLOCK_MCP_PORT || 8787}/mcp`;
}
export const PROVIDER_NAME = 'tfgateway';

// Short aliases kept stable for the manifest; every other gateway chat model is registered by its own name.
const ALIASES: Record<string, string> = {
  'tfy-managed/claude-sonnet-5-5': 'sonnet',
  'tfy-managed/claude-haiku-5-5': 'haiku',
  'tfy-managed/gpt-6.1-sol': 'gpt',
};
const NOT_CHAT = /embedding|ocr|^tfy-managed\/jev-/i;
const PROPS = { context_length: 200000, max_output_tokens: 16000 };

/** TrueForge model names are lowercase letters, digits and hyphens. */
export function gatewayModelName(id: string): string {
  return ALIASES[id] ?? id.replace(/^[^/]+\//, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
}

/** Turn "haiku", "claude-haiku-5-5", "tfy-managed/claude-haiku-5-5" or "tfgateway/haiku" into "tfgateway/<name>". */
export function resolveAgentModel(model: string): string {
  if (model.startsWith(`${PROVIDER_NAME}/`)) return model;
  return `${PROVIDER_NAME}/${model.includes('/') ? gatewayModelName(model) : (ALIASES[`tfy-managed/${model}`] ?? gatewayModelName(model))}`;
}

/** Gateway chat model ids: the aliases plus whatever the gateway lists. Falls back to the aliases if it is unreachable. */
export async function gatewayModelIds(host: string, key: string): Promise<string[]> {
  let ids = Object.keys(ALIASES);
  try {
    const r = await fetch(`${host}/api/llm/models`, { headers: { Authorization: `Bearer ${key}`, 'User-Agent': 'paylock' }, signal: AbortSignal.timeout(15000) });
    if (r.ok) {
      const listed = ((await r.json()) as { data?: { id: string }[] }).data?.map((m) => m.id).filter((id) => !NOT_CHAT.test(id)) ?? [];
      ids = [...new Set([...ids, ...listed])];
    }
  } catch { /* gateway list unavailable: register the aliases only */ }
  return ids;
}

async function gatewayModels(host: string, key: string): Promise<{ model_id: string; name: string; properties: typeof PROPS }[]> {
  return (await gatewayModelIds(host, key)).map((id) => ({ model_id: id, name: gatewayModelName(id), properties: PROPS }));
}

export interface ModelChoice {
  name: string;
  id: string;
}

/** The registered models as {name, id}: name is what a run asks for, id is the gateway id. */
export async function listModels(): Promise<ModelChoice[]> {
  loadEnv();
  const host = process.env.TF_HOST?.replace(/\/+$/, '');
  const key = process.env.TF_API_KEY;
  const ids = host && key ? await gatewayModelIds(host, key) : Object.keys(ALIASES);
  return ids.map((id) => ({ name: gatewayModelName(id), id }));
}

/** Per-run choice, else PAYLOCK_MODEL from the environment, else undefined (use the manifest default). */
export function chosenModel(perRun?: string): string | undefined {
  loadEnv();
  return perRun?.trim() || process.env.PAYLOCK_MODEL?.trim() || undefined;
}

/** The model a run will use, as "tfgateway/<name>". */
export function effectiveModel(perRun?: string, file?: string): string {
  const m = chosenModel(perRun);
  if (m) return resolveAgentModel(m);
  return String((readAgentFile(file).manifest.model as { name?: string } | undefined)?.name ?? '');
}

/** Register the model gateway as a custom provider. Keys come from the environment and are not printed. */
export async function registerProvider(tf: TrueForgeClient): Promise<void> {
  loadEnv();
  const host = process.env.TF_HOST?.replace(/\/+$/, '');
  const key = process.env.TF_API_KEY;
  if (!host || !key) throw new Error('TF_HOST and TF_API_KEY must be set (root .env).');
  await tf.upsertSetting('/api/v1/settings/model-providers', 'Register model provider', {
    type: 'custom',
    name: PROVIDER_NAME,
    base_url: `${host}/api/llm`,
    auth: { api_key: key },
    models: await gatewayModels(host, key),
  });
}

/** Register an MCP server (by default the Paylock one). TrueForge replaces a server of the same name. */
export async function registerMcp(tf: TrueForgeClient, name = MCP_NAME, url = mcpUrl(), description = 'Paylock payment-run tools'): Promise<void> {
  await tf.putSetting('/api/v1/settings/mcp-servers', `Register MCP server '${name}'`, { type: 'remote', name, url, description });
}

/** Optional: connect the Daytona sandbox when a key is present. Returns whether it was configured. Never required. */
export async function registerSandbox(tf: TrueForgeClient): Promise<boolean> {
  loadEnv();
  const key = process.env.DAYTONA_API_KEY ?? process.env.DAYTON_API_KEY;
  if (!key) return false;
  try {
    await tf.putSetting('/api/v1/settings/sandbox-providers', 'Register sandbox provider', {
      type: 'daytona',
      auth: { api_key: key },
      exec_timeout_ms: 60_000,
      auto_stop_interval_in_minutes: 5,
      auto_archive_interval_in_minutes: 60,
      auto_delete_interval_in_minutes: 7200,
    });
    return true;
  } catch {
    return false;
  }
}

export interface AgentFile {
  name: string;
  description: string;
  manifest: Record<string, unknown>;
}

export function readAgentFile(file = path.join(REPO_ROOT, 'agent', 'paylock-agent.json')): AgentFile {
  return JSON.parse(readFileSync(file, 'utf8')) as AgentFile;
}

/** Create or update the Paylock agent from agent/paylock-agent.json. */
export async function ensureAgent(tf: TrueForgeClient, file?: string): Promise<AgentFile> {
  const a = readAgentFile(file);
  await tf.upsertAgent(a.name, a.description, a.manifest);
  return a;
}

/** Everything in order. The sandbox is best effort. */
export async function setupAll(tf: TrueForgeClient, log: (l: string) => void = () => {}): Promise<void> {
  await registerProvider(tf);
  log('provider registered');
  await registerMcp(tf);
  log('MCP server registered');
  if (await registerSandbox(tf)) log('sandbox provider registered');
  await ensureAgent(tf);
  log('agent ready');
}

/**
 * Name of the registered agent to run for a model. No model, or the manifest's own model: the normal agent, no copy.
 * Otherwise a copy of the agent with that model is registered under its own name. model is an alias ("haiku") or a gateway id.
 * agent/paylock-agent.json is not touched.
 */
export async function ensureAgentForModel(model: string | undefined, tf: TrueForgeClient, file?: string): Promise<string> {
  const a = readAgentFile(file);
  const base = (a.manifest.model as Record<string, unknown> | undefined) ?? {};
  const resolved = model?.trim() ? resolveAgentModel(model.trim()) : undefined;
  // Re-send the manifest every run: TrueForge keeps whatever was registered last, so a changed default
  // model or prompt would otherwise never reach runs that use the default agent.
  if (!resolved || resolved === base.name) {
    await tf.upsertAgent(a.name, a.description, a.manifest);
    return a.name;
  }
  await registerProvider(tf);
  const name = `${a.name}-${resolved.replace(/^[^/]*\//, '').replace(/[^a-z0-9]+/gi, '-').replace(/^-|-$/g, '').toLowerCase()}`;
  await tf.upsertAgent(name, `${a.description} (model ${resolved})`, { ...a.manifest, model: { ...base, name: resolved } });
  return name;
}
