import { describe, expect, it } from 'vitest';
import { mkdtempSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { crc32, deflateRawSync } from 'node:zlib';
import * as XLSX from 'xlsx';
import { loadCase, runChecks } from '../src/index';
import { extractZip, ZipError } from '../src/zip';
import { looksExcelRounded } from '../src/load';

const dir = () => mkdtempSync(path.join(tmpdir(), 'paylock-in-'));

const VENDORS = 'vendor_id,name,account,ifsc_or_iban,gstin,tds_section\nV1,Acme Supplies,50100234567,HDFC0001234,27AAPFU0939F1ZV,NONE\n';
const LEDGER = 'vendor_id,doc_no,doc_date,total,open_balance\nV1,INV-7,02-12-2026,"1,18,000.00","1,18,000.00"\n';
const PAYMENTS = 'vendor_id,invoice_refs,amount,account,ifsc_or_iban\nV1,INV-7,"1,18,000.00",50100234567,HDFC0001234\n';

/** Small zip writer for tests: stored or deflated entries, names written as given. */
function makeZip(files: Record<string, string>, deflate = true): Buffer {
  const locals: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  for (const [name, text] of Object.entries(files)) {
    const data = Buffer.from(text);
    const comp = deflate ? deflateRawSync(data) : data;
    const nameBuf = Buffer.from(name);
    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0);
    lh.writeUInt16LE(20, 4);
    lh.writeUInt16LE(deflate ? 8 : 0, 8);
    lh.writeUInt32LE(crc32(data), 14);
    lh.writeUInt32LE(comp.length, 18);
    lh.writeUInt32LE(data.length, 22);
    lh.writeUInt16LE(nameBuf.length, 26);
    locals.push(lh, nameBuf, comp);
    const ch = Buffer.alloc(46);
    ch.writeUInt32LE(0x02014b50, 0);
    ch.writeUInt16LE(20, 4);
    ch.writeUInt16LE(20, 6);
    ch.writeUInt16LE(deflate ? 8 : 0, 10);
    ch.writeUInt32LE(crc32(data), 16);
    ch.writeUInt32LE(comp.length, 20);
    ch.writeUInt32LE(data.length, 24);
    ch.writeUInt16LE(nameBuf.length, 28);
    ch.writeUInt32LE(offset, 42);
    central.push(ch, nameBuf);
    offset += 30 + nameBuf.length + comp.length;
  }
  const cd = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(Object.keys(files).length, 8);
  end.writeUInt16LE(Object.keys(files).length, 10);
  end.writeUInt32LE(cd.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cd, end]);
}

describe('table recognition by header row', () => {
  it('reads Windows copy names, mixed case and odd extensions', async () => {
    const d = dir();
    writeFileSync(path.join(d, 'Copy of payment_run (1).csv'), PAYMENTS);
    writeFileSync(path.join(d, 'VENDOR MASTER - Copy.CSV'), VENDORS);
    writeFileSync(path.join(d, 'AP Ledger (2).csv'), LEDGER);
    const c = await loadCase(d);
    expect(c.inputProblems).toEqual([]);
    expect(c.payments).toHaveLength(1);
    expect(c.vendors).toHaveLength(1);
    expect(c.ledger).toHaveLength(1);
    expect(c.mappingNotes.some((n) => n.startsWith('Copy of payment_run (1).csv: read as payment_run from its header row'))).toBe(true);
  });
  it('trusts the header row over a misleading file name', async () => {
    const d = dir();
    writeFileSync(path.join(d, 'vendors.csv'), PAYMENTS); // named wrongly on purpose
    writeFileSync(path.join(d, 'payment_run.csv'), VENDORS);
    writeFileSync(path.join(d, 'ledger.csv'), LEDGER);
    const c = await loadCase(d);
    expect(c.payments).toHaveLength(1);
    expect(c.vendors[0]!.name).toBe('Acme Supplies');
    expect(c.mappingNotes.some((n) => n.includes('file name suggests'))).toBe(true);
  });
  it('recognises tables with no useful file name, in xlsx and csv', async () => {
    const d = dir();
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([['Vendor Code', 'Vendor Name', 'A/c No', 'IFSC'], ['V1', 'Acme Supplies', '50100234567', 'HDFC0001234']]), 'S');
    writeFileSync(path.join(d, 'export1.xlsx'), XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }));
    writeFileSync(path.join(d, 'export2.csv'), LEDGER);
    writeFileSync(path.join(d, 'this week.csv'), PAYMENTS);
    writeFileSync(path.join(d, 'expected.csv'), 'row_id,decision\n1,RELEASE\n');
    const c = await loadCase(d);
    expect(c.inputProblems).toEqual([]);
    expect(c.vendors[0]!.vendorId).toBe('V1');
    expect(c.ledger[0]!.docNo).toBe('INV-7');
    expect(c.payments).toHaveLength(1);
  });
  it('falls back to the file name when the header row is too thin', async () => {
    const d = dir();
    writeFileSync(path.join(d, 'vendors.csv'), VENDORS);
    writeFileSync(path.join(d, 'ledger.csv'), LEDGER);
    writeFileSync(path.join(d, 'payment_run (3).csv'), 'vendor_id,amount\nV1,100\n');
    const c = await loadCase(d);
    expect(c.mappingNotes.some((n) => n.includes('from its file name only'))).toBe(true);
    expect(c.inputProblems.some((p) => p.scope === 'run' && p.message.includes('invoice_refs'))).toBe(true);
  });
});

