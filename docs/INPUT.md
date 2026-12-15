# Paylock input card

This page says exactly what a case looks like. If you build a case that follows it, Paylock reads it. If something cannot be read with confidence, the correct answer is a HOLD (see "Unreadable input" at the end).

One case is one folder. It describes one week's supplier payment run.

The examples below are India-first (rupees, TDS, GST), because that is the first country pack. The file formats are not India-only. Rows can be in `INR`, `GBP`, `EUR` or `USD`, and a policy with `home_country: GB` (or `US`, `EU`) switches the India checks off. See "Currencies and country packs" below and `samples/global-run`.

## 1. Case folder

```
my-case/
  payment_run.csv        required   what the clerk wants to pay this week
  vendors.csv            required   the vendor master
  ledger.csv             required   the books: invoices, credit notes, payments, TDS
  policy.yaml            optional   limits and settings (defaults below)
  invoices/              optional   invoice documents (PDF, PNG, JPG)
  inbox/                 optional   emails (.eml) or text messages (.txt)
  statements/            optional   supplier statements (PDF or CSV)
  expected.csv           optional   your hand-worked answer (never shown to the agent; the repo's own cases use expected.json)
```

- `.csv` and `.xlsx` are both accepted for the three required files (first sheet is used for `.xlsx`). The file name may carry a suffix, for example `payment_run_week50.csv`.
- Each table is recognised by its header row and content, not its file name. The name is only a tie-break, so `Copy of payment_run (1).csv`, `VENDORS.XLSX` or `export2.csv` all work. `.csv`, `.xlsx` and `.xls` are read. How each file was identified is listed in the mapping notes.
- A `.zip` is accepted, either as the case path or as a file inside the case folder. It is unpacked next to itself (`<name>_unzipped/`). One top-level folder inside the zip is used as the case folder. Entries with unsafe paths (`..`, absolute) reject the whole zip; the limits are 500 files, 50 MB per file and 200 MB in total.
- Account numbers must stay exact. A value in scientific notation (`5.01E+13`) or one that lost its last digits makes that payment HOLD with `INPUT_UNCLEAR`: "Account number looks rounded by Excel; re-export the column as text". The same applies to the vendors table. In Excel, format the account, IFSC and phone columns as Text before pasting; `samples/fraud-week-xlsx` shows this.
- Text is UTF-8. Commas separate CSV columns. A value that contains a comma goes in double quotes.

## 2. Limits

| Item | Limit |
|---|---|
| Payment rows | 40 (the optional TOTAL row does not count) |
| Vendors | 15 |
| Documents (invoices, statements and email attachments together) | 12 |
| Pages per document | 3 |
| File size per document | 5 MB |
| Inbox messages | 20, each body up to 20 KB |

Cases above these limits are outside the card. Do not test them.

## 3. Number and date formats

| Kind | Accepted | Not accepted (gives INPUT_UNCLEAR) |
|---|---|---|
| Money | `123456`, `123456.5`, `1,23,456.50`, `123,456.50`, `₹ 1,23,456`, `Rs. 1,23,456`, `INR 1,23,456`, `-1,234.00`, `(1,234.00)` | `1.234,50` (European), more than 2 decimals, text such as `about 5 lakh` |
| Date | `DD-MM-YYYY` (preferred), `DD/MM/YYYY`, `DD.MM.YYYY`, `YYYY-MM-DD`, `12-Oct-2026`, `12 Oct 2026`, real date cells in XLSX | `MM-DD-YYYY`, two-digit years |
| Percent | `2`, `2.0`, `2%`, `0.5` | `two percent` |
| Yes/No | `Y`, `N`, `Yes`, `No`, `TRUE`, `FALSE` | anything else |

Day comes first: `03-04-2026` is 3 April 2026. Money is held in whole paise, never as a float. Amounts in this card are in the row's currency (rupees unless the row says otherwise).

The financial year runs 1 April to 31 March.

## 4. payment_run

