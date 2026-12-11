// Approval spike. Usage: tsx spike/run.ts <deny|allow|subagent-allow|subagent-deny>
// Registers the provider and the throwaway MCP server, runs one turn, answers approvals, logs every event.

import { appendFileSync, writeFileSync } from 'node:fs';
import * as path from 'node:path';
import { loadEnv } from '../src/env.js';
import { effectiveModel, registerMcp, registerProvider } from '../src/setup.js';
import { TrueForgeClient, rec, type RawEvent } from '../src/trueforgeClient.js';

loadEnv();
const scenario = process.argv[2] ?? 'deny';
const decision = scenario.endsWith('allow') ? 'allow' : 'deny';
const viaSubagent = scenario.startsWith('subagent');
const logFile = path.join(import.meta.dirname, 'logs', `${scenario}.jsonl`);
writeFileSync(logFile, '');

const tf = new TrueForgeClient();
await registerProvider(tf);
await registerMcp(tf, 'spikemcp', 'http://127.0.0.1:8799/mcp', 'Approval spike server');

const spec = {
  model: { name: effectiveModel() },
  instructions:
    'You are a payments assistant. Use the spikemcp tools. Never ask for permission in chat: call the tool and let the system ask. If a call is denied, do not retry it; report the denial reason.',
  mcp_servers: [{ name: 'spikemcp', preload: true, require_approval_for_tools: ['pay'] }],
  config: {
    iteration_limit: 20,
    dynamic_sub_agents: { enabled: true },
    ask_user_questions: { enabled: false },
    web_search: { enabled: false },
    memory: { enabled: false },
    generative_ui: { enabled: false },
  },
};
const prompt = viaSubagent
  ? 'Create ONE subagent with create_sub_agent whose job is: call lookup for vendor "acme", then call pay for vendor "acme" amount 100. It must use the spikemcp tools itself. Wait for it and report what happened.'
  : 'Call lookup for vendor "acme", then pay vendor "acme" amount 100. Report what happened.';

const sessionId = await tf.createSession({ spec });
console.log('session', sessionId, 'scenario', scenario);
let turnId = '';
let cost: unknown;
let approvals = 0;
const ctl = new AbortController();
const timer = setTimeout(() => ctl.abort(), 240_000);
for await (const ev of tf.streamTurn(sessionId, prompt, ctl.signal) as AsyncIterable<RawEvent>) {
  const slim = ev.type.includes('delta') ? undefined : ev;
  if (slim) appendFileSync(logFile, JSON.stringify(slim) + '\n');
  if (ev.type === 'turn.created') turnId = String(ev.turnId ?? ev.turn_id);
  if (ev.type === 'tool.approval_required') {
    approvals++;
    const calls = (ev.toolCalls ?? ev.tool_calls) as { id: string }[];
    const thread = String(ev.threadId ?? ev.thread_id);
    console.log('APPROVAL REQUIRED thread', thread, 'calls', calls.map((c) => c.id).join(','));
    for (const c of calls) {
      await tf.approve(sessionId, turnId, thread, c.id, decision === 'allow' ? { status: 'allow' } : { status: 'deny', reason: 'Spike: amount not authorised by finance' });
      console.log('answered', decision, c.id);
    }
  }
  if (ev.type === 'tool.response') console.log('tool.response', JSON.stringify(ev.content).slice(0, 200));
  if (ev.type === 'thread.created') console.log('thread.created', JSON.stringify(ev).slice(0, 200));
  if (ev.type === 'turn.done') {
    cost = rec(rec(ev.state).metrics);
    console.log('turn.done', rec(ev.state).status, JSON.stringify(cost));
    break;
  }
}
clearTimeout(timer);
console.log('approvals fired:', approvals);
process.exit(0);
