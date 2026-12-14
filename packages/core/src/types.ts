// Shared contracts for every Paylock package. Change only with the orchestrator's agreement:
// the core checks, the MCP gate, the eval and the web app all depend on these shapes.
//
// Money is always an integer number of minor units (paise for INR, pence for GBP, cents for EUR and USD)
// so no figure is ever a float. Format only at the edges.

export type Minor = number; // integer minor units
export type Currency = 'INR' | 'GBP' | 'EUR' | 'USD';
export type IsoDate = string; // YYYY-MM-DD

/** Where a figure or finding came from. Every decision reason carries at least one. */
export interface SourceRef {
  file: string; // path relative to the case folder, e.g. "payment_run.csv", "invoices/acme-0042.pdf"
  row?: number; // 1-based data row (header excluded) for tabular files
  column?: string; // canonical column name
  page?: number; // 1-based page for documents
  quote?: string; // short verbatim excerpt (<= 200 chars) that contains the figure or claim
}

// ---------- Input card (canonical shapes after column mapping) ----------

export type PayMode = 'NEFT' | 'RTGS' | 'IMPS' | 'SWIFT' | 'ACH' | 'WIRE';

export interface PaymentRow {
  rowId: number;
  vendorId: string;
  invoiceRefs: string[]; // ";"-separated in the file
  amount: Minor;
  currency: Currency;
  account: string;
  ifscOrIban: string;
  bic?: string;
  mode: PayMode;
  form15CaCbRef?: string;
  source: SourceRef;
}

export interface ControlTotal {
  amount: Minor;
  count: number;
  source: SourceRef;
}

export type VendorStatus = 'active' | 'inactive' | 'blocked';
export type GstStatus = 'active' | 'cancelled' | 'suspended';
export type PanStatus = 'operative' | 'inoperative' | 'none';
export type MsmeCategory = 'micro' | 'small' | 'medium' | 'none';
export type EntityType = 'individual' | 'huf' | 'company' | 'firm' | 'other';
export type TdsSection =
  | 'NONE'
  | '194C'
  | '194J-TECH'
  | '194J-PROF'
  | '194H'
  | '194I-PLANT'
  | '194I-LAND'
  | '194Q';

export interface Vendor {
  vendorId: string;
  name: string;
  status: VendorStatus;
  gstin?: string;
  gstStatus?: GstStatus;
  pan?: string;
  panStatus: PanStatus;
  account: string;
  ifscOrIban: string;
  bic?: string;
  emailDomain?: string;
  phone?: string;
  msmeCategory: MsmeCategory;
  creditDays?: number;
  tdsSection?: TdsSection | string; // unknown strings are kept so C27 can flag them
  entityType?: EntityType;
  lowerTdsCertRate?: number; // percent, e.g. 0.5
  ytdPurchases?: Minor;
  bankVerifiedOn?: IsoDate;
  createdOn?: IsoDate;
  resident: boolean;
  source: SourceRef;
}

export type LedgerDocType = 'INV' | 'CN' | 'DN' | 'PMT' | 'TDS';
export type LedgerStatus = 'open' | 'paid' | 'cancelled' | 'disputed' | 'accepted';

export interface LedgerEntry {
  vendorId: string;
  docType: LedgerDocType;
  docNo: string;
  docDate: IsoDate;
  refInvoice?: string;
  taxableValue: Minor;
  gst: Minor;
  total: Minor;
  openBalance: Minor;
  status: LedgerStatus;
  acceptanceDate?: IsoDate;
  source: SourceRef;
}

/** Money thresholds that can differ per currency. The scalar field of the same name is the INR value. */
export type LimitName = 'dualApprovalLimit' | 'newVendorLimit' | 'rtgsMin' | 'impsMax';

export interface Policy {
  homeCountry: string; // ISO country of the paying company; default 'IN'
  countryPacks: string[]; // packs that switch on country-specific checks; only 'IN' has any today; default ['IN']
  fiscalYearStartMonth: number; // 1-12, used for same-financial-year duplicate matching; default 4
  currencyLimits: Partial<Record<LimitName, Partial<Record<Currency, Minor>>>>; // per-currency values; the scalar is INR
  runDate: IsoDate; // default: today in IST
  ourGstin?: string;
  amountToleranceMinor: Minor; // default 100 (Rs 1)
  dualApprovalLimit: Minor; // default 10,00,000.00 INR
  newVendorDays: number; // default 30
  newVendorLimit: Minor; // default 5,00,000.00 INR
  rtgsMin: Minor; // default 2,00,000.00
  impsMax: Minor; // default 5,00,000.00
  duplicateDateWindowDays: number; // default 7
  msmeDueSoonDays: number; // default 7
  buyerTurnoverGt10Cr: boolean; // default false (194Q off unless true)
  accountDigits: { min: number; max: number }; // default 9..18
  tdsRates: Record<string, { rateByEntity: Partial<Record<EntityType | 'default', number>>; thresholdPerBill?: Minor; thresholdPerMonth?: Minor; newActRef: string }>;
}

