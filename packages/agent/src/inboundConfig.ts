// Settings shared by the SMTP receiver (inbound.ts) and the inbox poller. Forwarding address: <prefix><workspace>@<domain>.
import path from 'node:path';
import { dataDir } from '../../mcp/src/workspaceData.js';

export const DEFAULT_INBOUND_PORT = 2525;
const LOCAL_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/;

export const inboundDomain = (env: NodeJS.ProcessEnv): string => (env.PAYLOCK_INBOUND_DOMAIN ?? '').trim().toLowerCase();
export const inboundPrefix = (env: NodeJS.ProcessEnv): string => (env.PAYLOCK_INBOUND_PREFIX ?? 'ap-').trim().toLowerCase();
export const inboundDir = (env: NodeJS.ProcessEnv): string => env.PAYLOCK_INBOUND_DIR || path.join(env.PAYLOCK_DATA_DIR || dataDir(), 'inbound');

/** The workspaces that may receive mail. PAYLOCK_INBOUND_WORKSPACES is a comma list; the default is the single workspace "main". */
export function inboundWorkspaces(env: NodeJS.ProcessEnv): string[] {
  const list = (env.PAYLOCK_INBOUND_WORKSPACES ?? env.PAYLOCK_WORKSPACE ?? 'main').split(',').map((w) => w.trim().toLowerCase()).filter((w) => LOCAL_RE.test(w));
  return list.length ? list : ['main'];
}

export const workspaceAddress = (env: NodeJS.ProcessEnv, workspace: string): string => `${inboundPrefix(env)}${workspace}@${inboundDomain(env)}`;

/** True when the address is one of this deployment's workspace addresses. */
export function acceptsRecipient(env: NodeJS.ProcessEnv, address: string): boolean {
  const domain = inboundDomain(env);
  const at = address.lastIndexOf('@');
  if (!domain || at < 1) return false;
  if (address.slice(at + 1).toLowerCase() !== domain) return false;
  const local = address.slice(0, at).toLowerCase();
  return inboundWorkspaces(env).some((w) => local === `${inboundPrefix(env)}${w}`);
}
