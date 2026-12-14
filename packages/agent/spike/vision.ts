// Spike 2: can a dynamic subagent see a file attached to the user message? Prints what the subagent reports.
import { readFileSync } from 'node:fs';
import * as path from 'node:path';
import sharp from 'sharp';
import { loadEnv } from '../src/env.js';
import { effectiveModel, registerProvider } from '../src/setup.js';
import { TrueForgeClient, rec, type RawEvent } from '../src/trueforgeClient.js';

loadEnv();
const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="600" height="200"><rect width="600" height="200" fill="white"/><text x="20" y="60" font-size="32" font-family="Arial">TAX INVOICE No. QX-7781</text><text x="20" y="120" font-size="32" font-family="Arial">Total Rs 1,18,000.00</text></svg>`;
const png = await sharp(Buffer.from(svg)).png().toBuffer();
const tf = new TrueForgeClient();
await registerProvider(tf);
const spec = {
  model: { name: effectiveModel() },
  instructions: 'Do NOT create any subagent. Reply with only the exact JSON parameter names and descriptions of your create_sub_agent tool, including any file or attachment parameters.',
  config: { iteration_limit: 12, dynamic_sub_agents: { enabled: true }, ask_user_questions: { enabled: false }, web_search: { enabled: false }, memory: { enabled: false } },
};
const id = await tf.createSession({ spec });
const parts = [
  { type: 'text' as const, text: 'Read the attached image: give invoice number and total.' },
  { type: 'file' as const, name: 'inv.png', data: `data:image/png;base64,${png.toString('base64')}` },
];
for await (const ev of tf.streamTurn(id, parts) as AsyncIterable<RawEvent>) {
  if (ev.type === 'thread.created') console.log('THREAD', JSON.stringify(ev).slice(0, 700));
  if (ev.type === 'tool.response') console.log('TOOLRESP', JSON.stringify(ev.content).slice(0, 300));
  if (ev.type === "model.message" && ev.threadId === "main") console.log("MAIN", JSON.stringify(ev).slice(0,900));
  if (ev.type === "turn.done") { console.log('DONE', JSON.stringify(rec(ev.state).output).slice(0, 800), JSON.stringify(rec(rec(ev.state).metrics).totalCostInUsd)); break; }
}
process.exit(0);