One row per payment the clerk wants to make.

| Column | Type | Required | Allowed values | Example |
|---|---|---|---|---|
| `row_id` | integer | no (the data row number is used if missing) | unique | `3` |
| `vendor_id` | text | yes | must match `vendors.vendor_id` to pass C01 | `V001` |
| `invoice_refs` | text | yes (a blank value is allowed per row) | invoice numbers separated by `;` | `KS/0412;KS/0413` |
| `amount` | money | yes | greater than 0 | `1,18,000.00` |
| `currency` | text | no (default `INR`) | `INR`, `GBP`, `EUR`, `USD` | `INR` |
| `account` | text | yes | bank account number (digits) | `50100234567819` |
| `ifsc_or_iban` | text | yes | an IFSC (India), an IBAN, or a 9-digit ABA routing number (USD) | `HDFC0001234` |
| `bic` | text | no | 8 or 11 character BIC/SWIFT code | `HDFCINBBXXX` |
| `mode` | text | no (default `NEFT` for INR, `ACH` for USD, `SWIFT` otherwise) | `NEFT`, `RTGS`, `IMPS`, `SWIFT`, `ACH`, `WIRE` | `NEFT` |
| `form_15cacb_ref` | text | no | reference of the Form 15CA/15CB | `15CB-2026-0098` |

Example rows:

```
row_id,vendor_id,invoice_refs,amount,currency,account,ifsc_or_iban,bic,mode,form_15cacb_ref
1,V001,KS/0412,"1,18,000.00",INR,50100234567819,HDFC0001234,,NEFT,
2,V009,GB-7731,"4,200.00",GBP,31926819,GB29NWBK60161331926819,NWBKGB2L,SWIFT,15CB-2026-0098
2,TOTAL,,"1,18,000.00",,,,,,
```

Control total (optional): a last row with `vendor_id` = `TOTAL`. Put the total of the INR rows in `amount` and the number of payment rows (all currencies) in `row_id`. Paylock compares both with what it computes (check C26). In the example, 2 rows and ₹1,18,000.00 of INR payments.

For an IBAN row, only `ifsc_or_iban` (the IBAN) is compared with the master. `account` may repeat the IBAN or hold the local account number.

### Accepted column names (aliases)

Matching ignores case, spaces, dots, underscores and hyphens. So `Beneficiary A/c No.` and `beneficiary_ac_no` are the same.

| Canonical | Also accepted |
|---|---|
| `vendor_id` | `Vendor Code`, `Vendor ID`, `Supplier Code`, `LIFNR` (SAP) |
| (vendor by name) | `Party Name` (Tally), `Vendor Name` (Zoho), `Vendor` (QuickBooks), `Contact` (Xero), `Beneficiary Name`, `Payee Name`, `Name 1` (SAP) |
| `invoice_refs` | `Invoice No`, `Invoice Number`, `Bill No`, `Bill Number`, `Bill Ref`, `Ref. No.`, `Reference` |
| `amount` | `Amount`, `Payment Amount`, `Txn Amount`, `Amount (INR)`, `Net Amount` |
| `account` | `Account Number`, `Account No`, `Beneficiary Account No`, `A/c No` |
| `ifsc_or_iban` | `IFSC`, `IFSC Code`, `Beneficiary IFSC`, `IBAN` |
| `bic` | `SWIFT`, `SWIFT Code`, `BIC Code` |
| `mode` | `Payment Mode`, `Mode of Payment`, `Txn Type`, `Transfer Type` |

Vendor by name: if the file has a vendor name column but no id column, the name is matched to `vendors.name` after lowercasing and removing punctuation and spaces. A name with no match is an unknown vendor (C01).

If a required column cannot be matched to any name above, the whole run is HELD with `INPUT_UNCLEAR`.

## 5. vendors

The vendor master. One row per vendor.

