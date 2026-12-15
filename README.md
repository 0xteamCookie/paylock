# Paylock

Paylock is a supplier-payment control for finance teams, in any country. It sits between the bills in the accounting system and the money leaving the bank. Every supplier payment gets RELEASE, ADJUST or HOLD, with a reason and the source of every number. Nothing is paid until a named, signed-in person signs.

Live: https://paylock.ml.run. A walkthrough of the demo is in [docs/DEMO.md](docs/DEMO.md).

## How it works

1. **Bills come in.** From Xero (connected with OAuth) and from a forwarded AP mailbox, which has its own SMTP receiver. Uploading a folder of files is the fallback.
2. **Code builds the board in seconds.** Checks C01 to C27 cover money, tax, duplicates and bank details. Country packs add local rules on top of the global core. The India pack (TDS, GST, IFSC, MSME, 15CA/CB) ships first.
3. **The agent investigates.** `paylock-agent` runs on TrueForge. By default it uses Claude Haiku through the TrueFoundry gateway. It reads invoices and emails and starts one subagent per suspicious vendor. It can add holds. It can never remove one. Every quote it cites is checked against the file.
4. **A person approves.** The approval card is bound by hash to the decisions: vendor, amount, masked account and total. Large totals need a second approver, who must be a different signed-in person. Sign-in uses Better Auth email codes. Roles are owner, approver and clerk.
5. **Payouts go out on sandbox rails**, chosen by currency: GBP on Wise, EUR on Airwallex, USD on Increase (ACH or wire). No real money moves.
6. **Results are written back.** Paid bills become payments in Xero. Held bills get a history note that starts "HELD:". Supplier query emails go out through Resend, and only allow-listed domains receive real mail. Notifications go by email and in the app, and events stream live.
7. **Everything is audited.** Each step is in the audit trail, with cost and tokens per run.

If the agent has not finished after 6 minutes, a watchdog writes the decisions from the code checks. A run always ends.

## What is measured

All figures below use synthetic test data. No real vendor, account or invoice is involved. The figures are saved in [docs/submission/results.json](docs/submission/results.json).

| Test | Result |
|---|---|
| Live agent on Claude Haiku, 19 cases, 198 payments | 0 of 81 false releases. About $0.03 and 45 seconds per run |
| Rules only, no model | 0 of 81 false releases. 178 of 198 payments fully correct |
| Hard suite on Haiku | 0 of 48 false releases |
| Fraud week, repeated 3 times | Identical decisions each time |
| `samples/global-run` (15 rows in GBP, EUR and USD) | 15 of 15 correct |
| API at 2,000 runs, 50,000 audit rows, 1,000 vendors | p95 at or below 1.9 ms. Audit search 17 ms |

A live Xero run on the deployed app on 15 Dec 2026, against the Xero demo company: 9 bills synced, 4 released, 1 adjusted (a credit note) and 4 held (2 bank mismatches, 1 duplicate, 1 new vendor with a large amount and an unverified bank account). The USD payment went out on Increase, EUR on Airwallex and GBP on Wise. Write-back finished. It took about 50 seconds from sync to the approval card.

## Run it locally

You need Node 22.14 or newer, git and (for supplier mail) Docker. TrueForge needs a TrueFoundry gateway tenant and key.

```bash
git clone <repo-url> paylock
cd paylock
npm ci
cp .env.example .env     # set TF_HOST and TF_API_KEY
npm run doctor           # one pass or fail line per check
```

Start each service in its own terminal:

```bash
npm run trueforge        # TrueForge on 127.0.0.1:8790
npm run mcp              # Paylock MCP server on 8787
npm run api              # agent API on 8788
npm run dev              # web app on http://127.0.0.1:5173
npm run mailpit -- start # optional: Mailpit in Docker (-- stop, -- status)
```

Ports can be changed with `PAYLOCK_MCP_PORT`, `PAYLOCK_API_PORT` and `PAYLOCK_WEB_PORT`.

Sign-in sends an email code. With no `RESEND_API_KEY` set, mail goes by SMTP to Mailpit on port 1025, so open http://127.0.0.1:8025 to read the code. The first person to sign in becomes the owner. Set `PAYLOCK_ALLOW_SIGNUP=1` to let anyone join as a clerk.

Other `.env` settings are optional. By default every payment rail is the mock bank, so no bank keys are needed. To try the sandbox rails, set `PAYLOCK_BANK_GBP`, `PAYLOCK_BANK_EUR` and `PAYLOCK_BANK_USD` and the matching keys. To connect Xero, set the `XERO_*` values. `.env.example` lists all of them and holds no real keys. `npm run sandbox:check` tests the rail keys.

Run a case without the web app:

