// npm run schedule -- <caseDir> [--cron "m h dom mon dow"] [--timezone Zone] [--model <name>] [--once-in <minutes>]
// Creates (or replaces, by name) a TrueForge schedule that starts the Paylock agent on a case. The run parks at the approval card.

import { loadEnv } from './env.js';
import { collectAttachments } from './runCase.js';
import { upsertSchedule } from './schedule.js';
import { setupAll } from './setup.js';
import { startTrueForge } from './startTrueForge.js';
import { TrueForgeClient } from './trueforgeClient.js';

loadEnv();
const args = process.argv.slice(2);
const flags = ['--cron', '--timezone', '--model', '--once-in'];
const val = (f: string): string | undefined => {
  const i = args.indexOf(f);
  if (i < 0) return undefined;
  const v = args[i + 1];
  if (!v || v.startsWith('--')) {
    console.error(`${f} needs a value.`);
    process.exit(2);
  }
  return v;
};
const caseDir = args.find((a, i) => !a.startsWith('--') && !flags.includes(args[i - 1] ?? ''));
const onceRaw = val('--once-in');
const once = onceRaw === undefined ? undefined : Number(onceRaw);
if (!caseDir || (once !== undefined && (!Number.isFinite(once) || once < 1))) {
  console.error('Usage: npm run schedule -- <caseDir> [--cron "m h dom mon dow"] [--timezone Zone] [--model <name>] [--once-in <minutes>]');
  process.exit(2);
}

if ((await startTrueForge()) === 'failed') {
  console.error('TrueForge did not start.');
  process.exit(1);
}
const tf = new TrueForgeClient();
await setupAll(tf);
const attached = (await collectAttachments(caseDir)).names;
const r = await upsertSchedule(tf, { caseDir, cron: val('--cron'), timezone: val('--timezone'), model: val('--model'), onceInMinutes: once });
console.log(`${r.created ? 'Created' : 'Replaced'} schedule ${r.name} (${r.id}) for agent ${r.agent}`);
console.log(`Cron: ${r.cron} (${r.timezone})${r.fireAt ? `  fires once at ${r.fireAt.toISOString()}; delete the schedule afterwards, the cron repeats yearly` : ''}`);
console.log(`Run id: ${r.runId}`);
console.log(`Schedules in TrueForge: ${r.url}`);
console.log('The scheduled session runs unattended and parks at the release_payments approval card. Open it from Sessions in TrueForge to approve or deny.');
if (attached.length) console.log(`Warning: scheduled runs cannot attach scans, so these files will not be seen by the model: ${attached.join(', ')}`);
process.exit(0);
