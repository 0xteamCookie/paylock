import type { Api, AuditEntry, CaseEntry, InboxItem, Page, RunSummary, WorkspacePayout, ResultPayload, RunEvent, Settings, Vendor, XeroStatus } from './types';
import { ApiDown, NoSession, NotSignedIn } from './errors';
import { cursorQuery, type CursorPage, type CursorParams } from '../components/usePaginatedQuery';

const BASE = '/api';

/** fetch that reports an unreachable API (no answer, or the dev proxy's 502 to 504) as ApiDown. */
async function call(input: string, init?: RequestInit): Promise<Response> {
  let res: Response;
  try {
    res = await fetch(input, init);
  } catch (e) {
    if (e instanceof DOMException && e.name === 'AbortError') throw e;
    throw new ApiDown();
  }
  if (res.status === 502 || res.status === 503 || res.status === 504) throw new ApiDown();
  if ((res.status === 401 || res.status === 403) && !input.includes('/auth/')) {
    const body = await res.clone().json().catch(() => ({})) as { error?: string };
    if (res.status === 401 || /invite/i.test(body.error ?? '')) throw new NotSignedIn(res.status === 403, body.error ?? 'Sign in to continue.');
  }
  return res;
}

/** Better Auth answers errors as {message, code}. */
async function authCall(p: string, body: unknown): Promise<void> {
  const res = await call(`${BASE}/auth${p}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  if (res.ok) return;
  const b = await res.json().catch(() => ({})) as { message?: string; code?: string };
  throw Object.assign(new Error(b.message || 'Something went wrong. Try again.'), { code: b.code, status: res.status });
}

async function j<T>(res: Response): Promise<T> {
  if (!res.ok) throw new Error(`${res.status} ${res.statusText}: ${(await res.text()).slice(0, 200)}`);
  return (await res.json()) as T;
}
const get = async <T>(p: string): Promise<T> => j<T>(await call(`${BASE}${p}`));
const send = async <T>(method: string, p: string, body: unknown): Promise<T> =>
  j<T>(await call(`${BASE}${p}`, { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }));
const qs = (o: Record<string, string | undefined>) => {
  const s = new URLSearchParams(Object.entries(o).filter((e): e is [string, string] => !!e[1])).toString();
  return s ? `?${s}` : '';
};

/** Reads an SSE response. Each frame is one RunEvent as JSON. */
async function readSse(res: Response, onEvent: (e: RunEvent) => void, signal: AbortSignal): Promise<void> {
  if (!res.ok || !res.body) throw new Error(`Event stream failed: ${res.status}`);
  const reader = res.body.getReader();
  const dec = new TextDecoder();
  let buf = '';
  for (;;) {
    if (signal.aborted) return;
    const { done, value } = await reader.read();
    if (done) return;
    buf += dec.decode(value, { stream: true });
    let idx: number;
    while ((idx = buf.search(/\r?\n\r?\n/)) >= 0) {
      const frame = buf.slice(0, idx);
      buf = buf.slice(idx).replace(/^\r?\n\r?\n/, '');
      const data: string[] = [];
      for (const line of frame.split(/\r?\n/)) {
        if (line.startsWith('data:')) data.push(line.slice(5).trimStart());
      }
      if (!data.length) continue;
      try {
        const parsed = JSON.parse(data.join('\n')) as RunEvent;
        if (typeof parsed.kind === 'string') onEvent(parsed);
      } catch { /* ignore keep-alives and non-JSON frames */ }
    }
  }
}


const realApi: Api = {
  listCases: async () => (await get<{ name: string; group: string; path: string }[]>('/cases'))
    .map((c): CaseEntry => ({ id: c.name, path: c.path, kind: c.group === 'samples' ? 'sample' : 'case' })),
  inspectCase: (dir) => get(`/cases/inspect?dir=${encodeURIComponent(dir)}`),
  listModels: () => get('/models'),
  startRun: ({ caseDir, model, name, trigger }) => send('POST', '/runs', { caseDir, ...(model ? { model } : {}), ...(name ? { name } : {}), ...(trigger ? { trigger } : {}) }),
  openEvents: async (runId, onEvent, signal) => {
    const res = await call(`${BASE}/runs/${runId}/events`, { signal, headers: { accept: 'text/event-stream' } });
    if (res.status === 404) throw new NoSession('No live session for this run.');
    return readSse(res, onEvent, signal);
  },
  approve: (runId, toolCallId, decision, reason) =>
    send('POST', `/runs/${runId}/approvals`, { toolCallId, decision, ...(reason ? { reason } : {}) }),
  listApprovals: async (query, signal) => j(await call(`${BASE}/approvals${query}`, signal ? { signal } : undefined)),
  getResult: async (runId) => {
    const res = await call(`${BASE}/runs/${runId}/result`);
    if (res.status === 404 || res.status === 409) return null;
    const body = await j<Partial<ResultPayload>>(res);
    return body.result ? (body as ResultPayload) : null; // null until the gate has written decisions
  },
  fileUrl: (runId, name) => `${BASE}/runs/${runId}/files/${name}`,

  me: () => get('/me'),
  requestCode: (email) => authCall('/email-otp/send-verification-otp', { email, type: 'sign-in' }),
  verifyCode: (email, otp) => authCall('/sign-in/email-otp', { email, otp }),
  signOut: () => authCall('/sign-out', {}),
  listPeople: () => get('/people'),
  invitePerson: (email, role) => send('POST', '/people', { email, role }),
  setPersonRole: (email, role) => send('PUT', '/people', { email, role }),
  removePerson: async (email) => { await j(await call(`${BASE}/people${qs({ email })}`, { method: 'DELETE' })); },
  getWorkspace: () => get('/workspace'),
  listRuns: (status) => get(`/runs${qs({ status })}`),
  runPayouts: (runId) => get(`/runs/${runId}/payouts`),
  listPayouts: () => get('/payouts'),
  listAudit: (q = {}) => get(`/audit${qs(q)}`),
  listVendors: () => get('/vendors'),
  listInbox: () => get('/inbox'),
  listNotifications: () => get('/notifications'),
  readNotification: async (id) => { await send('POST', `/notifications/${id}/read`, {}); },
  getSettings: () => get('/settings'),
  putSettings: (patch: Partial<Settings>) => send('PUT', '/settings', patch),

  xeroStatus: async () => {
    const res = await call(`${BASE}/connect/xero/status`);
    if (res.status === 404) return null;
    return j<XeroStatus>(res);
  },
  xeroSync: () => send('POST', '/connect/xero/sync', {}),
  xeroDisconnect: async () => { await send('POST', '/connect/xero/disconnect', {}); },
  connectUrl: (provider) => `${BASE}/connect/${provider}`,
};

export const api: Api = realApi;

/** Filters for the paged list endpoints; empty values are left out. */
export type ListFilters = Record<string, string | undefined>;
const getPage = async <T>(path: string, cur: CursorParams, f: ListFilters, signal?: AbortSignal): Promise<CursorPage<T>> =>
  j<CursorPage<T>>(await call(`${BASE}${path}${cursorQuery(cur, f)}`, { signal }));

/** Cursor-paged lists: GET /runs, /payouts, /audit and /approvals with limit, cursor, sort and filters. */
export const pagedApi = {
  runs: (cur: CursorParams, f: ListFilters = {}, signal?: AbortSignal) => getPage<RunSummary>('/runs', cur, f, signal),
  payouts: (cur: CursorParams, f: ListFilters = {}, signal?: AbortSignal) => getPage<WorkspacePayout>('/payouts', cur, f, signal),
  audit: (cur: CursorParams, f: ListFilters = {}, signal?: AbortSignal) => getPage<AuditEntry>('/audit', cur, f, signal),
  approvals: (cur: CursorParams, f: ListFilters = {}, signal?: AbortSignal) => getPage<{ runId: string; status: string }>('/approvals', cur, f, signal),
};

const pageGet = <T>(path: string, query: string, signal?: AbortSignal): Promise<Page<T>> =>
  call(`${BASE}${path}${query}`, signal ? { signal } : undefined).then((r) => j<Page<T>>(r));

/** Ids per request: the API takes at most 200 in an id filter. */
const ID_CHUNK = 100;
const chunks = <T,>(xs: T[], n: number): T[][] => Array.from({ length: Math.ceil(xs.length / n) }, (_, i) => xs.slice(i * n, i * n + n));

/** Paged list endpoints taking a ready query string from cursorQuery(). */
export const pagedRaw = {
  vendors: (query: string, signal?: AbortSignal) => pageGet<Vendor>('/vendors', query, signal),
  inbox: (query: string, signal?: AbortSignal) => pageGet<InboxItem>('/inbox', query, signal),
  payouts: (query: string, signal?: AbortSignal) => pageGet<WorkspacePayout>('/payouts', query, signal),
  /** One run summary from GET /runs/:id, or null when the run is unknown. */
  run: async (id: string, signal?: AbortSignal): Promise<RunSummary | null> => {
    const res = await call(`${BASE}/runs/${encodeURIComponent(id)}`, signal ? { signal } : undefined);
    if (res.status === 404) return null;
    return j<RunSummary>(res);
  },
  /** The vendors with these ids (GET /vendors?ids=), in request chunks. */
  vendorsByIds: async (ids: string[], signal?: AbortSignal): Promise<Vendor[]> =>
    (await Promise.all(chunks([...new Set(ids)], ID_CHUNK).map((c) => pageGet<Vendor>('/vendors', cursorQuery({ limit: 200 }, { ids: c.join(',') }), signal)))).flatMap((p) => p.items),
  /** Inbox items for these vendor ids (GET /inbox?vendors=), newest first, one page per chunk. */
  inboxByVendors: async (ids: string[], signal?: AbortSignal): Promise<InboxItem[]> =>
    (await Promise.all(chunks([...new Set(ids)], ID_CHUNK).map((c) => pageGet<InboxItem>('/inbox', cursorQuery({ limit: 200 }, { vendors: c.join(',') }), signal)))).flatMap((p) => p.items),
  /** The API has no by-id route, so search by id and match exactly. */
  vendor: async (id: string, signal?: AbortSignal): Promise<Vendor | null> =>
    (await pageGet<Vendor>('/vendors', `?limit=50&q=${encodeURIComponent(id)}`, signal)).items.find((v) => v.id === id) ?? null,
  inboxItem: async (id: string, signal?: AbortSignal): Promise<InboxItem | null> => {
    let cursor = '';
    for (let i = 0; i < 10; i++) {
      const r = await pageGet<InboxItem>('/inbox', `?limit=200${cursor}`, signal);
      const hit = r.items.find((m) => m.id === id);
      if (hit) return hit;
      if (!r.nextCursor) return null;
      cursor = `&cursor=${encodeURIComponent(r.nextCursor)}`;
    }
    return null;
  },
};