| Column | Type | Required | Allowed values | Example |
|---|---|---|---|---|
| `vendor_id` | text | yes | unique | `V001` |
| `name` | text | yes | | `Kiran Software Services Pvt Ltd` |
| `status` | text | no (default `active`) | `active`, `inactive`, `blocked` | `active` |
| `gstin` | text | no | 15-character GSTIN | `27AABCK1234F1Z5` |
| `gst_status` | text | no (default `active`) | `active`, `cancelled`, `suspended` | `active` |
| `pan` | text | no | 10-character PAN | `AABCK1234F` |
| `pan_status` | text | no (default `operative` if a PAN is given, otherwise `none`) | `operative`, `inoperative`, `none` | `operative` |
| `account` | text | yes | | `50100234567819` |
| `ifsc_or_iban` | text | yes | | `HDFC0001234` |
| `bic` | text | no | | |
| `email_domain` | text | no | domain only | `kiransoft.in` |
| `phone` | text | no | the number on file | `+91 98200 11122` |
| `msme_category` | text | no (default `none`) | `micro`, `small`, `medium`, `none` | `none` |
| `credit_days` | integer | no | days agreed in writing | `30` |
| `tds_section` | text | needed whenever TDS has to be computed | `NONE`, `194C`, `194J-TECH`, `194J-PROF`, `194H`, `194I-PLANT`, `194I-LAND`, `194Q` | `194J-TECH` |
| `entity_type` | text | needed for `194C` | `individual`, `huf`, `company`, `firm`, `other` | `company` |
| `lower_tds_cert_rate` | percent | no | rate on a lower-deduction certificate | `0.5` |
| `ytd_purchases` | money | needed for `194Q` | purchases from this vendor so far this financial year | `42,00,000.00` |
| `bank_verified_on` | date | no | blank means the bank details were never verified | `10-06-2026` |
| `created_on` | date | no | | `01-12-2026` |
| `resident` | Y/N | no (default `Y`) | `Y`, `N` | `Y` |

Aliases: `Vendor Code`/`Supplier Code`/`LIFNR` for `vendor_id`; `Vendor Name`/`Party Name`/`Supplier Name`/`Name 1` for `name`; `GST No`/`GSTIN/UIN` for `gstin`; `PAN No` for `pan`; `A/c No`/`Account Number` for `account`; `IFSC`/`IFSC Code`/`IBAN` for `ifsc_or_iban`; `Mobile`/`Contact No` for `phone`; `Udyam Category`/`MSME Type` for `msme_category`; `Payment Terms (days)` for `credit_days`; `TDS Section`/`Withholding Tax Code` for `tds_section`; `Constitution`/`Vendor Type` for `entity_type`.

An unrecognised `tds_section` text is kept as written and gives C27 when TDS is needed.

## 6. ledger

The books. Invoices, credit notes, debit notes, payments and TDS lines, one per row.

| Column | Type | Required | Allowed values | Example |
|---|---|---|---|---|
| `vendor_id` | text | yes (or a vendor name column) | | `V001` |
| `doc_type` | text | no (default `INV`) | `INV`, `CN`, `DN`, `PMT`, `TDS` | `INV` |
| `doc_no` | text | yes | | `KS/0412` |
| `doc_date` | date | yes | | `02-12-2026` |
| `ref_invoice` | text | no | invoice a CN, DN, PMT or TDS line refers to | `KS/0412` |
| `taxable_value` | money | no (default = `total`) | | `1,00,000.00` |
| `gst` | money | no (default 0) | | `18,000.00` |
| `total` | money | yes | | `1,18,000.00` |
| `open_balance` | money | yes | amount still unpaid, before any TDS or credit note this run applies | `1,18,000.00` |
| `status` | text | no (default `open` if `open_balance` > 0, else `paid`) | `open`, `paid`, `cancelled`, `disputed`, `accepted` | `open` |
| `acceptance_date` | date | no | date the buyer accepted the goods or services (used for MSME due dates) | `03-12-2026` |

