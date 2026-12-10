import type { IsoDate, Policy } from './types.js';

const RUPEE = 100; // paise

/** Today's date in IST (UTC+5:30) as YYYY-MM-DD. */
export function todayIst(): IsoDate {
  return new Date(Date.now() + 5.5 * 3_600_000).toISOString().slice(0, 10);
}

/** Section 194Q kicks in on purchases above Rs 50 lakh a year from one seller. */
export const TDS_194Q_ANNUAL_THRESHOLD = 50_00_000 * RUPEE;

export function defaultPolicy(runDate?: string): Policy {
  return {
    runDate: runDate ?? todayIst(),
    amountToleranceMinor: 100,
    dualApprovalLimit: 10_00_000 * RUPEE,
    newVendorDays: 30,
    newVendorLimit: 5_00_000 * RUPEE,
    rtgsMin: 2_00_000 * RUPEE,
    impsMax: 5_00_000 * RUPEE,
    duplicateDateWindowDays: 7,
    msmeDueSoonDays: 7,
    buyerTurnoverGt10Cr: false,
    accountDigits: { min: 9, max: 18 },
    tdsRates: {
      '194C': {
        rateByEntity: { individual: 1, huf: 1, default: 2 },
        thresholdPerBill: 30_000 * RUPEE,
        newActRef: 's.393(1) Sl.6(i)',
      },
      '194J-TECH': { rateByEntity: { default: 2 }, thresholdPerBill: 50_000 * RUPEE, newActRef: 's.393(1) Sl.6(iii)' },
      '194J-PROF': { rateByEntity: { default: 10 }, thresholdPerBill: 50_000 * RUPEE, newActRef: 's.393(1) Sl.6(iii)' },
      '194H': { rateByEntity: { default: 2 }, thresholdPerBill: 20_000 * RUPEE, newActRef: 's.393(1) Sl.1(ii)' },
      '194I-PLANT': { rateByEntity: { default: 2 }, thresholdPerBill: 50_000 * RUPEE, newActRef: 's.393(1) Sl.2(ii)' },
      '194I-LAND': { rateByEntity: { default: 10 }, thresholdPerBill: 50_000 * RUPEE, newActRef: 's.393(1) Sl.2(ii)' },
      // 194Q: threshold is the fixed annual Rs 50 lakh above (TDS_194Q_ANNUAL_THRESHOLD).
      '194Q': { rateByEntity: { default: 0.1 }, newActRef: 's.393(1) table' },
    },
  };
}
