// Small TrueForge client: plain REST for settings and agents, the official SDK for turn streams.
// Adapted from the earlier project's client (Apache-2.0, same team).

import { TrueForge } from '@truefoundry/trueforge-sdk';

export type RawEvent = { type: string; id?: string; [key: string]: unknown };
type Rec = Record<string, unknown>;
type SessionsApi = TrueForge['sessions'];

export const rec = (v: unknown): Rec => (v && typeof v === 'object' ? (v as Rec) : {});

export class TrueForgeHttpError extends Error {
  constructor(message: string, readonly status: number, readonly body?: unknown) {
    super(message);
    this.name = 'TrueForgeHttpError';
  }
}

function bodyMessage(body: unknown): string | undefined {
  const b = rec(body);
  const err = rec(b.error);
  if (typeof err.message === 'string') return err.message;
  if (typeof b.message === 'string') return b.message;
  return undefined;
}

export type ApprovalDecision = { status: 'allow' } | { status: 'deny'; reason: string };

/** A part of a user message: text, or a file as a data URI. */
export type UserPart = { type: 'text'; text: string } | { type: 'file'; name: string; data: string };

export class TrueForgeClient {
  readonly baseUrl: string;
  private readonly sdk: TrueForge;

  constructor(baseUrl = 'http://127.0.0.1:8790') {
    this.baseUrl = baseUrl.replace(/\/+$/, '');
    this.sdk = new TrueForge({ baseUrl: this.baseUrl });
  }

  async http(method: string, path: string, body?: unknown, timeoutMs = 15_000): Promise<{ status: number; data: unknown }> {
    const res = await fetch(`${this.baseUrl}${path}`, {
      method,
      headers: body !== undefined ? { 'content-type': 'application/json' } : undefined,
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(timeoutMs),
    });
    const text = await res.text();
    let data: unknown;
    if (text) {
      try {
        data = JSON.parse(text);
      } catch {
        data = text;
      }
    }
    return { status: res.status, data };
  }

  private fail(what: string, status: number, data: unknown): never {
    throw new TrueForgeHttpError(`${what} failed (${status}): ${bodyMessage(data) ?? JSON.stringify(data)}`, status, data);
  }

  /** POST the manifest, or PUT it when the item exists (409). */
  async upsertSetting(path: string, what: string, manifest: unknown): Promise<void> {
    const post = await this.http('POST', path, { manifest });
    if (post.status >= 200 && post.status < 300) return;
    if (post.status !== 409) this.fail(what, post.status, post.data);
    const put = await this.http('PUT', path, { manifest });
    if (put.status < 200 || put.status >= 300) this.fail(what, put.status, put.data);
  }

  async putSetting(path: string, what: string, manifest: unknown): Promise<void> {
    const put = await this.http('PUT', path, { manifest });
    if (put.status < 200 || put.status >= 300) this.fail(what, put.status, put.data);
  }

  async getAgent(name: string): Promise<{ id: string; name: string } | undefined> {
    let token: string | undefined;
    for (let page = 0; page < 20; page++) {
      const q = new URLSearchParams({ limit: '100' });
      if (token) q.set('page_token', token);
      const { status, data } = await this.http('GET', `/api/v1/agents?${q}`);
      if (status !== 200) this.fail('List agents', status, data);
      const rows = rec(data).data;
      const hit = (Array.isArray(rows) ? (rows as { id: string; name: string }[]) : []).find((a) => a.name === name);
      if (hit) return hit;
      const next = rec(rec(data).pagination).next_page_token;
      if (typeof next !== 'string' || !next) return undefined;
      token = next;
    }
    return undefined;
  }

  async upsertAgent(name: string, description: string, manifest: unknown): Promise<void> {
    const post = await this.http('POST', '/api/v1/agents', { name, description, manifest });
    if (post.status >= 200 && post.status < 300) return;
    if (post.status !== 409) this.fail(`Register agent '${name}'`, post.status, post.data);
    const existing = await this.getAgent(name);
    if (!existing) this.fail(`Update agent '${name}'`, 409, post.data);
    const put = await this.http('PUT', `/api/v1/agents/${encodeURIComponent(existing.id)}`, { description, manifest });
    if (put.status < 200 || put.status >= 300) this.fail(`Update agent '${name}'`, put.status, put.data);
  }

  /** Create a session from a registered agent name, or from an inline spec. */
  async createSession(agent: { name: string } | { spec: unknown }, metadata?: Record<string, string>): Promise<string> {
    const res: unknown = await this.sdk.sessions.create({ agent, ...(metadata ? { metadata } : {}) } as unknown as Parameters<SessionsApi['create']>[0]);
    const id = rec(rec(res).data).id ?? rec(res).id;
    if (typeof id !== 'string') throw new Error('TrueForge returned no session id');
    return id;
  }

  async *streamTurn(sessionId: string, content: string | UserPart[], signal?: AbortSignal): AsyncIterable<RawEvent> {
    const req = { input: [{ type: 'user.message', content }], stream: true };
    const stream = (await this.sdk.sessions.createTurnStream(sessionId, req as unknown as Parameters<SessionsApi['createTurnStream']>[1], {
      abortSignal: signal,
    })) as unknown as AsyncIterable<RawEvent>;
    yield* stream;
  }

  async *subscribe(sessionId: string, turnId: string, afterEventId?: string, signal?: AbortSignal): AsyncIterable<RawEvent> {
    const req: Rec = afterEventId ? { afterEventId } : {};
    const stream = (await this.sdk.sessions.subscribeToTurn(sessionId, turnId, req as unknown as Parameters<SessionsApi['subscribeToTurn']>[2], {
      abortSignal: signal,
    })) as unknown as AsyncIterable<RawEvent>;
    yield* stream;
  }

  async approve(sessionId: string, turnId: string, threadId: string, toolCallId: string, decision: ApprovalDecision): Promise<void> {
    await this.sdk.sessions.createTurnEvents(sessionId, turnId, {
      events: [{ type: 'user.tool_approval', threadId, toolCallId, approval: decision }],
    } as unknown as Parameters<SessionsApi['createTurnEvents']>[2]);
  }

  async cancel(sessionId: string): Promise<void> {
    await this.sdk.sessions.cancel(sessionId, {} as Parameters<SessionsApi['cancel']>[1]);
  }
}