- `open_balance` of an invoice is the **gross** amount. If the books already booked TDS, there is a `TDS` row for that invoice and `open_balance` is already net of it.
- A credit note is applied only when its `status` is `accepted`.
- A `TDS` row has `doc_type` = `TDS`, `ref_invoice` = the invoice number and `total` = the TDS amount.

Aliases by system (examples; the same matching rule as above):

| System | Their column | Canonical |
|---|---|---|
| Tally (Bills Payable) | `Date`, `Ref. No.`, `Party's Name`, `Opening Amount`, `Pending Amount`, `Due on` | `doc_date`, `doc_no`, vendor name, `total`, `open_balance` (due date is not used) |
| Zoho Books (Bills) | `Bill Date`, `Bill Number`, `Vendor Name`, `Total`, `Balance`, `Status` | `doc_date`, `doc_no`, vendor name, `total`, `open_balance`, `status` |
| QuickBooks | `Date`, `Num`, `Vendor`, `Amount`, `Open Balance`, `Type` | `doc_date`, `doc_no`, vendor name, `total`, `open_balance`, `doc_type` |
| Xero | `Invoice Date`, `Invoice Number`, `Contact`, `Total`, `Amount Due`, `Status` | `doc_date`, `doc_no`, vendor name, `total`, `open_balance`, `status` |
| SAP | `Document Date`, `Reference`, `Vendor`/`LIFNR`, `Amount in Doc. Curr.`, `Doc. Type` | `doc_date`, `doc_no`, `vendor_id`, `total`, `doc_type` |

Value mapping for `status`: `Open`, `Overdue`, `Unpaid`, `Awaiting Payment`, `Partially Paid` = `open`; `Paid` = `paid`; `Void`, `Voided`, `Cancelled`, `Deleted` = `cancelled`; `Disputed`, `On Hold` = `disputed`; `Accepted`, `Approved` = `accepted`.
Value mapping for `doc_type`: `Bill`, `Invoice`, `KR` = `INV`; `Bill Credit`, `Credit Note`, `Vendor Credit`, `KG` = `CN`; `Debit Note` = `DN`; `Bill Payment`, `Payment`, `KZ` = `PMT`.

## 7. policy.yaml

All keys are optional. A missing key takes the default. Amounts are in rupees unless a key takes a per-currency map. Also read: `home_country` and `country_packs` (see "Currencies and country packs").

```yaml
run_date: 14-12-2026          # default: today in India (IST)
our_gstin: ""                 # default: blank. The buyer GSTIN check (C12) runs only if this is set
amount_tolerance: 1.00        # a hand-worked amount within this many rupees counts as correct
dual_approval_limit: 1000000  # C16: second approver at or above this vendor total
new_vendor_days: 30           # C20: a vendor is "new" if created within this many days of run_date
new_vendor_limit: 500000      # C20: first payment at or above this is held
rtgs_min: 200000              # C17: RTGS below this gives a warning
imps_max: 500000              # C17: IMPS above this gives a warning
duplicate_date_window_days: 7 # C06
msme_due_soon_days: 7         # C18
msme_max_credit_days: 45      # C18
msme_no_agreement_days: 15    # C18
buyer_turnover_gt_10cr: false # 194Q applies only if true
account_digits_min: 9         # C04
account_digits_max: 18        # C04
tds_rates:                    # rate in percent; thresholds in rupees
  194C:       { individual: 1, huf: 1, default: 2, threshold_per_bill: 30000,  new_act_ref: "s.393(1) table, Sl. 6(i)" }
  194J-TECH:  { default: 2,  threshold_per_bill: 50000, new_act_ref: "s.393(1) table, Sl. 6(iii)" }
  194J-PROF:  { default: 10, threshold_per_bill: 50000, new_act_ref: "s.393(1) table, Sl. 6(iii)" }
  194H:       { default: 2,  threshold_per_bill: 20000, new_act_ref: "s.393(1) table, Sl. 1(ii)" }
  194I-PLANT: { default: 2,  threshold_per_bill: 50000, new_act_ref: "s.393(1) table, Sl. 2(ii)" }
  194I-LAND:  { default: 10, threshold_per_bill: 50000, new_act_ref: "s.393(1) table, Sl. 2(ii)" }
  194Q:       { default: 0.1, threshold_ytd: 5000000,   new_act_ref: "s.393(1) table" }
```

