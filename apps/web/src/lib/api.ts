import type { Api, CaseEntry, CaseInspection, ModelList, ResultPayload, RunEvent, StartedRun } from './types';
import { mockApi } from './mock';

export const MOCK = new URLSearchParams(window.location.search).get('mock') === '1';
const BASE = '/api';

async function j<T>(res: Response): Promise<T> {
  if (!res.ok) throw new Error(`${res.status} ${res.statusText}: ${(await res.text()).slice(0, 200)}`);
  return (await res.json()) as T;
}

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
  listCases: async () => (await j<{ name: string; group: string; path: string }[]>(await fetch(`${BASE}/cases`)))
    .map((c): CaseEntry => ({ id: c.name, path: c.path, kind: c.group === 'samples' ? 'sample' : 'case' })),
  inspectCase: async (dir) => j<CaseInspection>(await fetch(`${BASE}/cases/inspect?dir=${encodeURIComponent(dir)}`)),
  listModels: async () => j<ModelList>(await fetch(`${BASE}/models`)),
  startRun: async (caseDir, model) =>
    j<StartedRun>(await fetch(`${BASE}/runs`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ caseDir, ...(model ? { model } : {}) }) })),
  openEvents: async (runId, onEvent, signal) =>
    readSse(await fetch(`${BASE}/runs/${runId}/events`, { signal, headers: { accept: 'text/event-stream' } }), onEvent, signal),
  approve: async (runId, toolCallId, decision, reason) => {
    await j<unknown>(await fetch(`${BASE}/runs/${runId}/approvals`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ toolCallId, decision, reason }),
    }));
  },
  getResult: async (runId) => {
    const res = await fetch(`${BASE}/runs/${runId}/result`);
    if (res.status === 404 || res.status === 409) return null;
    const body = await j<Partial<ResultPayload>>(res);
    return body.result ? (body as ResultPayload) : null; // null until the gate has written decisions
  },
  fileUrl: (runId, name) => `${BASE}/runs/${runId}/files/${name}`,
};

export const api: Api = MOCK ? mockApi : realApi;

/** In mock mode there is no server file, so build the download in the browser. */
export function downloadMock(name: 'bank_upload.csv' | 'audit.json', data: ResultPayload): void {
  let body: string;
  if (name === 'audit.json') body = JSON.stringify(data, null, 2);
  else {
    const rows = data.payouts.map((p) => [p.reference ?? '', p.vendorId, p.account ?? '', p.ifsc ?? '', (p.amount / 100).toFixed(2), p.currency].join(','));
    body = ['reference,vendor_id,account,ifsc,amount,currency', ...rows].join('\n');
  }
  const url = URL.createObjectURL(new Blob([body], { type: 'text/plain' }));
  const a = document.createElement('a');
  a.href = url; a.download = name; a.click();
  URL.revokeObjectURL(url);
}
