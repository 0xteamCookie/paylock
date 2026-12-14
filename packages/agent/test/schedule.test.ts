import { describe, expect, it } from 'vitest';
import { onceCron, scheduleName } from '../src/schedule.js';

describe('schedule helpers', () => {
  it('builds a one-minute UTC cron', () => {
    const r = onceCron(2, new Date('2026-12-14T13:54:47Z'));
    expect(r.fireAt.toISOString()).toBe('2026-12-14T13:57:00.000Z');
    expect(r.cron).toBe('57 13 14 12 *');
  });
  it('makes valid schedule names', () => {
    expect(scheduleName('/x/samples/Fraud_Week', false)).toBe('paylock-fraud-week');
    expect(scheduleName('/x/fraud-week', true)).toBe('paylock-fraud-week-once');
  });
});
