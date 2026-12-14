import { afterEach, describe, expect, it } from 'vitest';
import { runCase } from '../src/runCase.js';

const saved = process.env.PAYLOCK_BANK;
afterEach(() => {
  if (saved === undefined) delete process.env.PAYLOCK_BANK;
  else process.env.PAYLOCK_BANK = saved;
});

describe('evalAutoApprove', () => {
  it('refuses to start on a real bank', async () => {
    process.env.PAYLOCK_BANK = 'cashfree';
    await expect(runCase('/does/not/matter', { evalAutoApprove: true })).rejects.toThrow(/only works with the mock bank/);
  });
  it('passes the bank check with the mock bank (fails later, on the missing folder)', async () => {
    delete process.env.PAYLOCK_BANK;
    await expect(runCase('/does/not/exist', { evalAutoApprove: true })).rejects.toThrow(/Case folder not found/);
  });
});
