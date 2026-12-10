import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseStatementCsv, parseStatementDate, readDocText, resolveCaseFile } from '../src/docs.js';

function caseDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'paylock-deny-'));
  fs.mkdirSync(path.join(dir, 'invoices'));
  fs.writeFileSync(path.join(dir, 'invoices', 'inv-1.txt'), 'Invoice INV-1');
  for (const f of ['expected.json', 'expected.csv', 'EXPECTED.JSON']) fs.writeFileSync(path.join(dir, f), '{"answer":1}');
  fs.mkdirSync(path.join(dir, 'expected'));
  fs.writeFileSync(path.join(dir, 'expected', 'rows.csv'), 'x');
  fs.symlinkSync(path.join(dir, 'expected.json'), path.join(dir, 'invoices', 'innocent.txt'));
  return dir;
}

describe('answer key deny-list', () => {
  const dir = caseDir();

  it('serves ordinary case documents', async () => {
    const d = await readDocText(dir, 'invoices/inv-1.txt');
    expect(d.kind === 'text' && d.pages[0]).toBe('Invoice INV-1');
  });

  it.each(['expected.json', 'expected.csv', './expected.json', 'invoices/../expected.json', 'Expected.Json', 'expected/rows.csv', 'invoices/innocent.txt'])(
    'refuses %s as if it does not exist', (f) => {
      expect(() => resolveCaseFile(dir, f)).toThrow(/does not exist/);
    });

  it('still refuses paths outside the case', () => {
    expect(() => resolveCaseFile(dir, '../etc/passwd')).toThrow(/outside the case folder/);
  });
});

describe('statement date', () => {
  const body = 'date,doc_no,type,amount\n05-10-2026,OP-101,INV,"2,36,000.00"\n';
  it('reads a leading statement_date line and still parses the lines', () => {
    const t = 'statement_date,31-10-2026\n' + body;
    expect(parseStatementDate(t)).toBe('2026-10-31');
    expect(parseStatementCsv(t, 's.csv')).toHaveLength(1);
  });
  it('reads a # Statement date comment', () => {
    expect(parseStatementDate('# Statement date: 31-10-2026\n' + body)).toBe('2026-10-31');
  });
  it('reads a statement_date column', () => {
    expect(parseStatementDate('date,doc_no,type,amount,statement_date\n05-10-2026,OP-101,INV,100,31-10-2026\n')).toBe('2026-10-31');
  });
  it('is undefined when absent', () => {
    expect(parseStatementDate(body)).toBeUndefined();
    expect(parseStatementCsv(body, 's.csv')).toHaveLength(1);
  });
});
