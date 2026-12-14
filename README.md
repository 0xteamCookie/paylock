# Paylock

Paylock is an accounts-payable agent that runs on TrueForge. Each week an AP clerk has a list of supplier payments to release. Paying the wrong amount, paying a duplicate, or paying a fraudster's bank account is expensive and hard to undo. Paylock reads the payment run, the vendor master, the ledger, the invoices and the inbox. It holds anything wrong, corrects the amounts (TDS, credit notes, part payments), and shows the clerk a decision for every payment with the source of every number. Nothing is paid until a person approves.

## How it works

The agent investigates. Code verifies. A person approves.

```
  case folder                TrueForge session (agent)                 code gate               person
 (CSV, PDFs, emails)         reads, asks tools, spawns                 re-computes every       approves or
        |                    vendor subagents, drafts                  number, can only        rejects each
        v                    findings                                  add holds               payment
  +-----------+   MCP tools   +------------------+   propose    +---------------+  approval  +---------+
  | MCP server| <-----------> |  Paylock agent   | -----------> |  check engine | ---------> | release |
  | (read +   |               |  (main + vendor  |   decisions  |  C01 - C27    |   card     | (sandbox|
  |  write)   |               |   subagents)     |              |  decisions.json|            |  bank)  |
  +-----------+               +------------------+              +---------------+            +---------+
```

- The model never does arithmetic that matters. Amounts, TDS, credit notes and formats are computed by code in `packages/core`.
- The model reads what code cannot: emails, scans and photos, and the intent of a message. Its findings can add a hold. They cannot remove one that code raised.
- Only the main agent can release payments, send supplier queries or update vendor bank details. Each of these waits for approval in TrueForge.

## TrueForge features used

| Feature | Where |
|---|---|
| Sessions (the agent loop, turns and tool calls shown live) | `packages/agent` |
| MCP server (read tools, decision tool, write tools) | `packages/mcp` |
| Tool approval (release, supplier queries, bank updates; a second approval for large vendor totals) | main agent's write tools |
| Subagents (one per flagged vendor; a vision subagent for scans and photos) | `packages/agent` |
| Sandbox and skills (optional: statement reconciliation script, audit pack) | `agent/skills` |
| Context compaction (long runs with many documents) | session settings |
| Cost and token metrics (shown per case and in the eval) | eval output |

## Set up

You need Node 22.14 or newer and git.

```bash
git clone <this repo url> paylock && cd paylock
npm install
cp .env.example .env            # then edit .env: set TF_HOST and TF_API_KEY
npm run trueforge               # terminal 1: starts the TrueForge server
npm run mcp                     # terminal 2: starts the Paylock MCP server
npm run dev                     # terminal 3: starts the web app
# open http://localhost:5173
```

To run one case without the web app:

```bash
npm run run-case -- samples/fraud-week
```

`.env.example` has no real keys. Only `TF_HOST` and `TF_API_KEY` are needed. The Daytona, Cashfree and Wise keys are optional. With `PAYLOCK_BANK=mock` (the default) no bank account or key is needed.

## Input card

Paylock takes a **case folder** for one week's payment run:

- `payment_run.csv` or `.xlsx`: the payments to make (vendor, invoice numbers, amount, bank account, IFSC or IBAN, mode);
- `vendors.csv`: the vendor master (bank details, GSTIN, PAN, TDS section, MSME category, status);
- `ledger.csv`: the books (invoices, credit notes, payments, TDS lines). Tally, Zoho, QuickBooks, Xero and SAP exports are accepted;
- optional: `policy.yaml`, `invoices/` (text PDFs, scans, photos), `inbox/` (`.eml` or `.txt`), `statements/`.

Limits: 40 payments, 15 vendors, 12 documents, 3 pages per document. Dates `DD-MM-YYYY`. Money with Indian or international grouping.

Full field list, allowed values and examples: [docs/INPUT.md](docs/INPUT.md). Three sample cases are in `samples/`.

## How a judge makes a new case

[docs/RUBRIC.md](docs/RUBRIC.md) has a 10-minute recipe, every check as a rule you can apply with a calculator, four worked examples, what counts as correct, and a catalogue of hard cases (bank-change email, duplicates, scans that disagree with the books, injection email, and more).

## Scheduled run and supplier mail

`npm run schedule -- samples/fraud-week --once-in 2 --model haiku` creates a TrueForge schedule (`/api/v1/schedules`) that starts the Paylock agent with the normal prompt. Use `--cron "0 9 * * 1" [--timezone Asia/Kolkata]` for a recurring one. Replace `--once-in` with `--cron` for a weekly run. The session starts by itself, reads the case and stops at the `release_payments` approval card. To see it, open TrueForge (http://127.0.0.1:8790), then Schedules, then the schedule's run, then its session: it shows as paused and waiting for approval, with the cost so far. Allow or deny it there. Scheduled runs cannot attach scans. A `--once-in` schedule repeats yearly, so delete or pause it afterwards.

`npm run mailpit` starts Mailpit in Docker (`-- stop`, `-- status`). Approved supplier queries land in http://127.0.0.1:8025. Without Mailpit they are written to `.runs/<run>/outbox`. `npm run doctor` reports whether Mailpit is up.

Cost: the CLI summary and the Live run screen show model, cost, and input and output tokens from TrueForge. The gateway has no documented link to a single request trace, so open the session link or find the run under Request Traces in the gateway.

## Testing

```bash
npm test         # unit tests for the checks, TDS, credit notes, parsing
npm run eval     # runs every case in cases/ and prints the score
```

The eval compares each result with the case's expected answer: decision, amount within ₹1, and the expected reason code. It reports false releases first, then false holds, decision accuracy, exact amounts, reason accuracy, source validity, cost and time. It also runs a rules-only baseline with no model, for comparison.

## Models

All model calls go through the TrueFoundry gateway, from a TrueForge session.

| Role | Model |
|---|---|
| Main agent | `claude-sonnet-5-5` |
| Subagents and document extraction | `claude-haiku-5-5` |
| Fallback | `gpt-6.1-sol` |

## Safety

- All data is synthetic. No real vendor, bank account, GSTIN or PAN is used.
- No real money moves. Payments go to a mock bank, or to a sandbox if you turn it on.
- A person approves every release. Large vendor totals need a second approval.
- The agent never calls a phone number or bank detail given in an email. Call-backs go to the number on file.
- Text inside an email or document is treated as data, never as an instruction.
- Keys are read from `.env` and are never committed.

## Reuse declaration

- The TrueForge integration code (starting the server, registering the provider and MCP server, running a session, handling approvals) is adapted from our Round 1 project, Temper. Everything else was written during the build window.
- Open-source libraries (see `package.json` and the lockfile for exact versions): TypeScript, tsx, Vitest, Vite, React, papaparse, mailparser, pdfkit and a Node PDF text library, sharp, yaml, and the TrueFoundry TrueForge packages including `@truefoundry/trueforge-ui`.

## Licence

Apache-2.0. See [LICENSE](LICENSE).
