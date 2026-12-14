import type { Currency, IsoDate, LimitName, Minor, Policy } from './types.js';

const RUPEE = 100; // paise

/** Today's date in IST (UTC+5:30) as YYYY-MM-DD. */
export function todayIst(): IsoDate {
  return new Date(Date.now() + 5.5 * 3_600_000).toISOString().slice(0, 10);
}

/** Section 194Q kicks in on purchases above Rs 50 lakh a year from one seller. */
export const TDS_194Q_ANNUAL_THRESHOLD = 50_00_000 * RUPEE;

const CENT = 100;

/** Built-in per-currency thresholds for currencies other than INR. A limit with no entry is not applied. */
const FOREIGN_LIMITS: Policy['currencyLimits'] = {
  newVendorLimit: { GBP: 5_000 * CENT, EUR: 5_000 * CENT, USD: 6_000 * CENT },
};

/** True when a country pack (e.g. 'IN') is switched on in the policy. */
export function packOn(policy: Pick<Policy, 'countryPacks'>, pack: string): boolean {
  return policy.countryPacks.includes(pack.toUpperCase());
}

/** The threshold for a currency: its own entry, else the INR scalar for INR, else undefined (check not applied). */
export function limitFor(policy: Policy, name: LimitName, currency: Currency): Minor | undefined {
  const own = policy.currencyLimits[name]?.[currency];
  if (own !== undefined) return own;
  return currency === 'INR' ? policy[name] : undefined;
}

export function defaultPolicy(runDate?: string): Policy {
  return {
    homeCountry: 'IN',
    countryPacks: ['IN'],
    fiscalYearStartMonth: 4,
    currencyLimits: structuredClone(FOREIGN_LIMITS),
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
