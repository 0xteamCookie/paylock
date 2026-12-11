// THE GATE (design A, F, K6). The agent proposes; code decides.
//  - A finding is accepted only if every quote appears in its source text.
//  - Code re-runs all checks with the accepted findings and the stored extractions.
//  - Final decision per row is the stricter of (agent proposal, code result): HOLD > ADJUST > RELEASE.
//    The code's payable amount is always used. The agent can only add holds, never remove one.
//  - A hold that rests only on an agent finding (C13, C14, C15) stands only if code found a signal in the
//    emails for that vendor or message (emailRiskSignals). Otherwise it becomes a warning and code's decision is kept (D024).
//    Holds raised by code checks are never removed.
//  - decisions.json is written before this function returns, so before any approval card.
import fs from 'node:fs';
import path from 'node:path';
import type {
  AgentFinding, CaseInput, CheckHit, CheckId, DecisionKind, GateVerdict, InvoiceExtraction,
  PaymentDecision, ReasonCode, RunResult, StatementReconciliation,
} from '../../core/src/types.js';
import { emailRiskSignals } from './deps.js';
import { normText, ToolFail } from './util.js';

export interface Proposal {
  rowId: number;
  decision: DecisionKind;
  reasons: string[];
  note?: string;
}

export interface GateDeps {
  runChecks(input: CaseInput, ctx: { findings: AgentFinding[]; extractions: InvoiceExtraction[] }): RunResult;
  /** Text of a case file or inbox message (body plus subject for mail). undefined when not found. */
  getSourceText(file: string): Promise<string | undefined>;
}

export interface GateOptions {
  runId: string;
  runDir: string;
  input: CaseInput;
  proposals: Proposal[];
  findings: AgentFinding[];
  extractions: InvoiceExtraction[];
  /** Rows the agent put on hold with hold_payment: always final HOLD. */
  holds?: Map<number, string>;
  reconciliations?: StatementReconciliation[];
  /** Who wrote this decision set. Default 'agent'. */
  finalisedBy?: 'agent' | 'watchdog';
  deps: GateDeps;
}

export interface GateOutput {
  verdict: GateVerdict;
  result: RunResult;
  acceptedFindings: AgentFinding[];
  unknownRows: number[];
  unproposedRows: number[];
  /** Agent holds that had no code signal. They were turned into warnings. */
  downgraded: { rowId?: number; vendorId?: string; kind: string; reason: string }[];
}

const AGENT_HOLD_KINDS = new Set<string>(['dispute', 'bank_change_request', 'social_engineering']);
const LLM_ONLY_CHECKS = new Set<CheckId>(['C13', 'C14', 'C15']);
const NO_SIGNAL = 'No sign of fraud was found by the code checks of the emails, so this is a warning and not a hold.';

const trimNote = (n?: string) => (n ?? 'no note').slice(0, 160);

const RANK: Record<DecisionKind, number> = { RELEASE: 0, ADJUST: 1, HOLD: 2 };

const VALID_REASONS = new Set<string>([
  'UNKNOWN_VENDOR', 'VENDOR_INACTIVE', 'GST_NOT_ACTIVE', 'BANK_MISMATCH', 'INVALID_ACCOUNT', 'DUPLICATE',
  'POSSIBLE_DUPLICATE', 'NOT_OPEN', 'AMOUNT_ADJUSTED', 'PARTIAL_PAYMENT', 'CREDIT_NOTE_APPLIED', 'TDS_DEDUCTED',
  'DOC_MISMATCH', 'INVOICE_INVALID', 'DISPUTED', 'UNVERIFIED_BANK_CHANGE', 'SOCIAL_ENGINEERING', 'DUAL_APPROVAL',
  'MODE_WARNING', 'MSME_DUE', 'SHARED_BANK_ACCOUNT', 'NEW_VENDOR_LARGE', 'FUTURE_DATED', 'PROFORMA_OR_ADVANCE',
  'NON_RESIDENT_NO_15CACB', 'DOC_UNVERIFIABLE', 'INPUT_UNCLEAR', 'ROUND_SUM', 'CONTROL_TOTAL_MISMATCH',
  'TDS_UNKNOWN', 'W_BANK_UNVERIFIED',
]);

