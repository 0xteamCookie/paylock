// OAuth2 authorization code flow helpers. State values live in memory for ten minutes.
import { randomBytes } from 'node:crypto';
import { XERO_SCOPES, type XeroCreds } from './config.js';

export const AUTHORIZE_URL = 'https://login.xero.com/identity/connect/authorize';
export const TOKEN_URL = 'https://identity.xero.com/connect/token';
export const CONNECTIONS_URL = 'https://api.xero.com/connections';
const STATE_TTL_MS = 10 * 60_000;

const states = new Map<string, number>();

export function authorizeUrl(creds: XeroCreds, state: string): string {
  const q = new URLSearchParams({
    response_type: 'code',
    client_id: creds.clientId,
    redirect_uri: creds.redirectUri,
    scope: XERO_SCOPES,
    state,
  });
  return `${AUTHORIZE_URL}?${q.toString()}`;
}

export function createState(now = Date.now()): string {
  for (const [s, at] of states) if (now - at > STATE_TTL_MS) states.delete(s);
  const s = randomBytes(16).toString('hex');
  states.set(s, now);
  return s;
}

/** True once for a state this process issued and that has not expired. */
export function consumeState(state: string | null, now = Date.now()): boolean {
  if (!state) return false;
  const at = states.get(state);
  states.delete(state);
  return at !== undefined && now - at <= STATE_TTL_MS;
}

export function basicAuth(creds: XeroCreds): string {
  return `Basic ${Buffer.from(`${creds.clientId}:${creds.clientSecret}`).toString('base64')}`;
}
