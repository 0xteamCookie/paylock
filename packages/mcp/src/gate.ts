// THE GATE (design A, F, K6). The agent proposes; code decides.
//  - A finding is accepted only if every quote appears in its source text.
//  - Code re-runs all checks with the accepted findings and the stored extractions.
//  - Final decision per row is the stricter of (agent proposal, code result): HOLD > ADJUST > RELEASE.
//    The code's payable amount is always used. The agent can only add holds, never remove one.
//  - decisions.json is written before this function returns, so before any approval card.
import fs from 'node:fs';
import path from 'node:path';
import type {
  AgentFinding, CaseInput, CheckHit, CheckId, DecisionKind, GateVerdict, InvoiceExtraction,
  PaymentDecision, ReasonCode, RunResult, StatementReconciliation,
} from '../../core/src/types.js';
import { normText } from './util.js';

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
  deps: GateDeps;
}

export interface GateOutput {
  verdict: GateVerdict;
  result: RunResult;
  acceptedFindings: AgentFinding[];
  unknownRows: number[];
  unproposedRows: number[];
}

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

export async function proposeDecisions(o: GateOptions): Promise<GateOutput> {
  const { accepted, rejected } = await verifyFindings(o.findings, o.deps.getSourceText);

  const code = o.deps.runChecks(o.input, { findings: accepted, extractions: o.extractions });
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
    byRow.set(rowId, { rowId, decision: 'HOLD', reasons: prev?.reasons ?? [], note: `Held with hold_payment: ${reason}` });
  }

  const overrides: GateVerdict['overrides'] = [];
  const unproposedRows: number[] = [];
  const finals: PaymentDecision[] = code.decisions.map((cd) => {
    const p = byRow.get(cd.rowId);
    if (!p) { unproposedRows.push(cd.rowId); return cd; }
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
    result,
    overrides,
    rejectedFindings: rejected,
    acceptedFindings: accepted,
    proposals: o.proposals,
    unproposedRows,
    unknownRows,
  }, null, 2));

  return { verdict, result, acceptedFindings: accepted, unknownRows, unproposedRows };
}

export interface DecisionsFile {
  runId: string;
  writtenAt: string;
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
