// Builds an XLSX copy of a sample week: same case, but the three tables are workbooks whose
// account, IFSC/IBAN, BIC and phone columns are text cells, so Excel cannot turn them into numbers.
import { cp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import Papa from 'papaparse';
import * as XLSX from 'xlsx';

const TEXT_COLUMNS = new Set(['account', 'ifsc_or_iban', 'bic', 'phone', 'gstin', 'pan', 'doc_no', 'ref_invoice', 'invoice_refs', 'vendor_id']);
const NUMBER_COLUMNS = new Set(['amount', 'taxable_value', 'gst', 'total', 'open_balance', 'ytd_purchases', 'credit_days']);
const TABLES = ['payment_run', 'vendors', 'ledger'];

function sheetFromCsv(csv: string): XLSX.WorkSheet {
  const rows = Papa.parse<string[]>(csv.replace(/^﻿/, ''), { header: false, skipEmptyLines: 'greedy' }).data;
  const head = rows[0] ?? [];
  const ws: XLSX.WorkSheet = {};
  rows.forEach((row, r) => {
    row.forEach((value, c) => {
      const col = head[c] ?? '';
      const addr = XLSX.utils.encode_cell({ r, c });
      if (r > 0 && NUMBER_COLUMNS.has(col) && /^-?\d+(\.\d+)?$/.test(value)) ws[addr] = { t: 'n', v: Number(value), z: '#,##0.00' };
      else ws[addr] = r > 0 && TEXT_COLUMNS.has(col) ? { t: 's', v: value, z: '@' } : { t: 's', v: value };
    });
  });
  ws['!ref'] = XLSX.utils.encode_range({ s: { r: 0, c: 0 }, e: { r: Math.max(rows.length - 1, 0), c: Math.max(head.length - 1, 0) } });
  ws['!cols'] = head.map((h) => ({ wch: Math.max(h.length + 2, 16) }));
  return ws;
}

export async function writeXlsxSample(srcDir: string, destDir: string, caseId: string): Promise<void> {
  await rm(destDir, { recursive: true, force: true });
  await mkdir(destDir, { recursive: true });
  for (const name of await readdir(srcDir)) {
    if (TABLES.some((t) => name === `${t}.csv`)) continue;
    await cp(path.join(srcDir, name), path.join(destDir, name), { recursive: true });
  }
  for (const t of TABLES) {
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, sheetFromCsv(await readFile(path.join(srcDir, `${t}.csv`), 'utf8')), t);
    await writeFile(path.join(destDir, `${t}.xlsx`), XLSX.write(wb, { type: 'buffer', bookType: 'xlsx', cellStyles: true }));
  }
  const expectedPath = path.join(destDir, 'expected.json');
  const expected = JSON.parse(await readFile(expectedPath, 'utf8')) as { caseId: string };
  expected.caseId = caseId;
  await writeFile(expectedPath, JSON.stringify(expected, null, 2) + '\n');
}