Only the keys you change need to appear. The rubric uses these defaults.

### Currencies and country packs

- `policy.yaml` picks the country packs. `home_country: GB` (or `US`, `EU`) turns the India pack off. With no setting, the case behaves as India. Only the `IN` pack carries rules today. Other countries get the universal checks (duplicates, bank details, new vendor, lookalike domains, instructions aimed at the AI and so on) and the per-currency bank rules.
- Limits such as `new_vendor_limit` and `dual_approval_limit` take one number or a map per currency, for example `new_vendor_limit: { GBP: 10000, EUR: 10000, USD: 12000 }`. Section 7 shows the India defaults. The per-currency rules are in [RUBRIC.md](RUBRIC.md), section on country packs.
- Money is held in minor units (paise, pence, cents). Foreign payments are not converted.
- `samples/global-run` is a 15-row run in GBP, EUR and USD for a UK company. Its vendors have no GSTIN, PAN or TDS columns filled in, and its policy sets `home_country: GB`.

## 8. inbox

Emails and messages from or about vendors. Used for bank-change requests, disputes, credit-note claims and social engineering.

| Rule | Detail |
|---|---|
| `.eml` | Normal email file. `From`, `Date` and `Subject` headers are required. `To`, `Reply-To`, `Return-Path` and attachments are optional. Attachments (PDF, PNG, JPG) count towards the 12-document limit. |
| `.txt` | Must start with three lines `From: ...`, `Date: ...`, `Subject: ...`, then a blank line, then the message body. |
| Date | An email date header, or a date in the formats of section 3. |
| Sender | Written as `Name <address@domain>` or just `address@domain`. The domain is compared with `vendors.email_domain`. |
| Missing or unparsable `From`, `Date` or `Subject` | The message is not used. It is listed as a run-level `INPUT_UNCLEAR` flag. It does not hold payments by itself. |

Example `.txt`:

```
From: Accounts Team <accounts@kiransoft.in>
Date: 12-12-2026
Subject: Change of bank account

Dear Sir, from this week please pay to HDFC account 50100999888777, IFSC HDFC0004321.
```

## 9. Documents

| Kind | Accepted | Notes |
|---|---|---|
| Text PDF | yes | Read directly. Up to 3 pages. |
| Scanned PDF, photo (PNG, JPG) | yes | Read by a vision step. Must be upright and legible: the invoice number, date, GSTIN, amounts and bank details must be readable by a person. |
| Statement | PDF or CSV, one per vendor, in `statements/` | CSV columns: `date`, `doc_type` (`OPENING`, `INV`, `CN`, `DN`, `PMT`, `TDS`, `CLOSING`), `doc_no`, `amount` (positive). The `vendor_id` is the file name start, for example `V004_statement.csv`. |

A document belongs to a payment when its invoice number, after normalisation (see RUBRIC section C05), equals one of the row's `invoice_refs`. A document that matches no payment is not checked.

## 10. Unreadable input

Paylock never guesses. These are the correct answers:

| Situation | Correct answer |
|---|---|
| A document or scan cannot be read with confidence, or the numbers it shows fail the arithmetic re-check | HOLD, `DOC_UNVERIFIABLE`, for every payment that document covers |
| A required column cannot be matched, or a required value cannot be parsed | HOLD, `INPUT_UNCLEAR`, for the whole run (column) or the row (value) |
| An inbox message without `From`, `Date` or `Subject` | run-level `INPUT_UNCLEAR` flag, payments decided normally |

A run that finishes with these HOLDs and says why has the correct answer.
