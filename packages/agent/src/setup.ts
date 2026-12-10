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

const MODELS = [
  { model_id: 'tfy-managed/claude-sonnet-5-5', name: 'sonnet' },
  { model_id: 'tfy-managed/claude-haiku-5-5', name: 'haiku' },
  { model_id: 'tfy-managed/gpt-6.1-sol', name: 'gpt' },
].map((m) => ({ ...m, properties: { context_length: 200000, max_output_tokens: 16000 } }));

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
    models: MODELS,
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
