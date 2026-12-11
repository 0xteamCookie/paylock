// Code-first board and watchdog finaliser (D024).
//  - writeProvisional: right after load_case, code checks with no findings and no extractions go to provisional.json.
//    It is a preview only. Documents not read yet show as C24 holds.
//  - finaliseRun: the watchdog's way to write decisions.json from code checks plus whatever the agent already recorded
//    (extractions, accepted findings, holds, reconciliations). A document with no validated extraction is a C24 hold
//    on the payments that reference it (checks.ts). Nothing is released here: releases still need the approval flow.
import fs from 'node:fs';
import path from 'node:path';
import type { CaseInput, RunResult } from '../../core/src/types.js';
import { appendAudit } from './audit.js';
import { runChecks } from './deps.js';
import { makeSourceText } from './docs.js';
import { proposeDecisions, readDecisions, type DecisionsFile } from './gate.js';
import { runsRoot, Store } from './store.js';

export interface ProvisionalFile {
  runId: string;
  writtenAt: string;
  stage: 'provisional';
  provisional: true;
  result: RunResult;
}

export function writeProvisional(runDir: string, runId: string, input: CaseInput): void {
  const file = path.join(runDir, 'provisional.json');
  if (fs.existsSync(file)) return;
  try {
    const result = runChecks(input, { findings: [], extractions: [] });
    const body: ProvisionalFile = { runId, writtenAt: new Date().toISOString(), stage: 'provisional', provisional: true, result };
    fs.writeFileSync(file, JSON.stringify(body, null, 2));
  } catch {
    /* the board is a preview; never fail load_case because of it */
  }
}

export function readProvisional(runDir: string): ProvisionalFile | undefined {
  try {
    return JSON.parse(fs.readFileSync(path.join(runDir, 'provisional.json'), 'utf8')) as ProvisionalFile;
  } catch {
    return undefined;
  }
}

/** Writes decisions.json from code checks and what is already recorded. Returns the existing file untouched if there is one. */
export async function finaliseRun(runId: string, root = runsRoot()): Promise<DecisionsFile | undefined> {
  if (!Store.exists(runId, root)) return undefined;
  const s = new Store(runId, root);
  try {
    const existing = readDecisions(s.runDir);
    if (existing) return existing;
    if (!s.hasCase()) return undefined;
    const input = s.getCase();
    const out = await proposeDecisions({
      runId, runDir: s.runDir, input, proposals: [], findings: s.getAcceptedFindings(), extractions: s.getExtractions(),
      holds: s.getHolds(), reconciliations: s.getRecons(), finalisedBy: 'watchdog',
      deps: { runChecks, getSourceText: makeSourceText(input) },
    });
    appendAudit(s.runDir, runId, 'decisions', {
      finalisedBy: 'watchdog', file: out.verdict.decisionsFile,
      rows: out.result.decisions.map((d) => ({ rowId: d.rowId, decision: d.decision, payableAmount: d.payableAmount, primaryReason: d.primaryReason })),
    });
    return readDecisions(s.runDir);
  } finally {
    s.close();
  }
}
