// Mechanics smoke test: runCase against the throwaway MCP server registered as "paylock".
import { writeFileSync } from 'node:fs';
import * as path from 'node:path';
import sharp from 'sharp';
import { loadEnv } from '../src/env.js';
import { runCase } from '../src/runCase.js';
import { ensureAgent, registerMcp, registerProvider } from '../src/setup.js';
import { TrueForgeClient } from '../src/trueforgeClient.js';

loadEnv();
const dir = path.resolve(import.meta.dirname, '..', '..', '..', '.tmp-case');
const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="500" height="120"><rect width="500" height="120" fill="white"/><text x="10" y="50" font-size="28">INVOICE QX-7781</text></svg>`;
writeFileSync(path.join(dir, 'invoices', 'scan1.png'), await sharp(Buffer.from(svg)).png().toBuffer());
const tf = new TrueForgeClient();
await registerProvider(tf);
await registerMcp(tf, 'paylock', 'http://127.0.0.1:8799/mcp', 'smoke');
await ensureAgent(tf);
const out = await runCase(dir, {
  tf,
  idleTimeoutMs: 120_000,
  timeoutMs: 240_000,
  onApproval: async (r) => (console.log('approval', r.name), { status: 'deny', reason: 'smoke' }),
  onEvent: (e) => { if (e.kind === 'toolCall' || e.kind === 'done' || e.kind === 'runStart') console.log(e.kind, 'name' in e ? e.name : '', e.kind === 'done' ? e.status : ''); },
});
console.log(out.status, out.attached, out.costUsd, out.sessionUrl, '\nSUMMARY', out.summary.slice(0, 400));
process.exit(0);
