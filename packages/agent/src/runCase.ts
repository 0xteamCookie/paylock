// Runs one case through the Paylock agent: creates a TrueForge session, attaches scans for the model to read,
// streams the turn, answers approvals through a callback and collects the cost.

import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import * as path from 'node:path';
import { randomBytes } from 'node:crypto';
import { finaliseRun } from '../../mcp/src/board.js';
import { REPO_ROOT } from './env.js';
import { chosenModel, effectiveModel, ensureAgentForModel } from './setup.js';
import { TRUEFORGE_URL } from './startTrueForge.js';
import { TrueForgeClient, type ApprovalDecision, type UserPart } from './trueforgeClient.js';
import { TurnRunner, type RunEvent, type RunMetrics } from './turnRunner.js';

export interface ApprovalRequest {
  runId: string;
  threadId: string;
  toolCallId: string;
  name: string;
  args: unknown;
}

export interface RunOptions {
  tf?: TrueForgeClient;
  runId?: string;
  onEvent?: (ev: RunEvent) => void;
  /** Called for every approval card. Resolve with the person's decision. Unanswered cards are denied after approvalTimeoutMs. */
  onApproval?: (req: ApprovalRequest) => Promise<ApprovalDecision>;
  /** Whole-run limit. Default 20 minutes. */
  timeoutMs?: number;
  /** Longest wait for one approval. Default 15 minutes. */
  approvalTimeoutMs?: number;
  /** Longest silence from TrueForge while no approval is pending. Default 5 minutes. */
  idleTimeoutMs?: number;
  signal?: AbortSignal;
  /**
   * Watchdog deadline. Default PAYLOCK_WATCHDOG_SECONDS, else 6 minutes. If decisions.json does not exist by then,
   * the turn is cancelled and decisions are written from code checks plus what the agent already recorded. 0 turns it off.
   */
  watchdogMs?: number;
  /** Writes decisions.json for the watchdog. Default: finaliseRun from the MCP package. */
  finalise?: (runId: string) => Promise<unknown>;
  /** Folder with one sub-folder per run. Default PAYLOCK_RUNS_DIR or <repo>/.runs. */
  runsDir?: string;
  /** Evaluation only: allow every approval card without asking a person. Refused unless the bank is mock (PAYLOCK_BANK unset or "mock"). */
  evalAutoApprove?: boolean;
  /** Model for this run: an alias ("haiku") or gateway id. Else PAYLOCK_MODEL, else the manifest default. */
  model?: string;
  /** Registered agent to run instead of picking one from the model (eval). */
  agentName?: string;
}

/** Throws unless the bank adapter is the mock one. */
export function assertMockBank(what: string): void {
  const bank = process.env.PAYLOCK_BANK ?? 'mock';
  if (bank !== 'mock') throw new Error(`${what} only works with the mock bank. PAYLOCK_BANK is "${bank}".`);
}

export interface RunOutcome {
  runId: string;
  sessionId: string;
  sessionUrl: string;
  status: 'done' | 'error' | 'cancelled';
  message?: string;
  costUsd?: number;
  metrics?: RunMetrics;
  events: RunEvent[];
  /** The agent's closing summary. */
  summary: string;
  /** Files attached to the first message for the model to read. */
  attached: string[];
  /** 'watchdog' when the deadline passed and the decisions were written from code checks. */
  finalisedBy?: 'agent' | 'watchdog';
}

export const DEFAULT_WATCHDOG_MS = 6 * 60_000;

export function watchdogMsFromEnv(env: NodeJS.ProcessEnv = process.env): number {
  const n = Number(env.PAYLOCK_WATCHDOG_SECONDS);
  return env.PAYLOCK_WATCHDOG_SECONDS !== undefined && env.PAYLOCK_WATCHDOG_SECONDS !== '' && Number.isFinite(n) && n >= 0 ? n * 1000 : DEFAULT_WATCHDOG_MS;
}

const IMAGE_TYPES: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
};
const MAX_ATTACH_BYTES = 5 * 1024 * 1024;
const MAX_ATTACH_FILES = 12;

function listFiles(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true })
    .filter((d) => d.isFile())
    .map((d) => path.join(dir, d.name))
    .sort();
}

/** True when a PDF has no text layer. Uses @paylock/docs when it is present; otherwise false. */
async function isScannedPdf(file: string): Promise<boolean> {
  try {
    const mod = (await import('@paylock/docs')) as { extractPdfText?: (p: string) => Promise<{ hasTextLayer: boolean }> };
    if (!mod.extractPdfText) return false;
    return !(await mod.extractPdfText(file)).hasTextLayer;
  } catch {
    return false;
  }
}

