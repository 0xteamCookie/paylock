// npm run mail:test -- you@example.com: sends one test mail through the configured transport (Resend or SMTP).
import { loadEnv } from '../packages/agent/src/env.js';
import { resendEnabled, sendMail } from '../packages/mcp/src/transport.js';

loadEnv();
const to = process.argv[2];
if (!to || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(to)) {
  console.error('Usage: npm run mail:test -- you@example.com');
  process.exit(2);
}
try {
  const r = await sendMail({ to, subject: 'Paylock test mail', text: 'This is a test mail from Paylock. If you can read it, outgoing mail works.', headers: { 'X-Paylock-Test': '1' } });
  console.log(`Sent through ${r.provider}${r.messageId ? ` (id ${r.messageId})` : ''}.`);
} catch (e) {
  console.error(`Could not send (${resendEnabled() ? 'Resend' : 'SMTP'}): ${e instanceof Error ? e.message : String(e)}`);
  process.exit(1);
}