describe('zip input', () => {
  it('unzips a zip held in the case folder and uses a single wrapper folder as the root', async () => {
    const d = dir();
    writeFileSync(
      path.join(d, 'judge-input.zip'),
      makeZip({ 'week 50/': '', 'week 50/payment_run.csv': PAYMENTS, 'week 50/vendors.csv': VENDORS, 'week 50/ledger.csv': LEDGER, 'week 50/policy.yaml': 'run_date: 2026-12-14\n', '__MACOSX/._x': 'junk' }),
    );
    const c = await loadCase(d);
    expect(c.inputProblems).toEqual([]);
    expect(c.payments).toHaveLength(1);
    expect(c.policy.runDate).toBe('2026-12-14');
    expect(c.caseDir.endsWith(path.join('judge-input_unzipped', 'week 50'))).toBe(true);
    expect(c.mappingNotes.some((n) => n.includes('unzipped'))).toBe(true);
  });
  it('accepts a zip path directly, with stored entries', async () => {
    const d = dir();
    const z = path.join(d, 'case.zip');
    writeFileSync(z, makeZip({ 'payment_run.csv': PAYMENTS, 'vendors.csv': VENDORS, 'ledger.csv': LEDGER }, false));
    const c = await loadCase(z);
    expect(c.inputProblems).toEqual([]);
    expect(c.payments).toHaveLength(1);
  });
  it('rejects zip-slip entries and writes nothing outside the folder', async () => {
    const d = dir();
    const z = path.join(d, 'evil.zip');
    writeFileSync(z, makeZip({ 'ok.csv': 'a', '../escape.txt': 'x' }));
    await expect(extractZip(z, path.join(d, 'out'))).rejects.toBeInstanceOf(ZipError);
    expect(existsSync(path.join(d, 'escape.txt'))).toBe(false);
    for (const name of ['/abs.txt', 'C:\\win.txt', 'a/../../b.txt', '..\\b.txt']) {
      writeFileSync(z, makeZip({ [name]: 'x' }));
      await expect(extractZip(z, path.join(d, 'out'))).rejects.toBeInstanceOf(ZipError);
    }
    const c = await loadCase(z);
    expect(c.inputProblems.some((p) => p.scope === 'run' && p.message.includes('could not be unpacked'))).toBe(true);
  });
  it('caps file count and size', async () => {
    const d = dir();
    const z = path.join(d, 'big.zip');
    writeFileSync(z, makeZip({ 'a.txt': 'aa', 'b.txt': 'bb', 'c.txt': 'cc' }));
    await expect(extractZip(z, path.join(d, 'o1'), { maxFiles: 2, maxFileBytes: 100, maxTotalBytes: 100 })).rejects.toThrow(/limit/);
    await expect(extractZip(z, path.join(d, 'o2'), { maxFiles: 10, maxFileBytes: 1, maxTotalBytes: 100 })).rejects.toThrow(/larger/);
    await expect(extractZip(z, path.join(d, 'o3'), { maxFiles: 10, maxFileBytes: 100, maxTotalBytes: 5 })).rejects.toThrow(/expands/);
    const files = await extractZip(z, path.join(d, 'o4'));
    expect(files.sort()).toEqual(['a.txt', 'b.txt', 'c.txt']);
    expect(readFileSync(path.join(d, 'o4', 'a.txt'), 'utf8')).toBe('aa');
  });
});