/** Images and scanned PDFs under invoices/ and statements/, as file parts named by their case-relative path. */
export async function collectAttachments(caseDir: string): Promise<{ parts: UserPart[]; names: string[] }> {
  const parts: UserPart[] = [];
  const names: string[] = [];
  for (const sub of ['invoices', 'statements']) {
    for (const file of listFiles(path.join(caseDir, sub))) {
      if (parts.length >= MAX_ATTACH_FILES) break;
      const ext = path.extname(file).toLowerCase();
      let mime = IMAGE_TYPES[ext];
      if (!mime && ext === '.pdf' && (await isScannedPdf(file))) mime = 'application/pdf';
      if (!mime || statSync(file).size > MAX_ATTACH_BYTES) continue;
      const rel = `${sub}/${path.basename(file)}`;
      parts.push({ type: 'file', name: rel, data: `data:${mime};base64,${readFileSync(file).toString('base64')}` });
      names.push(rel);
    }
  }
  return { parts, names };
}

export function newRunId(): string {
  const d = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);
  return `${d}-${randomBytes(3).toString('hex')}`;
}

export function sessionUrlFor(sessionId: string, base = TRUEFORGE_URL): string {
  return `${base}/sessions/${sessionId}`;
}

/** The first user message for a run. Shared by runCase and the schedule command so both start the agent the same way. */
export function buildTaskText(caseDir: string, runId: string, attached: string[]): string {
  return [
    `Review the payment run in this case folder: ${caseDir}`,
    `Run id: ${runId}. Pass exactly this value as runId when you call load_case.`,
    attached.length
      ? `Scanned documents attached to this message, read them yourself: ${attached.join(', ')}.`
      : 'No scans are attached to this message.',
  ].join('\n');
}