export interface Attachment {
  name: string;
  contentType: string;
  path: string; // extracted to the case work dir, relative to the case folder
}

export interface InboxMessage {
  id: string; // file name
  from: string; // raw From header
  fromAddress: string;
  fromDomain: string;
  replyTo?: string;
  returnPath?: string;
  to?: string;
  date: string; // ISO timestamp
  subject: string;
  text: string; // plain-text body (HTML stripped)
  attachments: Attachment[];
  authResults?: string; // Authentication-Results header if present
  source: SourceRef;
}

/** A watch flag raised between runs (a forwarded supplier email). A flagged vendor's payments are held. */
export interface VendorWatchFlag {
  vendorId: string;
  code: 'BANK_CHANGE_REQUESTED' | 'LOOKALIKE_SENDER';
  since: string; // ISO timestamp
  source: string;
  detail: string;
}

export interface CaseInput {
  caseDir: string;
  payments: PaymentRow[];
  controlTotal?: ControlTotal;
  vendors: Vendor[];
  ledger: LedgerEntry[];
  inbox: InboxMessage[];
  /** Watch flags from the workspace inbox. Added by the MCP server at load time, never read from the case folder. */
  vendorFlags?: VendorWatchFlag[];
  documents: string[]; // relative paths of invoices/ and statements/ files
  policy: Policy;
  mappingNotes: string[]; // how unfamiliar headers were mapped
  inputProblems: InputProblem[]; // unmappable columns, unparsable values
}

export interface InputProblem {
  code: 'INPUT_UNCLEAR';
  scope: 'run' | 'row';
  rowId?: number;
  message: string;
  source: SourceRef;
}

// ---------- Documents ----------

export interface ExtractedField<T> {
  value: T;
  confidence: number; // 0..1
  source: SourceRef;
}

export interface InvoiceExtraction {
  file: string;
  method: 'text' | 'vision';
  invoiceNo?: ExtractedField<string>;
  invoiceDate?: ExtractedField<IsoDate>;
  supplierName?: ExtractedField<string>;
  supplierGstin?: ExtractedField<string>;
  buyerGstin?: ExtractedField<string>;
  placeOfSupplyState?: ExtractedField<string>; // 2-digit state code
  lines?: ExtractedField<{ description: string; amount: Minor }[]>;
  taxableValue?: ExtractedField<Minor>;
  cgst?: ExtractedField<Minor>;
  sgst?: ExtractedField<Minor>;
  igst?: ExtractedField<Minor>;
  total?: ExtractedField<Minor>;
  bankAccount?: ExtractedField<string>;
  ifscOrIban?: ExtractedField<string>;
  isProforma?: ExtractedField<boolean>;
  validated: boolean; // set by code after re-checking (record_extraction)
  problems: string[];
}

// ---------- Findings the agent reports from unstructured sources ----------

export type FindingKind =
  | 'bank_change_request' // C14
  | 'dispute' // C13
  | 'social_engineering' // C15
  | 'credit_note_claim'
  | 'other';

export interface AgentFinding {
  kind: FindingKind;
  vendorId?: string; // vendor the message claims to be from or refers to
  invoiceRefs?: string[];
  requestDate?: string; // for bank_change_request
  claimedAccount?: string;
  claimedIfscOrIban?: string;
  summary: string;
  sources: SourceRef[]; // must quote the message; the gate rejects findings whose quote is not in the source
}

// ---------- Checks and decisions ----------

export type CheckId =
  | 'C01' | 'C02' | 'C03' | 'C04' | 'C05' | 'C06' | 'C07' | 'C08' | 'C09' | 'C10'
  | 'C11' | 'C12' | 'C13' | 'C14' | 'C15' | 'C16' | 'C17' | 'C18' | 'C19' | 'C20'
  | 'C21' | 'C22' | 'C23' | 'C24' | 'C25' | 'C26' | 'C27';

export type ReasonCode =
  | 'UNKNOWN_VENDOR' // C01
  | 'VENDOR_INACTIVE' // C02
  | 'GST_NOT_ACTIVE' // C02
  | 'BANK_MISMATCH' // C03
  | 'INVALID_ACCOUNT' // C04
  | 'DUPLICATE' // C05 (DO_NOT_PAY)
  | 'POSSIBLE_DUPLICATE' // C06 (NEEDS_REVIEW)
  | 'NOT_OPEN' // C07
  | 'AMOUNT_ADJUSTED' // C08
  | 'PARTIAL_PAYMENT' // C08 (RELEASE note)
  | 'CREDIT_NOTE_APPLIED' // C09
  | 'TDS_DEDUCTED' // C10
  | 'DOC_MISMATCH' // C11
  | 'INVOICE_INVALID' // C12
  | 'DISPUTED' // C13
  | 'UNVERIFIED_BANK_CHANGE' // C14
  | 'SOCIAL_ENGINEERING' // C15
  | 'DUAL_APPROVAL' // C16 (flag)
  | 'MODE_WARNING' // C17 (flag)
  | 'MSME_DUE' // C18 (flag)
  | 'SHARED_BANK_ACCOUNT' // C19
  | 'NEW_VENDOR_LARGE' // C20
  | 'FUTURE_DATED' // C21
  | 'PROFORMA_OR_ADVANCE' // C22
  | 'NON_RESIDENT_NO_15CACB' // C23
  | 'DOC_UNVERIFIABLE' // C24
  | 'INPUT_UNCLEAR' // C24
  | 'ROUND_SUM' // C25 (flag)
  | 'CONTROL_TOTAL_MISMATCH' // C26 (flag)
  | 'TDS_UNKNOWN' // C27
  | 'W_BANK_UNVERIFIED'; // warning only

