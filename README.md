<p align="center">
  <img src="docs/img/press/banner.png" alt="Paylock. Every payment, reviewed. Nothing pays unsigned." width="100%">
</p>

<p align="center">
  Paylock checks every supplier payment before it leaves the bank, and nothing is paid until a named person signs.
</p>

<p align="center">
  <a href="https://github.com/0xteamCookie/paylock/actions/workflows/ci.yml"><img src="https://github.com/0xteamCookie/paylock/actions/workflows/ci.yml/badge.svg" alt="CI"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-Apache--2.0-blue.svg" alt="License: Apache-2.0"></a>
  <a href="https://paylock.ml.run"><img src="https://img.shields.io/badge/live-paylock.ml.run-1428b8.svg" alt="Live: paylock.ml.run"></a>
</p>

<p align="center">
  <a href="https://paylock.ml.run">Live app</a> ·
  <a href="docs/DEMO.md">Walkthrough</a> ·
  <a href="docs/submission/brief.pdf">Brief (PDF)</a> ·
  <a href="docs/submission/slides.pdf">Slides (PDF)</a>
</p>

## The problem

![Three ways the wrong payment gets out: a bank-change email, paying twice, and bank details that do not match](docs/img/press/problem.png)

Finance teams sign supplier batches on names and amounts. A changed bank account, a duplicate bill or an open credit note goes out with the rest.

## How it works

![From bill to bank in one run: bills in, code checks, agent investigates, a person signs, money moves, books update](docs/img/press/flow.png)

1. Bills come in from Xero and from a forwarded AP mailbox.
2. Code checks C01 to C27 mark every payment RELEASE, ADJUST or HOLD in seconds.
3. A TrueForge agent on Claude Haiku 5.5 reads the invoices and emails. It can add a hold, never remove one.
4. A signed-in person approves. Large totals need a second, different approver.
5. Payouts go out on sandbox rails (GBP on Wise, EUR on Airwallex, USD on Increase), and Xero is updated.

<table>
  <tr>
    <td width="41%"><img src="docs/img/press/screen-sign.png" alt="Sign-off dialog for one EUR 12,350 payment that needs two approvers, with the held rows and the hash listed"></td>
    <td width="59%"><img src="docs/img/press/screen-review.png" alt="A run from the Xero demo company waiting for approval: 4 release, 1 adjust, 4 hold"></td>
  </tr>
  <tr>
    <td>The sign-off lists exactly what is paid. This one needs two approvers.</td>
    <td>A Xero demo-company run: 9 bills, 4 release, 1 adjust, 4 hold.</td>
  </tr>
</table>

## What it guarantees

![The signature covers what you saw: bound by hash, two people for large totals, holds only go up, never pays on its own](docs/img/press/control.png)

- The approval is bound by hash to vendor, amount, masked account and total. Change a row and it is void.
- Totals above the limit need a second approver, signed in as a different person.
- The model can add holds. It can never remove one that code raised.
- Every quote the agent cites is checked against the source file.
- Text in an email or invoice is data, never an instruction.
- Bank-change call-backs go to the number on file, never one from the email.
- If the agent stalls, a watchdog finishes the run from the code checks after 6 minutes. It still waits for a person.
- No real money moves. Payments go to a mock bank or sandbox rails.

## Results

![Measured on synthetic test data: 0 of 81 risky payments released, 198 of 198 correct, about $0.03 and 45 seconds per run](docs/img/press/results.png)

All figures use synthetic test data. Saved in [docs/submission/results.json](docs/submission/results.json).

| Test | Result |
|---|---|
| Rules only, no model: 19 cases, 198 payments | 0 of 81 false releases, 178 of 198 fully correct |
| Live agent on Claude Haiku 5.5, same cases | 0 of 81 false releases, 198 of 198 correct, about $0.03 and 45 s per run |
| Hard suite on Haiku | 0 of 48 false releases |
| Fraud week, run 3 times | Identical decisions each time |
| `samples/global-run`, 15 rows in GBP, EUR and USD | 15 of 15 correct |
| API at 2,000 runs, 50,000 audit rows, 1,000 vendors | p95 at or below 1.9 ms |

Reproduce the first row with no model call and no keys: `npm run eval`.

## Architecture

![How Paylock is built: inputs, API, code checks, TrueForge session, approval gate, payout rails, books and records](docs/img/press/architecture.png)

### Built with

<p><sub>Connects to</sub><br>
<img src="docs/img/brands/xero.svg" height="20" alt="" align="absmiddle">&nbsp;Xero &nbsp;&nbsp; <img src="docs/img/brands/wise.svg" height="20" alt="" align="absmiddle">&nbsp;Wise &nbsp;&nbsp; <img src="docs/img/brands/airwallex.svg" height="14" alt="Airwallex" align="absmiddle"> &nbsp;&nbsp; <img src="docs/img/brands/increase.svg" height="20" alt="" align="absmiddle">&nbsp;Increase &nbsp;&nbsp; <img src="docs/img/brands/resend.svg" height="20" alt="" align="absmiddle">&nbsp;Resend
</p>
<p><sub>Agent runtime</sub><br>
<img src="docs/img/brands/trueforge.svg" height="20" alt="" align="absmiddle">&nbsp;TrueForge &nbsp;&nbsp; <img src="docs/img/brands/truefoundry.png" height="20" alt="" align="absmiddle">&nbsp;TrueFoundry &nbsp;&nbsp; <img src="docs/img/brands/claude.svg" height="20" alt="" align="absmiddle">&nbsp;Claude &nbsp;&nbsp; <img src="docs/img/brands/mcp.svg" height="20" alt="" align="absmiddle">&nbsp;MCP
</p>
<p><sub>Stack</sub><br>
<img src="docs/img/brands/nodejs.svg" height="20" alt="" align="absmiddle">&nbsp;Node.js &nbsp;&nbsp; <img src="docs/img/brands/typescript.svg" height="20" alt="" align="absmiddle">&nbsp;TypeScript &nbsp;&nbsp; <img src="docs/img/brands/react.svg" height="20" alt="" align="absmiddle">&nbsp;React &nbsp;&nbsp; <img src="docs/img/brands/vite.svg" height="20" alt="" align="absmiddle">&nbsp;Vite
</p>
<p><sub>Data, auth, server</sub><br>
<img src="docs/img/brands/sqlite.svg" height="20" alt="" align="absmiddle">&nbsp;SQLite &nbsp;&nbsp; <img src="docs/img/brands/better-auth.svg" height="20" alt="" align="absmiddle">&nbsp;Better&nbsp;Auth &nbsp;&nbsp; <img src="docs/img/brands/caddy.svg" height="20" alt="" align="absmiddle">&nbsp;Caddy
</p>

<sub>Marks belong to their owners and are shown only to name what Paylock works with. Sources: [docs/img/brands/SOURCES.md](docs/img/brands/SOURCES.md).</sub>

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
