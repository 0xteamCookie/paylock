# Paylock build rules (for every builder)

Design source of truth: `C:/Projects/NOV-2026/forge-hk/notes/finale/03-paylock-design-v3.md`. Read sections A–L. **Section K overrides anything earlier in the file.**

Shared types: `packages/core/src/types.ts`. Do not change them without asking the orchestrator. If you need a field, say so in your report.

## Package boundaries and public APIs

The names below are fixed. Code against them even before they exist.

### `@paylock/core` (pure, no I/O except `loadCase`)

```ts
loadCase(caseDir: string, opts?: { policyOverrides?: Partial<Policy> }): Promise<CaseInput>
// Reads payment_run / vendors / ledger as CSV or XLSX, policy.yaml and inbox/*.eml|*.txt.
// For .eml it uses @paylock/docs parseEml.
// Maps column aliases (Tally, Zoho, QuickBooks, Xero, SAP names) to the canonical shape.
// Unmappable required columns become InputProblem entries. It never throws on bad data.
defaultPolicy(runDate?: string): Policy
runChecks(input: CaseInput, ctx: { findings: AgentFinding[]; extractions: InvoiceExtraction[] }): RunResult
// All C01–C27 rules, precedence, payable maths, TDS, credit notes and flags. Deterministic.
reconcileStatement(input: CaseInput, vendorId: string, statement: StatementLine[], statementFile: string): StatementReconciliation
normaliseInvoiceNo(s: string): string
validateIfsc(s: string): boolean
validateIban(s: string): boolean
validateGstin(s: string): { ok: boolean; stateCode?: string; pan?: string; problems: string[] }
parseMoney(s: string, currency?: Currency): Minor | undefined   // "1,23,456.50", "₹ 1,23,456", "123456.5"
parseDate(s: string): IsoDate | undefined                      // DD-MM-YYYY first
formatMoney(m: Minor, c: Currency): string                     // "₹1,23,456.50"
```

### `@paylock/docs` (document and email handling, no model calls)

```ts
parseEml(path: string, caseDir: string): Promise<InboxMessage>   // also .txt with From:/Date:/Subject: lines
extractPdfText(path: string): Promise<{ pages: string[]; hasTextLayer: boolean }>
extractInvoiceFromText(file: string, pages: string[]): InvoiceExtraction   // regex/heuristic first pass
validateExtraction(ex: InvoiceExtraction, pages: string[] | null): InvoiceExtraction
// Code re-check: arithmetic, GSTIN, PAN-in-GSTIN, and quotes present in the text. Sets validated/problems.
domainSimilarity(a: string, b: string): { distance: number; lookalike: boolean; reason?: string }
emailRiskSignals(msg: InboxMessage, vendor?: Vendor): { code: string; detail: string }[]
// e.g. reply-to differs, lookalike domain, urgency or secrecy words, instructions to an AI or to skip checks
```

### `@paylock/mcp` (MCP server "paylock", streamable HTTP on 127.0.0.1:8787/mcp)

- Read tools:
  - `load_case`
  - `list_payments`
  - `get_vendor`
  - `vendor_history`
  - `list_documents`
  - `read_document`: text pages, or `needs_vision` plus a file path
  - `record_extraction`
  - `parse_email`
  - `run_checks`
  - `reconcile_statement`
  - `get_evidence`
- Decide tool: `propose_decisions`. It runs the gate and writes `.runs/<runId>/decisions.json` before any approval.
- Write tools (annotated `destructiveHint: true`):
  - `release_payments`
  - `send_supplier_query`
  - `update_vendor_bank`
- Safe tool: `hold_payment`.
- Every result is at most about 8 KB. Paginate with `cursor`.
- State lives in SQLite (`node:sqlite`) under `.runs/`.
- Bank adapter interface: INR is `PAYLOCK_BANK=mock | cashfree`; each other currency is routed with `PAYLOCK_BANK_<CCY>` (USD: increase | airwallex; EUR and GBP: wise | airwallex). Everything else, and the default, is mock.
- `verify_bank_account` (read, informational): Cashfree bank account check with a name-match score and the bank's registered name. Returns "not configured" unless `PAYLOCK_BANK=cashfree` with keys. It never changes a decision.
- Live sandbox probe: `npm run sandbox:check` (needs `.env`, prints PASS/FAIL with status codes only). Unit tests never call a sandbox; they use `packages/mcp/test/fixtures/sandbox.json`.
- Sandbox notes (14 Dec 2026): Cashfree allows one beneficiary per account + IFSC, so the adapter looks it up first. Payouts balance has no working v2 route (`/payout/balance` needs a paymentInstrumentId). Test transfers end REJECTED / ERROR_SELECTING_FUND_SOURCE until the payouts balance is funded. Secure ID bank verification answers "service not enabled for this account" until it is enabled. Wise funding from a personal token returns 403 (PSD2), so the sandbox simulation endpoints move the transfer; on a live host that is reported as FAILED.

### `@paylock/agent` (TrueForge integration)

- `startTrueForge()`
- `registerProvider()`
- `registerMcp()`
- `ensureAgent()`
- `runCase(caseDir, opts)`: streams events, answers approvals through a callback, returns `RunResult` plus session id and cost.
- CLI: `npm run run-case -- <caseDir> [--model haiku] [--eval-auto-approve]`.
- Model for live runs, first match wins: the per-run choice (`--model`, or `model` in `POST /runs`, picked from `GET /models`), then `PAYLOCK_MODEL` in `.env`, then the model in `agent/paylock-agent.json`. Aliases (`sonnet`, `haiku`, `gpt`) and full gateway ids both work. A model other than the manifest's runs on an agent copy named `paylock-agent-<model>`.

