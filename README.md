<p align="center">
  <img src="docs/img/press/banner.png" alt="Paylock. Every payment, reviewed. Nothing pays unsigned." width="100%">
</p>

# Paylock

[![CI](https://github.com/0xteamCookie/paylock/actions/workflows/ci.yml/badge.svg)](https://github.com/0xteamCookie/paylock/actions/workflows/ci.yml)
[![License: Apache-2.0](https://img.shields.io/badge/license-Apache--2.0-blue.svg)](LICENSE)

Paylock checks every supplier payment before it leaves the bank. Each payment gets RELEASE, ADJUST or HOLD with the reason and its source, and nothing is paid until a named person signs. It runs as an agent on TrueForge.

**Live:** [paylock.ml.run](https://paylock.ml.run) · **Walkthrough:** [docs/DEMO.md](docs/DEMO.md) · **Brief:** [PDF](docs/submission/brief.pdf) · **Slides:** [PDF](docs/submission/slides.pdf)

## How it works

1. Bills arrive from Xero and from a forwarded AP mailbox.
2. Code checks (C01 to C27) decide amounts, tax, duplicates and bank matches in seconds. No model is involved.
3. A TrueForge agent on Claude Haiku 5.5 reads the invoices and emails. It can add a hold but never remove one.
4. A signed-in person approves. The approval is bound by hash to the exact rows, and large payments need a second approver.
5. Payouts go out on sandbox rails (GBP on Wise, EUR on Airwallex, USD on Increase), and the result is written back to Xero.

<p align="center">
  <img src="docs/img/press/screen-review.png" alt="A run from the Xero demo company waiting for approval: 4 release, 1 adjust, 4 hold" width="90%">
</p>

## Safeguards

- The model can add holds. It cannot remove a hold that code raised or change an amount.
- Every quote the agent cites is checked against the source file. Email text is treated as data, not instructions.
- Bank-change call-backs use the number already on file, never one from the email.
- If the agent stalls, a watchdog finishes the run from the code checks after 6 minutes. It still waits for a person.
- Payouts use sandbox rails only. No real money moves.

## Results

Synthetic test data: 19 cases, 198 payments. "81" is the rows where paying in full would be wrong. Totals are in [docs/submission/results.json](docs/submission/results.json).

| Run | False releases | Correct | Cost and time per run |
|---|---|---|---|
| Rules only, no model | 0 of 81 | 178 of 198 | $0, under 1 s |
| Live agent, Claude Haiku 5.5 | 0 of 81 | 198 of 198 | about $0.03, 45 s |

Also: 0 of 48 false releases on the hard suite, identical decisions over 3 repeat runs, 15 of 15 on the GBP/EUR/USD sample, and API p95 at or below 1.9 ms with 2,000 runs. Reproduce the rules-only row with `npm run eval` (no keys needed).

## Quickstart

Needs Node 22.14 or newer. No keys.

```bash
git clone https://github.com/0xteamCookie/paylock.git
cd paylock
npm ci
cp .env.example .env
npm run typecheck
npm test
npm run eval             # rules only, 19 cases, under a second
```

<details>
<summary>Run the full app and the agent</summary>

You need git, Docker (for supplier mail) and a TrueFoundry gateway key.

```bash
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

Sign-in sends an email code. Without `RESEND_API_KEY`, read it in Mailpit at http://127.0.0.1:8025. The first person to sign in becomes the owner.

Every rail defaults to the mock bank. To try the sandbox rails, set `PAYLOCK_BANK_GBP`, `PAYLOCK_BANK_EUR`, `PAYLOCK_BANK_USD` and their keys. To connect Xero, set the `XERO_*` values. `.env.example` lists them all.

Run one case without the web app:

```bash
npm run run-case -- samples/fraud-week
```

`npm run eval -- --mode agent` runs the live agent and costs money. Add `--dry-run` to see the estimate first. More in [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md). Server setup is in [deploy/README.md](deploy/README.md).

</details>

## Architecture

<p align="center">
  <img src="docs/img/press/architecture.png" alt="How Paylock is built: inputs, API, code checks, TrueForge session, approval gate, payout rails, books and records" width="100%">
</p>

Built with TrueForge, the TrueFoundry gateway and Claude Haiku 5.5, the Model Context Protocol, Node.js, TypeScript, React, Vite, SQLite, Better Auth and Caddy. It connects to Xero, Wise, Airwallex, Increase and Resend.

## Repo layout

| Path | Contents |
|---|---|
| `packages/core` | Checks C01 to C27, payable maths, country packs |
| `packages/docs` | Invoice and email reading, quote checks |
| `packages/mcp` | The `paylock` MCP server: board, gate, release, mail, bank adapters |
| `packages/agent` | TrueForge runs, API, auth, Xero, inbound mail |
| `apps/web` | React 19 and Vite web app |
| `cases/`, `samples/` | 19 test cases and sample runs, each with `expected.json` |

## Documents

- [docs/DEMO.md](docs/DEMO.md): walkthrough of the live app
- [docs/INPUT.md](docs/INPUT.md): input file formats
- [docs/RUBRIC.md](docs/RUBRIC.md): how to write and judge a case, and known limits
- [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md): how this was built
- [Brief](docs/submission/brief.pdf) and [slides](docs/submission/slides.pdf)
- [CONTRIBUTING.md](CONTRIBUTING.md), [SECURITY.md](SECURITY.md)

## AI tools and reuse

- AI coding assistant: Claude Code (Anthropic) wrote much of the code, tests and these documents. We reviewed and tested it.
- Runtime: the agent runs on TrueForge and calls Claude models through the TrueFoundry gateway.
- Round 1: the TrueForge integration is adapted from our Round 1 coding agent, Temper. The finance logic is new.
- Open-source libraries are listed in `package.json` and the lockfile.

## License

Apache-2.0. See [LICENSE](LICENSE).