const REASON_CHECK: Partial<Record<string, CheckId>> = {
  UNKNOWN_VENDOR: 'C01', VENDOR_INACTIVE: 'C02', GST_NOT_ACTIVE: 'C02', BANK_MISMATCH: 'C03', INVALID_ACCOUNT: 'C04',
  DUPLICATE: 'C05', POSSIBLE_DUPLICATE: 'C06', NOT_OPEN: 'C07', DISPUTED: 'C13', UNVERIFIED_BANK_CHANGE: 'C14',
  SOCIAL_ENGINEERING: 'C15', SHARED_BANK_ACCOUNT: 'C19', NEW_VENDOR_LARGE: 'C20', FUTURE_DATED: 'C21',
  PROFORMA_OR_ADVANCE: 'C22', NON_RESIDENT_NO_15CACB: 'C23', DOC_UNVERIFIABLE: 'C24', INPUT_UNCLEAR: 'C24',
  DOC_MISMATCH: 'C11', INVOICE_INVALID: 'C12', TDS_UNKNOWN: 'C27',
};

export function stricter(a: DecisionKind, b: DecisionKind): DecisionKind {
  return RANK[a] >= RANK[b] ? a : b;
}

/** Splits findings into accepted and rejected by checking each quote against its source text. */
export async function verifyFindings(
  findings: AgentFinding[],
  getSourceText: GateDeps['getSourceText'],
): Promise<{ accepted: AgentFinding[]; rejected: { finding: AgentFinding; reason: string }[] }> {
  const accepted: AgentFinding[] = [];
  const rejected: { finding: AgentFinding; reason: string }[] = [];
  const cache = new Map<string, string | undefined>();
  for (const f of findings) {
    let reason: string | undefined;
    if (!f.sources || f.sources.length === 0) reason = 'No source given. A finding must quote the message or document it comes from.';
    else {
      for (const s of f.sources) {
        if (!s.file) { reason = 'A source has no file.'; break; }
        if (!s.quote || !s.quote.trim()) { reason = `Source ${s.file} has no quote.`; break; }
        if (!cache.has(s.file)) cache.set(s.file, await getSourceText(s.file));
        const text = cache.get(s.file);
        if (text === undefined) { reason = `Source file ${s.file} was not found in the case.`; break; }
        if (!normText(text).includes(normText(s.quote))) { reason = `Quote not found in ${s.file}: "${s.quote.slice(0, 80)}"`; break; }
      }
    }
    if (reason) rejected.push({ finding: f, reason });
    else accepted.push(f);
  }
  return { accepted, rejected };
}

function recomputeTotals(decisions: PaymentDecision[]): RunResult['totals'] {
  let release = 0, adjust = 0, hold = 0, saved = 0;
  for (const d of decisions) {
    if (d.decision === 'RELEASE') release += d.payableAmount;
    else if (d.decision === 'ADJUST') { adjust += d.payableAmount; saved += d.requestedAmount - d.payableAmount; }
    else hold += d.payableAmount;
  }
  return { release, adjust, hold, savedByAdjust: saved };
}

const baseName = (f: string) => f.split(/[\\/]/).pop() ?? f;

function sameDomain(a: string, b: string): boolean {
  const x = a.toLowerCase(), y = b.toLowerCase();
  return x === y || x.endsWith(`.${y}`) || y.endsWith(`.${x}`);
}

/** Code signals in the emails a finding cites, or in emails that come from (or imitate) the vendor. */
function supportSignals(input: CaseInput, vendorId: string | undefined, files: string[]): { code: string; detail: string }[] {
  const vendor = vendorId ? input.vendors.find((v) => v.vendorId.toLowerCase() === vendorId.toLowerCase()) : undefined;
  const out: { code: string; detail: string }[] = [];
  for (const m of input.inbox) {
    const cited = files.some((f) => m.id === f || m.source.file === f || m.id === baseName(f));
    const sigs = emailRiskSignals(m, vendor);
    const fromVendor = !!vendor?.emailDomain && (sameDomain(m.fromDomain, vendor.emailDomain) || sigs.some((s) => s.code === 'LOOKALIKE_DOMAIN'));
    if (cited || fromVendor) out.push(...sigs);
  }
  return out;
}

function hitKey(h: CheckHit): string {
  return `${h.check}|${h.code}|${h.message}`;
}

