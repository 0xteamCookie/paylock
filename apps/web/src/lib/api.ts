import type { Api, CaseEntry, ResultPayload, RunEvent, Settings, XeroStatus } from './types';
import { mockApi } from './mock';
import { NoSession } from './errors';

export const MOCK = new URLSearchParams(window.location.search).get('mock') === '1';
const BASE = '/api';

async function j<T>(res: Response): Promise<T> {
  if (!res.ok) throw new Error(`${res.status} ${res.statusText}: ${(await res.text()).slice(0, 200)}`);
  return (await res.json()) as T;
}
const get = async <T>(p: string): Promise<T> => j<T>(await fetch(`${BASE}${p}`));
const send = async <T>(method: string, p: string, body: unknown): Promise<T> =>
  j<T>(await fetch(`${BASE}${p}`, { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }));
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
    const res = await fetch(`${BASE}/runs/${runId}/events`, { signal, headers: { accept: 'text/event-stream' } });
    if (res.status === 404) throw new NoSession('No live session for this run.');
    return readSse(res, onEvent, signal);
  },
  approve: async (runId, toolCallId, decision, reason) => {
    await send('POST', `/runs/${runId}/approvals`, { toolCallId, decision, reason });
  },
  getResult: async (runId) => {
    const res = await fetch(`${BASE}/runs/${runId}/result`);
    if (res.status === 404 || res.status === 409) return null;
    const body = await j<Partial<ResultPayload>>(res);
    return body.result ? (body as ResultPayload) : null; // null until the gate has written decisions
  },
  fileUrl: (runId, name) => `${BASE}/runs/${runId}/files/${name}`,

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
    const res = await fetch(`${BASE}/connect/xero/status`);
    if (res.status === 404) return null;
    return j<XeroStatus>(res);
  },
  xeroSync: () => send('POST', '/connect/xero/sync', {}),
  xeroDisconnect: async () => { await send('POST', '/connect/xero/disconnect', {}); },
  connectUrl: (provider) => `${BASE}/connect/${provider}`,
};

export const api: Api = MOCK ? mockApi : realApi;

/** In mock mode there is no server file, so build the download in the browser. */
export function downloadMock(name: 'bank_upload.csv' | 'audit.json', data: ResultPayload): void {
  let body: string;
  if (name === 'audit.json') body = JSON.stringify(data, null, 2);
  else {
    const rows = data.payouts.map((p) => [p.reference ?? '', p.vendorId, p.account ?? '', p.ifsc ?? '', (p.amount / 100).toFixed(2), p.currency].join(','));
    body = ['reference,vendor_id,account,ifsc_or_iban,amount,currency', ...rows].join('\n');
  }
  const url = URL.createObjectURL(new Blob([body], { type: 'text/plain' }));
  const a = document.createElement('a');
  a.href = url; a.download = name; a.click();
  URL.revokeObjectURL(url);
}