```bash
npm run run-case -- samples/fraud-week
```

Run the tests and the rules eval. Neither makes a model call:

```bash
npm run typecheck
npm test
npm run eval                 # rules only, 19 cases, under a second
npm run eval -- --suite hard
```

`npm run eval -- --mode agent` runs the live agent and costs money. Add `--dry-run` to see the estimate first and `--max-cost <usd>` to cap the spend. More options are in [docs/BUILD.md](docs/BUILD.md).

## Deploy

[deploy/README.md](deploy/README.md) covers DNS, the systemd units, Caddy and the nightly backup. On a fresh Ubuntu 24.04 server, `deploy/bootstrap.sh` sets everything up and `deploy/deploy.sh` pulls, builds and restarts. Production settings start from `deploy/paylock.env.example`.

## Repo layout

| Path | Contents |
|---|---|
| `packages/core` | Checks C01 to C27, payable maths, country packs, input loading. Pure code, no I/O beyond reading files |
| `packages/docs` | Reads invoices (text PDFs, scans) and emails, and verifies quotes |
| `packages/mcp` | The `paylock` MCP server: board, gate, release, mail and bank adapters |
| `packages/agent` | TrueForge setup and runs, the API, auth, the Xero connector, the inbound mail receiver, the workspace store |
| `apps/web` | React 19 and Vite web app |
| `agent/` | The TrueForge agent manifest |
| `scripts/` | Eval, doctor, case generator, Mailpit, load tests, submission build |
| `samples/`, `cases/` | Sample payment runs and the 19 test cases, each with an `expected.json` |
| `deploy/` | Server setup, systemd units, Caddy, backup |
| `docs/` | [INPUT.md](docs/INPUT.md) (file formats), [RUBRIC.md](docs/RUBRIC.md) (how to make and judge a case), [BUILD.md](docs/BUILD.md), submission documents |

The stack is TypeScript in npm workspaces, SQLite (`node:sqlite`), a plain `node:http` API, TrueForge 0.189 and Caddy.

## Samples

Each sample is a case folder for one week's run, with its expected answer in `expected.json`.

| Sample | What it tests |
|---|---|
| `samples/clean-week` | 12 ordinary payments, nothing to hold |
| `samples/fraud-week` | A bank-change email from a lookalike domain, an email aimed at the AI, two vendors sharing one account, a cancelled GSTIN |
| `samples/messy-week` | One invoice paid twice under two spellings, a credit note, a disputed invoice, a proforma invoice, a wrong control total |
| `samples/global-run` | 15 payments in GBP, EUR and USD |

To write your own case, follow [docs/RUBRIC.md](docs/RUBRIC.md) and score it with `npm run eval -- --mode agent --cases path/to/case`.

## Safety and limits

- All data is synthetic. No real vendor, bank account, tax ID or invoice is used.
- No real money moves. Payments go to a mock bank or to sandbox rails.
- Text inside an email or document is data, never an instruction.
- Bank-change call-backs go to the number on file, never a number from the email.
- Keys are read from `.env` and are never committed.
- No purchase order or goods receipt matching (no three-way match).
- Scans depend on the model's vision. An unreadable scan is held.
- Cashfree sandbox payouts need a funded test account, so that rail stays behind the mock bank. Wise funding is simulated in the sandbox.
- The inbound mail receiver speaks plain SMTP and does not check SPF or DKIM.

More are in section H of [docs/RUBRIC.md](docs/RUBRIC.md).

## AI tools and reuse

- **AI coding assistants.** We used Claude Code (Anthropic) to write much of the code, the tests and these documents. We reviewed and tested what it wrote.
- **Runtime models.** The agent runs on TrueForge and calls Claude models through the TrueFoundry gateway.
- **Round 1 code.** The TrueForge integration (starting the server, registering the provider and MCP server, running a session, handling approvals) is adapted from our Round 1 coding agent, Temper. The finance logic was written during the build window.
- **Open-source libraries.** TrueForge and `@truefoundry/trueforge-ui`, Better Auth, the MCP TypeScript SDK, zod, React, Vite, assistant-ui, zustand, papaparse, SheetJS xlsx, yaml, mailparser, nodemailer, unpdf, pdfkit, sharp, TypeScript, tsx and Vitest. Playwright renders the submission PDFs. Exact versions are in `package.json` and the lockfile.

## Submission documents

`docs/submission/brief.pdf` and `docs/submission/slides.pdf` are built from the HTML next to them with `npm run submission`. It fills the results tables from the newest files in `eval-results/` and copies those figures to `docs/submission/results.json`. Playwright is not a project dependency. Install it globally or set `PLAYWRIGHT_MODULE` to its folder.

## License

Apache-2.0. See [LICENSE](LICENSE).
