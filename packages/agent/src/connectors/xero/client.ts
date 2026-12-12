// Xero HTTP client: token refresh with rotation, 60/min and 5 concurrent limits, back-off on 429, a short GET cache.
// Tokens and secrets never appear in errors or logs.
import { XeroError, type TokenStore, type XeroCreds, type XeroTokens } from './config.js';
import { basicAuth, CONNECTIONS_URL, TOKEN_URL } from './oauth.js';

export const API_BASE = 'https://api.xero.com/api.xro/2.0';
const REFRESH_MARGIN_MS = 60_000;
const MAX_429_RETRIES = 4;
const MAX_WAIT_MS = 120_000;
const CACHE_TTL_MS = 60_000;

export interface ClientDeps {
  store: TokenStore;
  creds: () => XeroCreds;
  fetch?: typeof fetch;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  /** Calls per day before the client refuses. Xero Starter allows 1,000. */
  dailyLimit?: number;
}

interface TokenResponse {
  access_token?: string;
  refresh_token?: string;
  expires_in?: number;
}

export interface RequestOpts {
  query?: Record<string, string | number | undefined>;
  json?: unknown;
  body?: Buffer;
  contentType?: string;
  raw?: boolean;
  noCache?: boolean;
}

function errorText(status: number, bodyText: string): string {
  try {
    const j = JSON.parse(bodyText) as {
      Message?: string; Detail?: string; Title?: string; error?: string;
      Elements?: { ValidationErrors?: { Message?: string }[] }[];
    };
    const v = (j.Elements ?? []).flatMap((e) => (e.ValidationErrors ?? []).map((x) => x.Message ?? '')).filter(Boolean);
    const msg = v.length ? v.join('; ') : j.Message ?? j.Detail ?? j.Title ?? j.error;
    if (msg) return `Xero returned ${status}: ${String(msg).slice(0, 300)}`;
  } catch {
    /* not JSON */
  }
  return `Xero returned ${status}.`;
}

export class XeroClient {
  private fetchFn: typeof fetch;
  private now: () => number;
  private sleep: (ms: number) => Promise<void>;
  private stamps: number[] = [];
  private active = 0;
  private refreshing?: Promise<XeroTokens>;
  private cache = new Map<string, { at: number; data: unknown }>();

  constructor(private deps: ClientDeps) {
    this.fetchFn = deps.fetch ?? fetch;
    this.now = deps.now ?? Date.now;
    this.sleep = deps.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
  }

  get store(): TokenStore {
    return this.deps.store;
  }