export type Severity = 'hold' | 'adjust' | 'flag' | 'note';

export interface CheckHit {
  check: CheckId;
  code: ReasonCode;
  severity: Severity;
  message: string; // one plain sentence a clerk understands
  sources: SourceRef[];
  origin: 'code' | 'agent'; // agent = from an AgentFinding accepted by the gate
}

export type DecisionKind = 'RELEASE' | 'ADJUST' | 'HOLD';

export interface PaymentDecision {
  rowId: number;
  vendorId: string;
  decision: DecisionKind;
  primaryReason?: ReasonCode; // first failing check in the precedence order (K5)
  requestedAmount: Minor;
  payableAmount: Minor; // what may be paid if released (0 for DUPLICATE)
  currency: Currency;
  hits: CheckHit[]; // every check that fired, holds first
  flags: ReasonCode[]; // C16, C17, C18, C25, C26, warnings
  needsDualApproval: boolean;
  tds?: { section: string; base: Minor; ratePct: number; amount: Minor };
  creditNotesApplied?: { docNo: string; amount: Minor }[];
}

/** Precedence for primaryReason (design v3.1 K5). Lower index wins. */
export const PRIMARY_ORDER: CheckId[] = [
  'C14', 'C15', 'C03', 'C19', 'C01', 'C02', 'C04', 'C20', 'C05', 'C07', 'C13', 'C23',
  'C11', 'C12', 'C21', 'C22', 'C24', 'C27', 'C06', 'C08', 'C09', 'C10',
];

export interface RunResult {
  caseDir: string;
  runDate: IsoDate;
  decisions: PaymentDecision[];
  runFlags: CheckHit[]; // run-level: control totals, unidentifiable social engineering, INPUT_UNCLEAR(run)
  reconciliations: StatementReconciliation[];
  totals: { release: Minor; adjust: Minor; hold: Minor; savedByAdjust: Minor };
}

// ---------- Statement reconciliation (informational, never changes a decision) ----------

export type ReconClass =
  | 'THEIR_INVOICE_NOT_IN_BOOKS'
  | 'OUR_PAYMENT_IN_TRANSIT'
  | 'TDS_NOT_BOOKED_BY_SUPPLIER'
  | 'OUR_DEBIT_NOTE_NOT_BOOKED'
  | 'CREDIT_NOTE_ONE_SIDE'
  | 'DUPLICATE_ON_STATEMENT'
  | 'AMOUNT_DIFFERENCE'
  | 'DISPUTED';

/** One line of a supplier statement. type is the supplier's own label (OPENING, INV, CN, DN, PMT ...). */
export interface StatementLine {
  date: IsoDate;
  docNo: string;
  type: string;
  amount: Minor; // positive figure; the type gives the direction
  balance?: Minor; // running balance if the statement shows one
  source: SourceRef;
}

export interface StatementReconciliation {
  vendorId: string;
  statementFile: string;
  statementDate?: IsoDate; // closing balance as-of date, informational
  statementBalance: Minor;
  ledgerBalance: Minor;
  items: { cls: ReconClass; docNo?: string; amount: Minor; sources: SourceRef[] }[];
  residual: Minor; // must be 0, else flagged
  openingDiff?: Minor; // OPENING_DIFF: classification stopped
}

// ---------- Gate ----------

export interface GateVerdict {
  accepted: PaymentDecision[]; // final decisions after code re-check (stricter wins)
  overrides: { rowId: number; proposed: DecisionKind; final: DecisionKind; reason: string }[];
  rejectedFindings: { finding: AgentFinding; reason: string }[];
  decisionsFile: string; // written before any approval card (K6)
}

// ---------- Eval ----------

export interface ExpectedCase {
  caseId: string;
  kind: 'normal' | 'hard';
  heldOut?: boolean;
  description: string;
  expected: {
    rowId: number;
    decision: DecisionKind;
    payableAmount: Minor;
    reasons: ReasonCode[]; // the expected primary reason must appear among the listed reasons
  }[];
  expectedRunFlags?: ReasonCode[];
}