export async function proposeDecisions(o: GateOptions): Promise<GateOutput> {
  // Once the watchdog has finalised a run, a late proposal from the stopped agent must not replace it.
  const existing = path.join(o.runDir, 'decisions.json');
  if (fs.existsSync(existing)) {
    try {
      if ((JSON.parse(fs.readFileSync(existing, 'utf8')) as { finalisedBy?: string }).finalisedBy === 'watchdog') {
        throw new ToolFail('This run was already finalised by the watchdog.', 'Do not retry. Finish with a short summary.');
      }
    } catch (e) {
      if (e instanceof ToolFail) throw e;
    }
  }
  const { accepted: verified, rejected } = await verifyFindings(o.findings, o.deps.getSourceText);

  // Findings that can only add a hold need a code signal; the rest are kept as they are.
  const accepted: AgentFinding[] = [];
  const unsupported: AgentFinding[] = [];
  for (const f of verified) {
    if (AGENT_HOLD_KINDS.has(f.kind) && supportSignals(o.input, f.vendorId, f.sources.map((s) => s.file)).length === 0) unsupported.push(f);
    else accepted.push(f);
  }
  const downgraded: GateOutput['downgraded'] = unsupported.map((f) => ({ vendorId: f.vendorId, kind: f.kind, reason: NO_SIGNAL }));
  const base = o.deps.runChecks(o.input, { findings: accepted, extractions: o.extractions });
  let code = base;
  if (unsupported.length) {
    const full = o.deps.runChecks(o.input, { findings: [...accepted, ...unsupported], extractions: o.extractions });
    const warn = new Map<number, CheckHit[]>();
    for (const fd of full.decisions) {
      const have = new Set((base.decisions.find((d) => d.rowId === fd.rowId)?.hits ?? []).map(hitKey));
      const extra = fd.hits.filter((h) => h.origin === 'agent' && h.severity === 'hold' && !have.has(hitKey(h)))
        .map((h): CheckHit => ({ ...h, severity: 'flag', message: `${h.message} (Not held: ${NO_SIGNAL})` }));
      if (extra.length) warn.set(fd.rowId, extra);
    }
    code = { ...base, decisions: base.decisions.map((d) => (warn.has(d.rowId) ? { ...d, hits: [...d.hits, ...warn.get(d.rowId)!] } : d)) };
    for (const [rowId] of warn) downgraded.push({ rowId, kind: 'finding', reason: NO_SIGNAL });
  }
  const byRow = new Map<number, Proposal>();
  const unknownRows: number[] = [];
  const known = new Set(code.decisions.map((d) => d.rowId));
  for (const p of o.proposals) {
    if (!known.has(p.rowId)) { unknownRows.push(p.rowId); continue; }
    const prev = byRow.get(p.rowId);
    if (!prev || RANK[p.decision] > RANK[prev.decision]) byRow.set(p.rowId, prev ? { ...p, reasons: [...prev.reasons, ...p.reasons] } : p);
  }
  for (const [rowId, reason] of o.holds ?? []) {
    if (!known.has(rowId)) continue;
    const prev = byRow.get(rowId);
    // hold_payment stores "CODE: text" when the agent gave a reason code.
    const code = /^([A-Z_]+):\s/.exec(reason)?.[1];
    const reasons = [...(prev?.reasons ?? []), ...(code && VALID_REASONS.has(code) ? [code] : [])];
    byRow.set(rowId, { rowId, decision: 'HOLD', reasons, note: `Held with hold_payment: ${reason}` });
  }

  // hold_payment holds follow the same rules as proposals: an agent-only or "unverifiable" hold needs code backing.
  const hpRows = new Set<number>();
  const llmOnly = (p: Proposal) => {
    const checks = p.reasons.filter((r) => VALID_REASONS.has(r)).map((r) => REASON_CHECK[r]);
    return p.decision === 'HOLD' && checks.length > 0 && checks.every((c) => c && LLM_ONLY_CHECKS.has(c));
  };
  // A hold the agent calls "unverifiable" (C24, or no known reason) needs code to see something unclear on that row.
  // Unread invoices are already C24 holds in code, so the agent cannot add one that code does not confirm.
  const unclearOnly = (p: Proposal) => {
    const checks = p.reasons.filter((r) => VALID_REASONS.has(r)).map((r) => REASON_CHECK[r] ?? 'C24');
    return p.decision === 'HOLD' && checks.every((c) => c === 'C24');
  };
  const rowUnclear = (cd: PaymentDecision) =>
    cd.hits.some((h) => h.check === 'C24') || o.input.inputProblems.some((x) => x.scope === 'row' && x.rowId === cd.rowId);

  const overrides: GateVerdict['overrides'] = [];
  const unproposedRows: number[] = [];
  const finals: PaymentDecision[] = code.decisions.map((cd) => {
    const p = byRow.get(cd.rowId);
    if (!p) { unproposedRows.push(cd.rowId); return cd; }
    if (!hpRows.has(cd.rowId) && llmOnly(p) && supportSignals(o.input, cd.vendorId, []).length === 0) {
      downgraded.push({ rowId: cd.rowId, vendorId: cd.vendorId, kind: 'proposal', reason: NO_SIGNAL });
      const hit: CheckHit = {
        check: 'C24', code: 'INPUT_UNCLEAR', severity: 'flag', origin: 'agent', sources: [],
        message: `Agent proposed a hold (${p.reasons.join(', ')}). ${NO_SIGNAL}`,
      };
      return { ...cd, hits: [...cd.hits, hit] };
    }
    if (!hpRows.has(cd.rowId) && cd.decision !== 'HOLD' && unclearOnly(p) && !rowUnclear(cd)) {
      const why = 'Code found nothing unreadable or unclear on this row, so this is a warning and not a hold.';
      downgraded.push({ rowId: cd.rowId, vendorId: cd.vendorId, kind: 'proposal', reason: why });
      const hit: CheckHit = {
        check: 'C24', code: 'INPUT_UNCLEAR', severity: 'flag', origin: 'agent', sources: [],
        message: `Agent proposed a hold${p.reasons.length ? ` (${p.reasons.join(', ')})` : ''}: ${trimNote(p.note)}. ${why}`,
      };
      return { ...cd, hits: [...cd.hits, hit] };
    }
    const final = stricter(p.decision, cd.decision);
    if (final !== p.decision) {
      overrides.push({
        rowId: cd.rowId, proposed: p.decision, final,
        reason: `Code checks give ${cd.decision}${cd.primaryReason ? ` (${cd.primaryReason})` : ''}. The stricter result is used.`,
      });
    }
    const out: PaymentDecision = { ...cd, decision: final };
    if (RANK[final] > RANK[cd.decision]) {
      // Agent was stricter than code: keep the agent's reason on the record.
      const reason = p.reasons.find((r) => VALID_REASONS.has(r)) as ReasonCode | undefined;
      if (reason && (final === 'HOLD' || !cd.primaryReason)) out.primaryReason = reason;
      const hit: CheckHit = {
        check: (reason && REASON_CHECK[reason]) || 'C24',
        code: reason ?? 'INPUT_UNCLEAR',
        severity: final === 'HOLD' ? 'hold' : 'adjust',
        message: p.note ?? `Agent proposed ${final}${p.reasons.length ? `: ${p.reasons.join(', ')}` : ''}.`,
        sources: [],
        origin: 'agent',
      };
      out.hits = final === 'HOLD' ? [hit, ...cd.hits] : [...cd.hits, hit];
    }
    return out;
  });

  const changed = finals.some((d, i) => d !== code.decisions[i]);
  const result: RunResult = {
    ...code,
    decisions: finals,
    reconciliations: code.reconciliations?.length ? code.reconciliations : (o.reconciliations ?? []),
    totals: changed ? recomputeTotals(finals) : code.totals,
  };

  const decisionsFile = path.join(o.runDir, 'decisions.json');
  fs.mkdirSync(o.runDir, { recursive: true });
  const verdict: GateVerdict = { accepted: finals, overrides, rejectedFindings: rejected, decisionsFile };
  fs.writeFileSync(decisionsFile, JSON.stringify({
    runId: o.runId,
    writtenAt: new Date().toISOString(),
    stage: 'final',
    finalisedBy: o.finalisedBy ?? 'agent',
    result,
    overrides,
    rejectedFindings: rejected,
    acceptedFindings: accepted,
    downgraded,
    proposals: o.proposals,
    unproposedRows,
    unknownRows,
  }, null, 2));

  return { verdict, result, acceptedFindings: accepted, unknownRows, unproposedRows, downgraded };
}

export interface DecisionsFile {
  runId: string;
  writtenAt: string;
  stage?: 'final';
  finalisedBy?: 'agent' | 'watchdog';
  result: RunResult;
  overrides: GateVerdict['overrides'];
  rejectedFindings: GateVerdict['rejectedFindings'];
  acceptedFindings: AgentFinding[];
  proposals: Proposal[];
}

export function readDecisions(runDir: string): DecisionsFile | undefined {
  try {
    return JSON.parse(fs.readFileSync(path.join(runDir, 'decisions.json'), 'utf8')) as DecisionsFile;
  } catch {
    return undefined;
  }
}
