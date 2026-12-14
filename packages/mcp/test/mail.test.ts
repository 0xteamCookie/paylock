import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { sendSupplierMail } from '../src/mail.js';

const SMTP = 18025;
const UI = 18026;
const NAME = `paylock-mailpit-test-${process.pid}`;
const hasDocker = spawnSync('docker', ['info'], { stdio: 'ignore' }).status === 0;
const msg = { emailDomain: 'vendor.example', subject: 'Bank details query', body: 'Please confirm.', vendorId: 'V-1' };

describe('sendSupplierMail', () => {
  it('writes to the outbox when Mailpit is down', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mail-'));
    const r = await sendSupplierMail(dir, msg, { port: 1 });
    expect(r.delivery).toBe('outbox');
    expect(r.to).toBe('accounts@vendor.example');
    expect(fs.readdirSync(path.join(dir, 'outbox'))).toHaveLength(1);
  });

  describe.skipIf(!hasDocker)('with a temporary Mailpit', () => {
    beforeAll(async () => {
      spawnSync('docker', ['run', '-d', '--name', NAME, '-p', `127.0.0.1:${SMTP}:1025`, '-p', `127.0.0.1:${UI}:8025`, 'axllent/mailpit']);
      for (let i = 0; i < 40; i++) {
        if (await fetch(`http://127.0.0.1:${UI}/api/v1/info`).then((r) => r.ok, () => false)) return;
        await new Promise((r) => setTimeout(r, 500));
      }
    }, 120_000);
    afterAll(() => void spawnSync('docker', ['rm', '-f', NAME]));

    it('delivers to Mailpit', async () => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mail-'));
      const r = await sendSupplierMail(dir, msg, { port: SMTP });
      expect(r.delivery).toBe('mailpit');
      expect(fs.existsSync(path.join(dir, 'outbox'))).toBe(false);
      const list = (await (await fetch(`http://127.0.0.1:${UI}/api/v1/messages`)).json()) as { total: number; messages: { Subject: string; To: { Address: string }[] }[] };
      expect(list.total).toBe(1);
      expect(list.messages[0]!.Subject).toBe('Bank details query');
      expect(list.messages[0]!.To[0]!.Address).toBe('accounts@vendor.example');
    }, 30_000);
  });
});
