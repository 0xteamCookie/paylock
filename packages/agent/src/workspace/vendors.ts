// The vendor master of the active source, with watch flags from the inbox and flags code can see in the data itself.
import type { Vendor as CaseVendor, VendorWatchFlag } from '../../../core/src/types.js';
import { readVendorFlags } from '../../../mcp/src/workspaceData.js';
import type { WorkspaceCtx } from './ctx.js';
import { allPayouts } from './runs.js';
import { activeCase } from './settings.js';
import type { Ccy, Vendor, VendorFlag } from './types.js';

const NEW_VENDOR_DAYS = 30;

function countryOf(code: string, currency?: string): string | undefined {
  const c = code.replace(/\s/g, '').toUpperCase();
  if (/^[A-Z]{2}\d{2}[A-Z0-9]{10,30}$/.test(c)) return c.slice(0, 2);
  if (/^[A-Z]{4}0[A-Z0-9]{6}$/.test(c)) return 'IN';
  if (/^\d{9}$/.test(c) && currency === 'USD') return 'US';
  if (/^\d{6}$/.test(c) && currency === 'GBP') return 'GB';
  return undefined;
}

const toFlag = (f: VendorWatchFlag): VendorFlag => ({ code: f.code, since: f.since, source: f.source, detail: f.detail });

export async function listVendors(ctx: WorkspaceCtx): Promise<Vendor[]> {
  const c = await activeCase(ctx);
  if (!c) return [];
  const flags = readVendorFlags(ctx.dataDir);
  const lastPaid = new Map<string, string>();
  for (const p of allPayouts(ctx)) {
    if ((p.status === 'paid' || p.status === 'sent') && !lastPaid.has(p.vendorId)) lastPaid.set(p.vendorId, p.updatedAt);
  }
  const ccyOf = new Map<string, Ccy>();
  for (const p of c.payments) if (!ccyOf.has(p.vendorId)) ccyOf.set(p.vendorId, p.currency);
  const acctUse = new Map<string, Set<string>>();
  for (const v of c.vendors) {
    const k = v.account.replace(/\s/g, '').toUpperCase();
    if (k) (acctUse.get(k) ?? acctUse.set(k, new Set()).get(k)!).add(v.vendorId);
  }
  const today = ctx.now().toISOString().slice(0, 10);
  const newCutoff = new Date(ctx.now().getTime() - NEW_VENDOR_DAYS * 86_400_000).toISOString().slice(0, 10);

  return c.vendors.map((v: CaseVendor): Vendor => {
    const currency = ccyOf.get(v.vendorId);
    const out: VendorFlag[] = flags.filter((f) => f.vendorId === v.vendorId).map(toFlag);
    const derived = (code: VendorFlag['code'], detail: string, source: string) => out.push({ code, since: v.createdOn ?? today, source, detail });
    if (!v.bankVerifiedOn) derived('BANK_UNVERIFIED', 'The bank details on file were never verified.', v.source.file);
    if ((acctUse.get(v.account.replace(/\s/g, '').toUpperCase())?.size ?? 0) > 1) derived('SHARED_ACCOUNT', 'Another vendor uses the same bank account.', v.source.file);
    if (v.createdOn && v.createdOn >= newCutoff) derived('NEW_VENDOR', `Added on ${v.createdOn}.`, v.source.file);
    const country = countryOf(v.ifscOrIban || v.account, currency);
    const acct = v.account.replace(/\s/g, '');
    return {
      id: v.vendorId,
      name: v.name,
      ...(country ? { country } : {}),
      ...(currency ? { currency } : {}),
      ...(v.emailDomain ? { email: `accounts@${v.emailDomain}` } : {}),
      ...(acct ? { bankMasked: `•••• ${acct.slice(-4)}` } : {}),
      ...(v.bankVerifiedOn ? { bankVerifiedOn: v.bankVerifiedOn } : {}),
      ...(v.createdOn ? { createdOn: v.createdOn } : {}),
      flags: out,
      ...(lastPaid.has(v.vendorId) ? { lastPaid: lastPaid.get(v.vendorId)! } : {}),
    };
  });
}