### `apps/web`

- Vite + React.
- Talks to a small local API (served by `@paylock/agent`, port 8788) plus TrueForge directly, via `@truefoundry/trueforge-ui` for chat and approvals.

## Running the eval

`scripts/eval.ts` scores Paylock against each case's `expected.json`. Rules mode (the default) runs the code checks only and is free. Agent mode (`--mode agent`) runs the live agent once per case and costs about $0.65 per case.

Pick what to run:

- `--suite <name>`: a named list from `eval.config.json`. `smoke` is the three samples, `hard` is the cases where rules mode gets a payment wrongly released or wrongly held, `full` is every case, `heldout` is the held-out cases.
- `--cases a,b,c`: your own list. Use case names (`case-03`), globs (`heldout-*`) or paths (`samples/clean-week`).
- `--repeat N`: run each case N times and report, per row, how often the runs gave the same decision.
- `--model <gateway model id>`: use another model for this eval only, for example `tfgateway/opus`. `agent/paylock-agent.json` is not changed; the eval registers a separate copy of the agent.
- `--max-cost <usd>`: stop starting new runs once the spend plus the estimate for the next run would pass this. The run in progress finishes.
- `--dry-run`: print the cases, repeats and an estimated cost, and start nothing. The estimate uses the last cost recorded for each case in `eval-results/`, or $0.65 when there is none.

Examples:

```
npm run eval:hard -- --mode agent --dry-run
npm run eval:smoke -- --mode agent --repeat 3 --max-cost 5
npm run eval -- --mode agent --cases case-03,heldout-* --model tfgateway/opus
```

`npm run eval:smoke`, `eval:hard` and `eval:full` only add `--suite`; add `-- --mode agent` to run the live agent.

During an agent run each finished case prints its cost and the running total. The summary shows total cost, cost per run and time. All of it, plus the repeat agreement, is saved in `eval-results/<time>.json`.

## Xero connector

`packages/agent/src/connectors/xero/`. Paylock pulls bills that are ready to pay (ACCPAY, AUTHORISED), checks them, and writes the outcome back after a person signs.

- **Env:** `XERO_CLIENT_ID`, `XERO_CLIENT_SECRET`, `XERO_REDIRECT_URI` (default `http://localhost:8798/connect/xero/callback`, must match the Xero app exactly, so run the API with `PAYLOCK_API_PORT=8798` while connecting).
- **Scopes:** granular only (`accounting.invoices`, `payments`, `contacts`, `attachments`, `settings.read`, plus `offline_access`). Not `accounting.transactions`.
- **Routes (agent API):** `GET /connect/xero`, `GET /connect/xero/callback`, `GET /connect/xero/status`, `POST /connect/xero/disconnect`, `POST /connect/xero/sync` (returns `{caseDir, bills, vendors}`; start a run with `POST /runs {caseDir}`), `POST /connect/xero/writeback {runId, caseDir}` (retry).
- **Files (gitignored):** `data/xero-tokens.json` (mode 600; the refresh token rotates on every use), `data/xero-bank-master.json` (bank details Paylock last verified per contact), `data/xero-inbox/*.eml`, `uploads/xero/<time>/` (synced case folders, each with `source.json`).
- **Bank details:** `Contact.BankAccountDetails` is written as `IBAN GB29NWBK60161331926819 BIC NWBKGB2L`, `SC 601613 AC 31926819` or `ABA 021000021 AC 123456789`; the parser also accepts looser text. vendors.csv uses the verified record in `xero-bank-master.json`, payment_run.csv uses what Xero holds now, so a changed account is a bank mismatch. `POST /connect/xero/sync {"adoptBank": true}` records today's details as verified for contacts with no record.
- **Write-back:** `xeroAfterRun` (called from `startRun` in api.ts when a run ends) writes a Payment for released and adjusted rows that have a payout, a History note for adjusted rows, and `HELD: <reason>, Paylock run <id>` for held rows. Runs whose case folder has no `source.json` are ignored. Each row is written once.
- **Limits:** 60 calls/min and 5 concurrent (queued), 429 back-off from `Retry-After`, 950 calls/day cap, 60 s GET cache.
- **Demo data:** `npm run xero:seed` creates the demo set (records tagged `PL-`); `npm run xero:reset-seed` voids it. The Demo Company resets every 28 days: reconnect and seed again.

## Conventions

- **TypeScript, ESM, run with `tsx`.** No build step.
- Strict TS: `npx tsc -p tsconfig.json --noEmit` must pass.
- Tests use vitest under `packages/<pkg>/test/*.test.ts`. Run with `npx vitest run packages/<pkg>`.
- **Money:** integer minor units only. Never use floats for money.
- **No model calls outside TrueForge.** No package other than the TrueForge session may call an LLM or the gateway.
- **Secrets:**
  - Never print, log or commit keys.
  - Read them from `process.env`; the root `.env` is loaded by the agent package.
  - The Daytona key's name is `DAYTON_API_KEY` (spelled that way on purpose).
- **Dependencies:** they are already installed. Do not run `npm install` without asking the orchestrator; concurrent installs break the lockfile. If you need a package, name it in your report.
- **Git:** do not commit. The orchestrator commits after review.
- **Writing:**
  - plain, short comments;
  - user-facing text a clerk understands;
  - no emojis.
- **Paths:** Windows 11 with Git Bash. Use `path.join`, and don't assume `/tmp`.
