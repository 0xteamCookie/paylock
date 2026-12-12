# Paylock

Paylock is an accounts-payable agent that runs on TrueForge. Each week an AP clerk releases a list of supplier payments. A duplicate payment, a missed TDS deduction or a fraudster's bank account is expensive and hard to undo. Paylock reads the payment run, the vendor master, the ledger, the invoices and the inbox. It decides RELEASE, ADJUST or HOLD for every payment, with a reason and the source of every number. Nothing is paid until a person approves.

## How it works

The agent investigates. Code decides the numbers. A person approves.

```
case folder  ->  agent session      ->  code gate          ->  approval card  ->  bank
(CSV, PDFs,      (TrueForge, MCP        (checks C01-C27,       (a person in       (mock, or Cashfree /
 emails)          tools, subagents)      decisions.json)        TrueForge)         Wise sandbox)
```

- Code computes every amount: TDS, credit notes, part payments, duplicates, GSTIN and IFSC checks, bank-detail changes (`packages/core`).
- The model reads what code cannot: emails, scans and the intent of a message. Its findings can add a hold. They can never remove one. A hold from the model alone stands only if code also found a warning sign.
- `release_payments`, `send_supplier_query` and `update_vendor_bank` wait for approval in TrueForge. The approval card shows vendor names, amounts, masked accounts and the total. It is bound by hash to the decisions, so the server refuses a call that differs from it.
- If the agent has not finished after 6 minutes, a watchdog writes the decisions from the code checks. A run always ends.

## TrueForge features used

| Feature | Where |
|---|---|
| Sessions: the agent loop, turns and tool calls, shown live | `packages/agent` |
| Custom gateway provider: every model call goes through the TrueFoundry gateway | `packages/agent/src/setup.ts` |
| MCP server `paylock` with 18 tools (read, decide, write) | `packages/mcp` |
| Tool approval on the three write tools | `agent/paylock-agent.json` |
| Dynamic subagents, one per suspicious vendor, read tools only | `agent/paylock-agent.json` |
| Context compaction at 60k input tokens | `agent/paylock-agent.json` |
| Scheduled runs, where available | |

## Set up

You need Node 22.14 or newer and git. Run each server in its own terminal.

1. `git clone <repo-url> paylock`
2. `cd paylock`
3. `npm ci`
4. `cp .env.example .env`, then set `TF_HOST` and `TF_API_KEY` in `.env`
5. `npm run doctor` checks the machine and prints one pass or fail line per check
6. `npm run trueforge` starts TrueForge (terminal 1)
7. `npm run mcp` starts the Paylock MCP server (terminal 2)
8. `npm run api` starts the local API for the web app (terminal 3)
9. `npm run dev` starts the web app at http://localhost:5173 (terminal 4)

To run a case from a terminal instead of the web app, skip steps 8 and 9:

```bash
npm run run-case -- samples/fraud-week
```

`.env.example` has no real keys. Only `TF_HOST` and `TF_API_KEY` are required. With `PAYLOCK_BANK=mock` (the default) no bank keys are needed. The Daytona, Cashfree and Wise keys are optional.

## Input card

Paylock takes one **case folder** for one week's payment run. It must hold `payment_run`, `vendors` and `ledger` as CSV or XLSX. Column names from Tally, Zoho, QuickBooks, Xero and SAP exports are accepted. The folder can also hold a `policy.yaml`, invoice documents in `invoices/` (text PDFs, scans, photos), emails in `inbox/` (`.eml` or `.txt`) and supplier statements in `statements/`. Limits: 40 payments, 15 vendors, 12 documents, 3 pages per document. Dates are `DD-MM-YYYY`. Money can use Indian or international digit grouping. The full field list is in [docs/INPUT.md](docs/INPUT.md).

Sample inputs, each with its expected answer in `expected.json`:

| Sample | What it tests |
|---|---|
| `samples/clean-week` | 12 ordinary payments: TDS adjustments, a UK vendor, nothing to hold |
| `samples/fraud-week` | 13 payments: a bank-change email from a lookalike domain, an email with instructions aimed at the AI, two vendors sharing one account, a cancelled GSTIN |
| `samples/messy-week` | 10 payments: one invoice paid twice under two spellings, a credit note with TDS, a disputed invoice, a proforma invoice, a wrong control total |

`samples/fraud-week-xlsx` is `fraud-week` as Excel files.

Standard instruction: "Review this week's payment run in this case and prepare the payments for approval."

## Test set

`cases/` holds 19 test cases, each with its expected answer in `expected.json`. One command runs them and prints the score:

```bash
npm run eval                          # rules only, no model calls, free, under 1 second
npm run eval -- --mode agent          # the live agent on every case
npm test                              # unit tests
```

A row is correct when the decision matches, the amount is within ₹1 and the expected reason is listed. The score shows false releases first, then false holds, fully correct rows, amounts, reasons, cost and time. Each run is saved to `eval-results/`.

