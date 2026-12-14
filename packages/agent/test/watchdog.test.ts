import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { runCase, watchdogMsFromEnv } from '../src/runCase.js';
import type { TrueForgeClient } from '../src/trueforgeClient.js';

let tmp: string;
beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'paylock-wd-'));
  fs.mkdirSync(path.join(tmp, 'case'));
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
  fs.rmSync(tmp, { recursive: true, force: true });
});

/** A TrueForge client whose turn never ends until it is aborted. No gateway involved. */
function hangingClient() {
  const cancel = vi.fn(async () => {});
  const tf = {
    createSession: async () => 'sess1',
    streamTurn: async function* (_s: string, _m: unknown, signal: AbortSignal) {
      await new Promise<void>((r) => signal.addEventListener('abort', () => r(), { once: true }));
    },
    cancel,
    approve: async () => {},
    upsertSetting: async () => {},
    upsertAgent: async () => {},
  } as unknown as TrueForgeClient;
  return { tf, cancel };
}

const writeDecisions = (runId: string) => {
  const dir = path.join(tmp, runId);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'decisions.json'), '{}');
};

describe('watchdog', () => {
  it('cancels the turn at the deadline and finalises from code checks', async () => {
    const { tf, cancel } = hangingClient();
    const finalise = vi.fn(async (id: string) => writeDecisions(id));
    const events: string[] = [];
    const p = runCase(path.join(tmp, 'case'), { tf, runId: 'run-wd0001', runsDir: tmp, watchdogMs: 60_000, finalise, onEvent: (e) => events.push(e.kind) });
    await vi.advanceTimersByTimeAsync(59_000);
    expect(finalise).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(2_000);
    const out = await p;
    expect(cancel).toHaveBeenCalledWith('sess1');
    expect(finalise).toHaveBeenCalledWith('run-wd0001');
    expect(out.finalisedBy).toBe('watchdog');
    expect(out.status).toBe('done');
    expect(out.message).toMatch(/watchdog/);
    expect(events.at(-1)).toBe('done');
    expect(fs.existsSync(path.join(tmp, 'run-wd0001', 'decisions.json'))).toBe(true);
  });

  it('does nothing when decisions.json already exists at the deadline', async () => {
    const { tf } = hangingClient();
    const finalise = vi.fn(async () => {});
    const p = runCase(path.join(tmp, 'case'), { tf, runId: 'run-wd0002', runsDir: tmp, watchdogMs: 60_000, finalise, timeoutMs: 120_000 });
    await vi.advanceTimersByTimeAsync(1_000);
    writeDecisions('run-wd0002');
    await vi.advanceTimersByTimeAsync(70_000);
    await vi.advanceTimersByTimeAsync(60_000); // the whole-run limit ends the hung turn
    const out = await p;
    expect(finalise).not.toHaveBeenCalled();
    expect(out.finalisedBy).toBe('agent');
  });

  it('reports an error when the finaliser fails', async () => {
    const { tf } = hangingClient();
    const finalise = vi.fn(async () => { throw new Error('boom'); });
    const p = runCase(path.join(tmp, 'case'), { tf, runId: 'run-wd0003', runsDir: tmp, watchdogMs: 1_000, finalise });
    await vi.advanceTimersByTimeAsync(2_000);
    const out = await p;
    expect(out.status).toBe('error');
    expect(out.finalisedBy).toBeUndefined();
    expect(out.message).toMatch(/boom/);
  });

  it('reads the deadline from PAYLOCK_WATCHDOG_SECONDS, default 6 minutes', () => {
    expect(watchdogMsFromEnv({})).toBe(360_000);
    expect(watchdogMsFromEnv({ PAYLOCK_WATCHDOG_SECONDS: '90' })).toBe(90_000);
    expect(watchdogMsFromEnv({ PAYLOCK_WATCHDOG_SECONDS: '0' })).toBe(0);
    expect(watchdogMsFromEnv({ PAYLOCK_WATCHDOG_SECONDS: 'x' })).toBe(360_000);
  });
});