export async function runCase(caseDirArg: string, opts: RunOptions = {}): Promise<RunOutcome> {
  if (opts.evalAutoApprove) assertMockBank('evalAutoApprove');
  const caseDir = path.resolve(caseDirArg);
  if (!existsSync(caseDir)) throw new Error(`Case folder not found: ${caseDir}`);
  const tf = opts.tf ?? new TrueForgeClient();
  const runId = opts.runId ?? newRunId();
  if (opts.evalAutoApprove) {
    // The MCP server reads this marker and refuses releases on a real bank for this run.
    const dir = path.join(process.env.PAYLOCK_RUNS_DIR ?? path.join(REPO_ROOT, '.runs'), runId);
    mkdirSync(dir, { recursive: true });
    writeFileSync(path.join(dir, 'eval_auto_approve'), `${new Date().toISOString()}\n`);
  }
  const events: RunEvent[] = [];
  const timeoutMs = opts.timeoutMs ?? 20 * 60_000;
  const approvalTimeoutMs = opts.approvalTimeoutMs ?? 15 * 60_000;
  const idleTimeoutMs = opts.idleTimeoutMs ?? 5 * 60_000;

  const runsDir = opts.runsDir ?? process.env.PAYLOCK_RUNS_DIR ?? path.join(REPO_ROOT, '.runs');
  const watchdogMs = opts.watchdogMs ?? watchdogMsFromEnv();
  const hasDecisions = () => existsSync(path.join(runsDir, runId, 'decisions.json'));
  let watchdogFired = false;

  const emit = (ev: RunEvent) => {
    events.push(ev);
    opts.onEvent?.(ev);
  };

  const agentName = opts.agentName ?? (await ensureAgentForModel(chosenModel(opts.model), tf));
  const sessionId = await tf.createSession({ name: agentName }, { app: 'paylock', runId });
  const sessionUrl = sessionUrlFor(sessionId);
  emit({ kind: 'runStart', runId, sessionId, sessionUrl, model: effectiveModel(opts.model) });

  const { parts, names } = await collectAttachments(caseDir);
  const text = buildTaskText(caseDir, runId, names);

  const ctl = new AbortController();
  opts.signal?.addEventListener('abort', () => ctl.abort(), { once: true });
  let reason = '';
  const stop = (why: string) => {
    if (reason) return;
    reason = why;
    ctl.abort();
  };
  const wall = setTimeout(() => stop(`The run took longer than ${Math.round(timeoutMs / 60_000)} minutes and was stopped.`), timeoutMs);

  const dog =
    watchdogMs > 0
      ? setTimeout(() => {
          if (hasDecisions()) return;
          watchdogFired = true;
          stop(`The agent had not finished by the ${Math.round(watchdogMs / 1000)} second watchdog deadline. Decisions were written from code checks.`);
        }, watchdogMs)
      : undefined;

  let pendingApprovals = 0;
  let lastActivity = Date.now();
  const idle = setInterval(() => {
    if (pendingApprovals === 0 && Date.now() - lastActivity > idleTimeoutMs) {
      stop(`TrueForge sent nothing for ${Math.round(idleTimeoutMs / 60_000)} minutes. The run was stopped.`);
    }
  }, 5_000);

  let finalised = false;
  let summary = '';
  const runner: TurnRunner = new TurnRunner(runId, (ev) => {
    if (ev.kind === 'text' && ev.threadId === 'main') summary += ev.delta;
    if (ev.kind === 'toolCall' && ev.threadId === 'main') summary = ''; // the summary is the text after the last tool call
    emit(ev);
    if (ev.kind === 'approval') void answer(ev);
  });

  async function answer(ev: Extract<RunEvent, { kind: 'approval' }>): Promise<void> {
    pendingApprovals++;
    let decision: ApprovalDecision;
    try {
      const ask = opts.evalAutoApprove
        ? Promise.resolve<ApprovalDecision>({ status: 'allow' })
        : opts.onApproval
        ? opts.onApproval({ runId, threadId: ev.threadId, toolCallId: ev.toolCallId, name: ev.name, args: ev.args })
        : Promise.resolve<ApprovalDecision>({ status: 'deny', reason: 'No approver is connected.' });
      let timer: NodeJS.Timeout | undefined;
      const timeout = new Promise<ApprovalDecision>((resolve) => {
        timer = setTimeout(() => resolve({ status: 'deny', reason: 'Nobody answered in time. Denied; do not retry.' }), approvalTimeoutMs);
      });
      decision = await Promise.race([ask, timeout]).finally(() => clearTimeout(timer));
    } catch (e) {
      decision = { status: 'deny', reason: `Approval failed: ${e instanceof Error ? e.message : String(e)}` };
    }
    try {
      if (!runner.turnId) throw new Error('no turn id yet');
      await tf.approve(sessionId, runner.turnId, ev.threadId, ev.toolCallId, decision);
    } catch (e) {
      stop(`Could not send the approval answer: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      pendingApprovals--;
      lastActivity = Date.now();
    }
  }

  // Drive the turn; if the stream drops, resubscribe from the last event id.
  let resumes = 0;
  let first = true;
  try {
    while (!runner.finished && !ctl.signal.aborted) {
      try {
        let source;
        if (first) source = tf.streamTurn(sessionId, parts.length ? [{ type: 'text', text }, ...parts] : text, ctl.signal);
        else {
          runner.prepareResume();
          source = tf.subscribe(sessionId, runner.turnId!, runner.lastEventId, ctl.signal);
        }
        first = false;
        for await (const ev of source) {
          lastActivity = Date.now();
          runner.feed(ev);
          if (runner.finished) break;
        }
      } catch (e) {
        if (ctl.signal.aborted) break;
        if (!runner.turnId || resumes >= 3) {
          runner.fail(`Lost the connection to TrueForge: ${e instanceof Error ? e.message : String(e)}`);
          break;
        }
      }
      if (runner.finished || ctl.signal.aborted) break;
      if (!runner.turnId) {
        runner.fail('The TrueForge stream ended before the turn started.');
        break;
      }
      if (++resumes > 3) {
        runner.fail('Lost the connection to TrueForge and could not resume.');
        break;
      }
      await new Promise((r) => setTimeout(r, 300 * resumes));
    }
    if (!runner.finished) {
      if (reason) await tf.cancel(sessionId).catch(() => {});
      // Write the decisions before the closing event so the web refreshes onto the final board.
      if (watchdogFired && !hasDecisions()) {
        try {
          await (opts.finalise ?? ((id: string) => finaliseRun(id, runsDir)))(runId);
          finalised = hasDecisions();
        } catch (e) {
          reason = `${reason} The watchdog could not write decisions: ${e instanceof Error ? e.message : String(e)}`;
        }
      }
      runner.cancelled(reason || 'Cancelled.');
    }
  } finally {
    clearTimeout(dog);
    clearTimeout(wall);
    clearInterval(idle);
  }

  const finalisedBy: RunOutcome['finalisedBy'] = finalised ? 'watchdog' : hasDecisions() ? 'agent' : undefined;

  const done = runner.doneEvent;
  const status = finalised ? 'done' : (done?.status ?? 'error');
  // A timeout or stop is an error for the caller, not a quiet cancel.
  const message = reason || done?.message;
  return {
    runId,
    sessionId,
    sessionUrl,
    status: !finalised && reason && status === 'cancelled' ? 'error' : status,
    message,
    costUsd: done?.metrics?.costUsd,
    metrics: done?.metrics,
    events,
    summary: summary.trim(),
    attached: names,
    ...(finalisedBy ? { finalisedBy } : {}),
  };
}

/** The decisions file written by the MCP server's propose_decisions, if there is one for this run. */
export function readDecisions(repoRoot: string, runId: string, since?: number): unknown | undefined {
  const direct = path.join(repoRoot, '.runs', runId, 'decisions.json');
  let file = existsSync(direct) ? direct : undefined;
  if (!file && since !== undefined) {
    const root = path.join(repoRoot, '.runs');
    if (existsSync(root)) {
      const cand = readdirSync(root, { withFileTypes: true })
        .filter((d) => d.isDirectory())
        .map((d) => path.join(root, d.name, 'decisions.json'))
        .filter((f) => existsSync(f) && statSync(f).mtimeMs >= since)
        .sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs);
      file = cand[0];
    }
  }
  if (!file) return undefined;
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    return undefined;
  }
}
