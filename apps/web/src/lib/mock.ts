import type { Api, CaseEntry, CaseInspection, OutboxItem, Payout, ResultPayload, RunEvent } from './types';
import { casesFixture, inspectionFixture } from '../fixtures/cases';
import { outboxFixture, payments, resultFixture } from '../fixtures/result';
import { runScript } from '../fixtures/events';

// Mock mode keeps state at module level so a page reload starts a fresh replay.
let decided = new Map<string, 'allow' | 'deny'>();
let waiters = new Map<string, (d: 'allow' | 'deny') => void>();
let approvedRows = new Set<number>();
let decisionsReady = false;
let outboxCount = 0;
const rowsByCall = new Map<string, number[]>();
const nameByCall = new Map<string, string>();

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const t = setTimeout(resolve, ms);
    signal.addEventListener('abort', () => { clearTimeout(t); resolve(); }, { once: true });
  });
}

const SPEED = 1;

export const mockApi: Api = {
  async listCases(): Promise<CaseEntry[]> { return casesFixture; },
  async inspectCase(): Promise<CaseInspection> { return inspectionFixture; },
  async listModels() { return { default: 'sonnet', models: [{ name: 'sonnet', id: 'tfy-managed/claude-sonnet-5-5' }, { name: 'haiku', id: 'tfy-managed/claude-haiku-5-5' }] }; },
  async startRun() {
    decided = new Map(); waiters = new Map(); approvedRows = new Set(); decisionsReady = false; outboxCount = 0; rowsByCall.clear(); nameByCall.clear();
    return { runId: 'mock-run', sessionId: 'mock-session', model: 'tfgateway/sonnet', sessionUrl: 'http://127.0.0.1:8790/sessions/mock-session' };
  },
  async openEvents(_runId, onEvent, signal) {
    const emit = (e: RunEvent) => {
      if (signal.aborted) return;
      if (e.kind === 'toolCall') {
        nameByCall.set(e.id, e.name);
        if (e.name === 'release_payments') rowsByCall.set(e.id, (e.args as { row_ids?: number[] } | undefined)?.row_ids ?? []);
      }
      if (e.kind === 'toolResult') {
        const name = nameByCall.get(e.id);
        if (name === 'propose_decisions') decisionsReady = true;
        if (name === 'send_supplier_query') outboxCount++;
      }
      onEvent(e);
    };
    await runScript(
      emit,
      (ms) => (signal.aborted ? Promise.resolve() : sleep(ms / SPEED, signal)),
      (id) => new Promise((resolve) => {
        const d = decided.get(id);
        if (d) resolve(d); else waiters.set(id, resolve);
      }),
    );
  },
  async approve(_runId, toolCallId, decision) {
    decided.set(toolCallId, decision);
    if (decision === 'allow') for (const r of rowsByCall.get(toolCallId) ?? []) approvedRows.add(r);
    waiters.get(toolCallId)?.(decision);
    waiters.delete(toolCallId);
  },
  async getResult(): Promise<ResultPayload | null> {
    if (!decisionsReady) return null;
    const payouts: Payout[] = [...approvedRows].sort((a, b) => a - b).map((rowId) => {
      const d = resultFixture.result.decisions.find((x) => x.rowId === rowId)!;
      const p = payments.find((x) => x.rowId === rowId)!;
      return {
        rowId, vendorId: d.vendorId, amount: d.payableAmount, currency: d.currency,
        status: rowId === 8 ? 'pending' : 'processed',
        reference: `MOCKBANK-${String(7000 + rowId)}`, account: p.account, ifsc: p.ifscOrIban,
        at: '2026-12-14T11:42:00+05:30',
        note: rowId === 8 ? 'Bank batch closes at 17:00' : undefined,
      };
    });
    const outbox: OutboxItem[] = outboxFixture.slice(0, outboxCount).map((m) => ({ ...m, sentAt: '2026-12-14T11:40:00+05:30' }));
    return { ...resultFixture, payouts, outbox };
  },
  fileUrl(_runId, name) {
    // Built in the browser from the current mock result, see downloadMock in App.
    return `#mock-download:${name}`;
  },
};
