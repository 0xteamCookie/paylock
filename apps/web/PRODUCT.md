# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users
- **Primary:** the accounts-payable clerk at an SMB or mid-market company in any country. Bills arrive from their accounting system (Xero first) and a forwarded AP mailbox; they need to know what is safe to pay before money moves.
- **Approver:** the finance controller or CFO who signs off the release. They read the reasons, check the evidence and approve or reject. Large totals need a second approver.

## Product Purpose
Paylock reviews a week's supplier payment run before money moves. For every payment it decides RELEASE, ADJUST (pay a corrected amount, e.g. after a credit note or withholding tax) or HOLD, with the reason and the source (file, page or row). Nothing is paid until a person approves. Success means no wrong payment leaves the company, without the clerk checking every row by hand.

## Positioning
- **Code decides the numbers; the AI only reads and investigates.** Money, tax, duplicate and bank checks are deterministic code (checks C01–C27), with country packs on top (the India pack ships first: TDS, GST, IFSC, MSME, 15CA/CB).
- **The model can add holds but never remove them,** and a hold from the model alone needs a code signal.
- **Every decision cites its source,** and quotes from emails and invoices are verified against the file.
- **The approval card is bound by hash to the decisions,** showing vendor names, amounts, masked accounts and the total.
- **It runs as an agent on TrueForge.** The live session, its tool calls and the approval step are part of the product, not hidden.

## Operating Context
- The input is the workspace's open bills, synced from Xero, plus supplier emails and invoices forwarded to the AP mailbox. A folder upload is the fallback.
- The output is a decision board, payouts on the bank rails for approved payments only, payments and hold notes written back to Xero, supplier query emails, notifications (email and in-app) and an audit trail.
- Signed-in workspace with roles (owner, approver, clerk); dual approval needs a second approver. Hosted at paylock.ml.run.
- The engine:
  - the TrueForge agent `paylock-agent`;
  - the `paylock` MCP server (18 tools);
  - the agent API;
  - payout rails by currency, all sandbox: Wise (GBP), Airwallex (EUR, also GBP/USD), Increase (USD ACH/wire).
- **Evaluation context:** a live demo to finale judges, likely TrueFoundry's founders and finance-agent builders. Judges see the TrueForge session and at least one approval live.

## Capabilities and Constraints
- **Decisions:** RELEASE / ADJUST / HOLD, each with a primary reason code, the other reasons, the payable amount and sources.
- **Run flow:**
  - load the case;
  - provisional code-only board within seconds;
  - the agent investigates (subagents per suspicious vendor);
  - final decisions;
  - approval cards (release, supplier query, bank change);
  - payouts;
  - outbox.
- **Watchdog:** finalises from code after 6 minutes. It never releases anything.
- **Model** is chosen per run (default Claude Haiku 5.5; about 31 gateway models). Cost and tokens are reported per run.
- **No real money:** bank sandboxes only. Synthetic or public data only.
- **Must stay visible:** the TrueForge session (turns, tool calls) and TrueForge tool approval.

## Brand Commitments
- Name: **Paylock**. There is no existing logo, palette or typeface; the identity is open.
- Must be original. Do not borrow Adopt.AI's or TrueFoundry's brand.
- Voice: plain, exact, calm. Short sentences. No hype words, no emoji.

## Evidence on Hand
Measured on synthetic test data only. Every claim must be labelled as such:
- Live agent, Haiku, 19 test cases and 198 payments: 198/198 correct, 0/81 false releases, about $0.03 per case, about 45 s.
- Rules only (no model): 0/81 false releases.
- Samples: 35/35.
- fraud-week repeated 3 times: identical decisions.
- Sources: `docs/submission/results.json`, `eval-results/`.

**Absent, do not fabricate:** customers, logos, testimonials, compliance certifications (SOC 2, RBI), real customer deployments or money saved in the real world.

## Product Principles
1. Nothing pays without a named person's sign-off.
2. Every figure shows where it came from.
3. When unsure, hold and say why. Never guess.
4. Code does the maths; the AI does the reading.
5. Show the work: the agent's session, its cost and its audit trail are part of the product.
