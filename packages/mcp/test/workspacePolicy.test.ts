import { describe, expect, it } from 'vitest';
import { applyWorkspacePolicy } from '../src/workspaceData.js';
import { defaultPolicy } from '@paylock/core';

describe('applyWorkspacePolicy', () => {
  it('treats a 0 limit as unset', () => {
    const base = defaultPolicy();
    const out = applyWorkspacePolicy(base, { dualApprovalLimit: { GBP: 0, EUR: 500000, INR: 0 } as never });
    expect(out.currencyLimits?.dualApprovalLimit?.GBP).toBeUndefined();
    expect(out.currencyLimits?.dualApprovalLimit?.EUR).toBe(500000);
    expect(out.dualApprovalLimit).toBe(base.dualApprovalLimit);
  });
});
