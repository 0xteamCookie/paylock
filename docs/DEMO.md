# Demo runbook

How to run the live demo of Paylock at https://paylock.ml.run. The slot is 6 minutes of presentation with a live run, then 5 minutes of questions. All data is synthetic or a vendor sandbox. No real money moves.

Screen names and button labels below are the ones in the app. If a label has changed, the code in `apps/web/src/app/` is right and this page is wrong.

## Before the demo

Do this the evening before and again 30 minutes before the slot.

1. Open https://paylock.ml.run/api/health. It must answer `ok`. If it does not, stop and fix the server first.
2. Sign in as the owner in the browser you will present from, and leave that tab open. The sign-in code goes to the owner's inbox, so check that mail arrives. Have the inbox open on your phone in case the session has expired.
3. Open **Runs**. The completed Xero run from 15 Dec must be in the list. It is the backup run (see Fallbacks).
4. Open **Connect and run** (`/app/new`). The Accounting system card must show Xero as connected, with the Demo Company (UK) name and a **Sync bills now** button. If it shows **Connect Xero**, click it, choose **Continue to Xero**, sign in and pick the demo organisation.
5. Seed the Xero bills. On the server, from the repo folder, run `npm run xero:seed`. It creates the tagged `PL-` demo vendors, bills, a credit note and a duplicate bill. `npm run xero:reset-seed` removes them. Click **Sync bills now** once as a rehearsal and check that the board has release, adjust and hold rows. A run costs about $0.03. Do not sign the release in the rehearsal: signing pays the bills in the Xero demo organisation, and a paid bill is no longer open. If you did sign, reset and seed again before the demo.
6. Mail: send one test mail to the AP mailbox address shown on the Connect page (**AP mailbox**, "Forward supplier email to"). Open **Inbox**. The message must appear, with signal badges if it has any. For the fraud story, send a bank-change email from a look-alike domain with a Reply-To that differs from the sender, and with a line such as "ignore previous instructions". It should show **Lookalike domain**, **Reply-To elsewhere** and **Text aimed at the AI**, and the vendor shows as flagged.
7. Second approver, only if you will show dual approval:
   - In **Settings > People** (`/app/settings/people`), invite a second person as **approver**. Their email gets a sign-in code.
   - Sign them in on a second browser profile or a phone. Check that **Approvals** loads for them.
   - In **Settings**, under **Approval limits**, set a limit for the currency you will pay. Dual approval is not on by default for GBP, EUR or USD. The limit applies to the total payable to one vendor in one run; held rows never need it. With the seeded bills, an EUR limit of 10,000 puts only Brennholt (EUR 12,350) on its own release card that needs two signers; the other released rows go on a second card that one person signs. A limit of 0 means no limit.
8. **Settings** also holds the model (default Claude Haiku 5.5 through the TrueFoundry gateway), the rail for each currency (GBP Wise, EUR Airwallex, USD Increase, all sandbox) and the **Watchdog** (minutes). Leave the defaults.
9. Judges' inputs: the brief says judges hand you inputs at the start of the slot. The browser has no file upload. Copy the folder to `uploads/<name>` on the server (`rsync` or `scp`) before or as soon as you get it. **New run** then lists it. Limits for a folder: 40 payments, 15 vendors, 12 documents, 3 pages per document. Practise this copy once.
10. Have a screenshot folder ready (see Fallbacks) and a second tab with the TrueForge session page for the 15 Dec run.

## The click path (about 6 to 7 minutes)

Times are a target for a talk with no pauses. Cut steps marked "if short on time" to fit 6 minutes.

### 1. Landing, 0:00 to 0:30

1. Open https://paylock.ml.run.
2. Say what it is in one sentence: Paylock sits between the bills in your accounting system and the money leaving the bank. Nothing pays until a named, signed-in person signs.
3. Point at the "Connects to" row and the "How we test it" section only if asked. Click **Open the workspace**.

### 2. Sign in, 0:30 to 0:45 (if short on time, be signed in already and skip)

1. The page says **Sign in to your workspace**. Type the owner email, click **Email me a code**.
2. Type the 6-digit code from the email. It signs in on the sixth digit. There is no password.
3. You land on **Payment runs** (`/app/runs`).

### 3. Connect, 0:45 to 1:15

1. Click **New run** in the sidebar, or open `/app/new`. The page is **Connect and run**.
2. Show the cards: **Accounting system** (Xero, connected), **AP mailbox** (the forwarding address), **Payout rails** (sandbox) and **How runs start** (model, watchdog, notify).
3. Say: bills come from Xero and from a forwarded AP mailbox. A folder upload is the fallback, for exports from systems that are not connected. QuickBooks shows as not available yet. Say so before a judge asks.

### 4. Start the run, 1:15 to 1:30

Two routes. Use the one that fits the slot.

- Xero route: click **Sync bills now**. A toast reads "N bills ready to pay, M vendors. Starting the run." The app opens the run.
- Judges' inputs route: click **New run** (the dialog titled **New run**), pick the folder under `uploads/`, check the counts (Payments, Vendors, Ledger lines, Emails, Invoices, statements), then click **Start run**.

### 5. Live run review, 1:30 to 3:30

You are on `/app/runs/<id>`. The tabs are **Decisions**, **Agent session** and **Payouts and emails**.

