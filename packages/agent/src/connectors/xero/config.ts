// Xero connector settings: credentials from env, the data folder, and the token file (data/xero-tokens.json, mode 600).
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import * as path from 'node:path';
import { REPO_ROOT } from '../../env.js';

export const XERO_SCOPES = 'openid profile email offline_access accounting.invoices accounting.payments accounting.contacts accounting.attachments accounting.settings.read';
export const DEFAULT_REDIRECT = 'http://localhost:8798/connect/xero/callback';
export const SUPPORTED_CURRENCIES = ['GBP', 'EUR', 'USD'] as const;

export class XeroError extends Error {
  constructor(
    message: string,
    readonly code: 'not_configured' | 'not_connected' | 'http' | 'rate_limited' | 'daily_limit' | 'oauth',
    readonly status?: number,
  ) {
    super(message);
  }
}

export interface XeroCreds {
  clientId: string;
  clientSecret: string;
  redirectUri: string;
}

export function xeroCreds(env: NodeJS.ProcessEnv = process.env): XeroCreds {
  const clientId = env.XERO_CLIENT_ID?.trim();
  const clientSecret = env.XERO_CLIENT_SECRET?.trim();
  if (!clientId || !clientSecret) throw new XeroError('XERO_CLIENT_ID and XERO_CLIENT_SECRET are not set.', 'not_configured');
  return { clientId, clientSecret, redirectUri: env.XERO_REDIRECT_URI?.trim() || DEFAULT_REDIRECT };
}

export function dataDir(env: NodeJS.ProcessEnv = process.env): string {
  return env.PAYLOCK_DATA_DIR?.trim() || path.join(REPO_ROOT, 'data');
}

export interface XeroTokens {
  accessToken: string;
  refreshToken: string;
  /** Epoch ms when the access token stops working. */
  expiresAt: number;
  tenantId: string;
  tenantName: string;
  connectionId?: string;
  lastSync?: string;
  calls?: { day: string; n: number };
}

export class TokenStore {
  constructor(readonly file: string) {}

  read(): XeroTokens | undefined {
    try {
      const v = JSON.parse(readFileSync(this.file, 'utf8')) as Partial<XeroTokens>;
      return v.refreshToken && v.tenantId ? (v as XeroTokens) : undefined;
    } catch {
      return undefined;
    }
  }

  /** Writes atomically with mode 600. Refresh tokens rotate on every use, so every change goes through here. */
  write(t: XeroTokens): void {
    mkdirSync(path.dirname(this.file), { recursive: true });
    const tmp = `${this.file}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify(t, null, 2), { mode: 0o600 });
    chmodSync(tmp, 0o600);
    renameSync(tmp, this.file);
  }

  update(patch: Partial<XeroTokens>): void {
    const cur = this.read();
    if (cur) this.write({ ...cur, ...patch });
  }

  clear(): void {
    if (existsSync(this.file)) rmSync(this.file);
  }
}

export function tokenStore(dir = dataDir()): TokenStore {
  return new TokenStore(path.join(dir, 'xero-tokens.json'));
}