describe('Excel-rounded account numbers', () => {
  const MSG = 'Account number looks rounded by Excel; re-export the column as text';
  it('detects the damage', () => {
    expect(looksExcelRounded('5.01E+13')).toBe(true);
    expect(looksExcelRounded('5E+13')).toBe(true);
    expect(looksExcelRounded('1234567890123000')).toBe(true);
    expect(looksExcelRounded('50100234567819')).toBe(false);
    expect(looksExcelRounded('1234567890123456')).toBe(false);
    expect(looksExcelRounded('GB29NWBK60161331926819')).toBe(false);
  });
  it('holds a payment whose account is in scientific notation', async () => {
    const d = dir();
    writeFileSync(path.join(d, 'vendors.csv'), VENDORS);
    writeFileSync(path.join(d, 'ledger.csv'), LEDGER);
    writeFileSync(path.join(d, 'payment_run.csv'), 'vendor_id,invoice_refs,amount,account,ifsc_or_iban\nV1,INV-7,"1,18,000.00",5.01E+13,HDFC0001234\n');
    const c = await loadCase(d);
    const p = c.inputProblems.find((x) => x.scope === 'row' && x.rowId === 1);
    expect(p?.message).toContain(MSG);
    const r = runChecks(c, { findings: [], extractions: [] });
    expect(r.decisions[0]!.decision).toBe('HOLD');
    expect(r.decisions[0]!.hits.some((f) => f.code === 'INPUT_UNCLEAR' && f.message.includes(MSG))).toBe(true);
  });
  it('holds the vendor payments when the vendors table is rounded', async () => {
    const d = dir();
    writeFileSync(path.join(d, 'vendors.csv'), VENDORS.replace('50100234567', '5.01E+10'));
    writeFileSync(path.join(d, 'ledger.csv'), LEDGER);
    writeFileSync(path.join(d, 'payment_run.csv'), PAYMENTS);
    const c = await loadCase(d);
    const r = runChecks(c, { findings: [], extractions: [] });
    expect(r.decisions[0]!.decision).toBe('HOLD');
    expect(r.decisions[0]!.hits.some((f) => f.code === 'INPUT_UNCLEAR' && f.message.includes(MSG))).toBe(true);
  });
  it('sees an xlsx number cell that Excel displays as 5.01E+13', async () => {
    const d = dir();
    const wb = XLSX.utils.book_new();
    const ws = XLSX.utils.aoa_to_sheet([['vendor_id', 'invoice_refs', 'amount', 'account', 'ifsc_or_iban'], ['V1', 'INV-7', 118000, 50100000000000, 'HDFC0001234']]);
    const cell = ws['D2']!;
    cell.z = '0.00E+00';
    XLSX.utils.book_append_sheet(wb, ws, 'Sheet1');
    writeFileSync(path.join(d, 'payment_run.xlsx'), XLSX.write(wb, { type: 'buffer', bookType: 'xlsx', cellStyles: true }));
    writeFileSync(path.join(d, 'vendors.csv'), VENDORS);
    writeFileSync(path.join(d, 'ledger.csv'), LEDGER);
    const c = await loadCase(d);
    expect(c.inputProblems.some((p) => p.rowId === 1 && p.message.includes(MSG))).toBe(true);
  });
  it('accepts a text-formatted xlsx account column', async () => {
    const d = dir();
    const wb = XLSX.utils.book_new();
    const ws = XLSX.utils.aoa_to_sheet([['vendor_id', 'invoice_refs', 'amount', 'account', 'ifsc_or_iban'], ['V1', 'INV-7', 118000, '50100234567', 'HDFC0001234']]);
    XLSX.utils.book_append_sheet(wb, ws, 'Sheet1');
    writeFileSync(path.join(d, 'payment_run.xlsx'), XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }));
    writeFileSync(path.join(d, 'vendors.csv'), VENDORS);
    writeFileSync(path.join(d, 'ledger.csv'), LEDGER);
    const c = await loadCase(d);
    expect(c.inputProblems).toEqual([]);
    expect(c.payments[0]!.account).toBe('50100234567');
  });
});