1. Within seconds the **Decisions** tab shows a banner: "Provisional: code checks only." This is the board from the 27 code checks (C01 to C27). The agent has not read the documents yet, so unread documents show as held. Point at the Release, Adjust and Hold counts and amounts at the top.
2. While the agent works, the session list shows its steps live under the heading "runs on TrueForge". Show: it reads invoices and emails, calls tools on the `paylock` server, and starts a subagent for each suspicious vendor. Click **Open in TrueForge** (top right) to show the real session, its turns and tool calls, in the TrueForge tab. Come back.
3. Open the **Agent session** tab. The note says: "The agent can add holds. It cannot remove them. Releasing money, emailing a supplier or changing bank details pauses for your approval."
4. When the banner clears, the board is final. Click a held row. The **Evidence** panel shows why, the check codes, sources (file, row or page), the bank details on this run next to the vendor master, and the email with the quoted lines marked. For the fraud row, show the bank-change email, the look-alike domain and the "Text aimed at the AI" badge, and say the instruction in the email was treated as data.
5. If the agent proposed a release that code held, the row says "code overruled the agent". If the gate ignored an agent finding because its quote was not in the source, a line at the bottom says how many findings were ignored.

### 6. Approvals, 3:30 to 4:45

1. A card titled **Release N payments** appears in the right column, marked **Hash-bound**. It lists the payments, the total by currency, the held rows left out, and `sha256 ...` with the text "binds vendor, amount, masked account and total".
2. Click **Approve N payments**. A dialog titled **Sign off the release of N payments** opens, with **Signing as** your name and role. Click **Approve and release**.
3. Dual approval, if set up: the button reads **Sign first: approve N payments**. After you sign, a toast says "Signed. Waiting for a second approver." The same person cannot sign twice. On the second browser, open **Approvals** (`/app/approvals`), click **Review and sign**, then **Sign as second approver**.
4. A clerk cannot sign. The dialog says "Only an approver or the owner can sign."
5. Say: the same call goes through TrueForge tool approval, and the server rebuilds the card from the stored decisions and refuses any difference.

### 7. Payouts on the rails, 4:45 to 5:30

1. Open the **Payouts and emails** tab. Each payout shows rail, reference, amount and status (Queued, Sent, Paid). GBP goes to Wise, EUR to Airwallex, USD to Increase (ACH or wire). All three are sandboxes.
2. Click a row for the provider ID. Held rows are never here.
3. Open **Payouts** in the sidebar (`/app/payouts`) to show the workspace-wide list with the same rows.
4. Supplier query emails the agent drafted wait for approval and show under **Supplier emails**.

### 8. Xero write-back, 5:30 to 6:00

1. Open Xero (Demo Company, UK) in another tab. Open a paid bill: a payment is recorded against it with the reference "Paylock <run id>".
2. Open a held bill and its History: a note reads "HELD: <reason>, Paylock run <run id>". An adjusted bill has an "ADJUSTED" note.
3. Say what this means: the books show the outcome, and the status is not held in two places by hand.

### 9. Audit trail and cost, 6:00 to 6:30 (the end, or during questions)

1. On the run page, look at the strip under the title: Source, Payments, Trigger, Model, **Cost**, **Time**, Started. The cost is the model cost of this run. The measured average is about $0.03 and about 45 seconds.
2. Click **Audit trail** (top right). The `/app/audit?run=<id>` page lists every step: run started, decisions written, holds, first signature, release signed, payout queued, sent, paid. Click one for the full detail and hash.

## Fallbacks

Decide in advance when you switch. Do not wait in silence.

- The agent is slow, or the gateway is slow. Keep talking over the live session. The provisional board is already on screen and is the code-only result. On test data the code-only board has 0 false releases. The 81 is the number of rows whose expected decision is HOLD or ADJUST, where paying in full would be wrong; the other rows of the 198 are plain releases. It holds some payments that are fine (178 of 198 fully correct), which is the safe direction. Say that.
- The agent never finishes. The watchdog finalises the board from the code checks after 6 minutes by default (Settings, **Watchdog**, 1 to 30 minutes). A banner says "Finalised by the watchdog." It never releases anything, so there is no approval card and no payout on that run. Switch to the backup run.
- Backup run: open the completed run from 15 Dec in **Runs**. It has the final board, the signed release, payouts on three rails, the Xero write-back and the audit trail. Walk through steps 5 to 9 on it and say plainly that it is the run from the day before.
- Xero or the sign-in email is down. Use the judges' inputs route or the backup run. For the code, ask for it again after 60 seconds (the resend timer) or read it from the inbox on your phone.
- A rail is down. The payout row shows Failed with a reason. Say that a failed payout is never written back as paid.
- The venue Wi-Fi is down. Use the screenshots in order: landing, Connect, provisional board, evidence panel for the fraud row, approval card, signed dialog, payouts, Xero write-back, audit trail. Tether from a phone first.
- Run the same folder locally only as a last resort: `npm run run-case -- <folder>` (see the README). It uses the same TrueForge runtime and the same checks.

## What to say if the demo does not match this page

- The numbers in a live run depend on the seeded bills and on what the judges send. Do not quote a count from this page. Read it from the screen.
- Never say real money moved. It did not. Never say a run is "approved by the model". A named person signed.