  private tokenCall(form: Record<string, string>): Promise<Response> {
    return this.fetchFn(TOKEN_URL, {
      method: 'POST',
      headers: { authorization: basicAuth(this.deps.creds()), 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
      body: new URLSearchParams(form).toString(),
    });
  }

  private async readTokens(res: Response): Promise<TokenResponse & { ok: true }> {
    if (!res.ok) {
      const t = await res.text().catch(() => '');
      const reason = /invalid_grant/.test(t) ? 'The Xero connection expired or was revoked. Connect again.' : `Xero token request failed (${res.status}).`;
      throw new XeroError(reason, 'oauth', res.status);
    }
    const j = (await res.json()) as TokenResponse;
    if (!j.access_token || !j.refresh_token) throw new XeroError('Xero returned no tokens.', 'oauth');
    return { ...j, ok: true };
  }

  /** Swap the callback code for tokens, find the organisation, and store everything. Returns the stored record. */
  async connect(code: string): Promise<XeroTokens> {
    const creds = this.deps.creds();
    const t = await this.readTokens(await this.tokenCall({ grant_type: 'authorization_code', code, redirect_uri: creds.redirectUri }));
    const access = t.access_token!;
    const cr = await this.fetchFn(CONNECTIONS_URL, { headers: { authorization: `Bearer ${access}`, accept: 'application/json' } });
    if (!cr.ok) throw new XeroError(`Could not list Xero organisations (${cr.status}).`, 'http', cr.status);
    const conns = (await cr.json()) as { id?: string; tenantId: string; tenantType?: string; tenantName?: string }[];
    const pick = conns.find((c) => c.tenantType === 'ORGANISATION') ?? conns[0];
    if (!pick) throw new XeroError('No Xero organisation was authorised.', 'oauth');
    const rec: XeroTokens = {
      accessToken: access,
      refreshToken: t.refresh_token!,
      expiresAt: this.now() + (t.expires_in ?? 1800) * 1000,
      tenantId: pick.tenantId,
      tenantName: pick.tenantName ?? '',
      ...(pick.id ? { connectionId: pick.id } : {}),
    };
    this.deps.store.write(rec);
    this.cache.clear();
    return rec;
  }

  /** Refresh tokens rotate: the new one is persisted before the old one is dropped. One refresh at a time. */
  refresh(): Promise<XeroTokens> {
    this.refreshing ??= (async () => {
      const cur = this.deps.store.read();
      if (!cur) throw new XeroError('Xero is not connected.', 'not_connected');
      const t = await this.readTokens(await this.tokenCall({ grant_type: 'refresh_token', refresh_token: cur.refreshToken }));
      const next: XeroTokens = { ...cur, accessToken: t.access_token!, refreshToken: t.refresh_token!, expiresAt: this.now() + (t.expires_in ?? 1800) * 1000 };
      this.deps.store.write(next);
      return next;
    })().finally(() => {
      this.refreshing = undefined;
    });
    return this.refreshing;
  }

  async tokens(): Promise<XeroTokens> {
    const cur = this.deps.store.read();
    if (!cur) throw new XeroError('Xero is not connected.', 'not_connected');
    return cur.expiresAt - this.now() < REFRESH_MARGIN_MS ? this.refresh() : cur;
  }

  private async slot(): Promise<void> {
    for (;;) {
      const t = this.now();
      this.stamps = this.stamps.filter((s) => t - s < 60_000);
      if (this.active < 5 && this.stamps.length < 60) break;
      await this.sleep(this.stamps.length >= 60 ? Math.max(50, this.stamps[0]! + 60_000 - t) : 50);
    }
    this.stamps.push(this.now());
    this.active++;
  }

  private countCall(): void {
    const limit = this.deps.dailyLimit ?? 950;
    const cur = this.deps.store.read();
    if (!cur) return;
    const day = new Date(this.now()).toISOString().slice(0, 10);
    const n = cur.calls?.day === day ? cur.calls.n : 0;
    if (n >= limit) throw new XeroError(`Xero daily call limit reached (${n} of 1,000 used today).`, 'daily_limit');
    this.deps.store.write({ ...cur, calls: { day, n: n + 1 } });
  }

  async request<T = unknown>(method: string, p: string, opts: RequestOpts = {}): Promise<T> {
    const url = new URL(p.startsWith('https://') ? p : `${API_BASE}${p}`);
    for (const [k, v] of Object.entries(opts.query ?? {})) if (v !== undefined) url.searchParams.set(k, String(v));
    const key = `${method} ${url.toString()}`;
    const cacheable = method === 'GET' && !opts.raw && !opts.noCache;
    if (cacheable) {
      const hit = this.cache.get(key);
      if (hit && this.now() - hit.at < CACHE_TTL_MS) return hit.data as T;
    }
    let refreshed = false;
    for (let attempt = 0; ; attempt++) {
      const tk = await this.tokens();
      await this.slot();
      let res: Response;
      try {
        this.countCall();
        const headers: Record<string, string> = {
          authorization: `Bearer ${tk.accessToken}`,
          'xero-tenant-id': tk.tenantId,
          accept: opts.raw ? '*/*' : 'application/json',
        };
        let body: BodyInit | undefined;
        if (opts.body) {
          headers['content-type'] = opts.contentType ?? 'application/octet-stream';
          body = new Uint8Array(opts.body);
        } else if (opts.json !== undefined) {
          headers['content-type'] = 'application/json';
          body = JSON.stringify(opts.json);
        }
        res = await this.fetchFn(url, { method, headers, ...(body !== undefined ? { body } : {}) });
      } finally {
        this.active--;
      }
      if (res.status === 401 && !refreshed) {
        refreshed = true;
        await this.refresh();
        continue;
      }
      if (res.status === 429) {
        if (/day/i.test(res.headers.get('x-rate-limit-problem') ?? '')) throw new XeroError('Xero daily call limit reached.', 'daily_limit', 429);
        if (attempt >= MAX_429_RETRIES) throw new XeroError('Xero is rate limiting this app. Try again in a minute.', 'rate_limited', 429);
        const ra = Number(res.headers.get('retry-after'));
        await this.sleep(Math.min(MAX_WAIT_MS, (Number.isFinite(ra) && ra > 0 ? ra : 2 ** attempt * 5) * 1000));
        continue;
      }
      if (!res.ok) throw new XeroError(errorText(res.status, await res.text().catch(() => '')), 'http', res.status);
      if (method !== 'GET') this.cache.clear();
      if (opts.raw) return Buffer.from(await res.arrayBuffer()) as T;
      const data = (await res.json().catch(() => ({}))) as T;
      if (cacheable) this.cache.set(key, { at: this.now(), data });
      return data;
    }
  }

  get<T = unknown>(p: string, query?: RequestOpts['query']): Promise<T> {
    return this.request<T>('GET', p, query ? { query } : {});
  }

  /** All pages of a list endpoint. `key` is the array property, e.g. "Invoices". */
  async getAll<T>(p: string, key: string, query: Record<string, string | number | undefined> = {}, pageSize = 100): Promise<T[]> {
    const out: T[] = [];
    for (let page = 1; page <= 50; page++) {
      const r = await this.get<Record<string, T[]>>(p, { ...query, page, pageSize });
      const items = r[key] ?? [];
      out.push(...items);
      if (items.length < pageSize) break;
    }
    return out;
  }

  /** Remove the connection at Xero (best effort) and forget the tokens. */
  async disconnect(): Promise<void> {
    const cur = this.deps.store.read();
    if (cur?.connectionId) {
      try {
        const tk = await this.tokens();
        await this.fetchFn(`${CONNECTIONS_URL}/${encodeURIComponent(cur.connectionId)}`, { method: 'DELETE', headers: { authorization: `Bearer ${tk.accessToken}` } });
      } catch {
        /* the local tokens are dropped either way */
      }
    }
    this.deps.store.clear();
    this.cache.clear();
  }
}
