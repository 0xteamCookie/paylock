// npm run run-case -- <caseDir> [--model <name>] [--eval-auto-approve | --deny-all]
// Starts TrueForge if needed, registers everything, runs the case and prints a short report.
// Without a flag, each approval card is answered on the terminal (y = allow, anything else = deny).

import * as readline from 'node:readline/promises';
import { loadEnv, REPO_ROOT } from './env.js';
import { readDecisions, runCase, type ApprovalRequest } from './runCase.js';
import { effectiveModel, setupAll } from './setup.js';
import { startTrueForge, stopTrueForge } from './startTrueForge.js';
import { TrueForgeClient, type ApprovalDecision } from './trueforgeClient.js';

loadEnv();
const args = process.argv.slice(2);
const mi = args.indexOf('--model');
const model = mi >= 0 ? args[mi + 1] : undefined;
if (mi >= 0 && (!model || model.startsWith('--'))) {
  console.error('--model needs a value, for example --model haiku.');
  process.exit(2);
}
const caseDir = args.find((a, i) => !a.startsWith('--') && (mi < 0 || i !== mi + 1));
const auto = args.includes('--eval-auto-approve');
const denyAll = args.includes('--deny-all');
if (!caseDir) {
  console.error('Usage: npm run run-case -- <caseDir> [--model <name>] [--eval-auto-approve | --deny-all]');
  process.exit(2);
}

if (auto && (process.env.PAYLOCK_BANK ?? 'mock') !== 'mock') {
  console.error(`--eval-auto-approve only works with the mock bank. PAYLOCK_BANK is "${process.env.PAYLOCK_BANK}". Unset it or set it to mock.`);
  process.exit(2);
}

const state = await startTrueForge();
if (state === 'failed') {
  console.error('TrueForge did not start.');
  process.exit(1);
}
const tf = new TrueForgeClient();
await setupAll(tf, (l) => console.log(l));

const rl = auto || denyAll ? undefined : readline.createInterface({ input: process.stdin, output: process.stdout });
async function onApproval(req: ApprovalRequest): Promise<ApprovalDecision> {
  console.log(`\nAPPROVAL: ${req.name} ${JSON.stringify(req.args).slice(0, 600)}`);
  if (auto) return { status: 'allow' };
  if (denyAll || !rl) return { status: 'deny', reason: 'Denied by the reviewer.' };
  const a = (await rl.question('Allow? [y/N] ')).trim().toLowerCase();
  return a === 'y' ? { status: 'allow' } : { status: 'deny', reason: (await rl.question('Reason: ')).trim() || 'Denied by the reviewer.' };
}

const started = Date.now();
const out = await runCase(caseDir, {
  tf,
  ...(model ? { model } : {}),
  evalAutoApprove: auto,
  onApproval,
  onEvent: (ev) => {
    if (ev.kind === 'toolCall') console.log(`[${ev.threadId === 'main' ? 'main' : 'sub'}] ${ev.name}`);
    else if (ev.kind === 'subagent') console.log(`[subagent ${ev.phase}] ${ev.title}`);
    else if (ev.kind === 'toolResult' && ev.isError) console.log(`  error: ${ev.content.slice(0, 200)}`);
  },
});
rl?.close();
console.log(`\nStatus: ${out.status}${out.message ? ` (${out.message})` : ''}`);
console.log(`Session: ${out.sessionUrl}`);
const m = out.metrics;
const n = (v?: number) => (v === undefined ? '?' : v.toLocaleString('en-US'));
console.log(`Run id: ${out.runId}   Time: ${Math.round((Date.now() - started) / 1000)}s`);
console.log(`Model: ${effectiveModel(model)}   Cost: ${out.costUsd !== undefined ? `$${out.costUsd.toFixed(4)}` : 'unknown'} (TrueForge total_cost_in_usd, whole turn incl. subagents)`);
console.log(`Tokens: ${n(m?.inputTokens)} in / ${n(m?.outputTokens)} out / ${n(m?.totalTokens)} total   Tool calls: ${m?.toolCalls ?? '?'}`);
console.log('Gateway trace: no per-request URL exists; find this run under Request Traces in the TrueFoundry gateway, or open the session above.');
console.log(`\n${out.summary}\n`);
console.log(readDecisions(REPO_ROOT, out.runId, started) ? 'decisions.json written.' : 'No decisions.json found for this run.');
stopTrueForge();
process.exit(out.status === 'done' ? 0 : 1);