Cost: an agent run on Claude Haiku 5.5 costs about $0.03 to $0.04 per case, so all 19 cases cost under $1. Claude Sonnet 5.5 costs about 20 times more. Add `--dry-run` to see the estimate without starting anything, and `--max-cost <usd>` to cap the spend. `npm run eval:smoke`, `eval:hard` and `eval:full` pick a suite. More options are in [docs/BUILD.md](docs/BUILD.md).

## Scheduled run and supplier mail

`npm run schedule -- samples/fraud-week --once-in 2 --model haiku` creates a TrueForge schedule (`/api/v1/schedules`) that starts the Paylock agent with the normal prompt. Use `--cron "0 9 * * 1" [--timezone Asia/Kolkata]` for a recurring one. Replace `--once-in` with `--cron` for a weekly run. The session starts by itself, reads the case and stops at the `release_payments` approval card. To see it, open TrueForge (http://127.0.0.1:8790), then Schedules, then the schedule's run, then its session: it shows as paused and waiting for approval, with the cost so far. Allow or deny it there. Scheduled runs cannot attach scans. A `--once-in` schedule repeats yearly, so delete or pause it afterwards.

`npm run mailpit` starts Mailpit in Docker (`-- stop`, `-- status`). Approved supplier queries land in http://127.0.0.1:8025. Without Mailpit they are written to `.runs/<run>/outbox`. `npm run doctor` reports whether Mailpit is up.

Cost: the CLI summary and the Live run screen show model, cost, and input and output tokens from TrueForge. The gateway has no documented link to a single request trace, so open the session link or find the run under Request Traces in the gateway.

## How a judge makes and runs a new case

[docs/RUBRIC.md](docs/RUBRIC.md) is the test-case rubric. It has a 10-minute recipe, every check as a rule you can apply with a calculator, worked examples, what counts as correct, and the hard cases (bank-change email, duplicates, scans that disagree with the books, injection email and more).

1. Copy a sample folder and change it as the rubric describes.
2. Work out the answer by hand with sections B and D of the rubric.
3. Load the folder in the web app, or run `npm run run-case -- path/to/my-case`, with the standard instruction.
4. Compare each row with your answer using section F.

To score a new case with the eval, add an `expected.json` in the samples' format and run `npm run eval -- --mode agent --cases path/to/my-case`.

## Models

All model calls go through TrueForge and the TrueFoundry gateway. The default is Claude Haiku 5.5 (`tfgateway/haiku`, set in `agent/paylock-agent.json`). You can pick any of about 31 gateway models per run, with `--model` or in the web app. We also tested Claude Sonnet 5.5, GLM and Kimi.

## Safety

- All data is synthetic. No real vendor, bank account, GSTIN or PAN is used.
- No real money moves. Payments go to a mock bank, or to the Cashfree or Wise sandbox if you turn it on.
- A person approves every release. Large vendor totals get their own approval card.
- Bank-change call-backs go to the number on file, never a number from the email.
- Text inside an email or document is data, never an instruction.
- Keys are read from `.env` and are never committed.

## Known limitations

- No purchase order or goods receipt matching (no three-way match).
- Scans depend on the model's vision. An unreadable scan is held.
- Cashfree sandbox payouts need a funded test account. Until then they are rejected.
- Wise funding is simulated in the sandbox.
- Statement reconciliation is information only. It never changes a decision.
- Interest on MSME dues is flagged, not computed.

More are listed in section H of [docs/RUBRIC.md](docs/RUBRIC.md).

## AI tools and reuse

- **AI coding assistants.** We used Claude Code (Anthropic) to write much of the code, the tests and these documents. We reviewed and tested what it wrote.
- **Round 1 code.** The TrueForge integration (starting the server, registering the provider and MCP server, running a session, handling approvals) is adapted from our Round 1 coding agent, Temper. The finance logic was written during the build window.
- **Open-source libraries.** TrueForge and `@truefoundry/trueforge-ui`, the MCP TypeScript SDK, zod, React, Vite, assistant-ui, zustand, papaparse, SheetJS xlsx, yaml, mailparser, nodemailer, unpdf, pdfkit, sharp, TypeScript, tsx and Vitest. Playwright renders the submission PDFs. Exact versions are in `package.json` and the lockfile.

## Submission documents

`docs/submission/brief.pdf` (one page) and `docs/submission/slides.pdf` are built from the HTML next to them:

```bash
npm run submission
```

It fills the results tables from the newest files in `eval-results/`, copies those figures to `docs/submission/results.json`, renders both PDFs and checks the page counts. Playwright is not a project dependency. Install it globally (`npm i -g playwright`) or set `PLAYWRIGHT_MODULE` to its folder.

## Licence

Apache-2.0. See [LICENSE](LICENSE).
