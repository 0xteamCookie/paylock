/**
 * Badge and StatusPill: mono uppercase square tags.
 *   <Badge tone="cobalt">Beta</Badge>   tones: neutral, cobalt, success, warn, danger, muted
 *   <StatusPill status="awaiting_approval" />   run statuses: running, awaiting_approval, approved, rejected, finalised_by_watchdog, failed
 *   <StatusPill status="HOLD" />                decisions: RELEASE, ADJUST, HOLD (solid fills)
 */
import type { ReactNode } from 'react';
import type { DecisionKind, RunStatus } from '../lib/types';
import { cx } from './util';

export type BadgeTone = 'neutral' | 'cobalt' | 'solid' | 'success' | 'warn' | 'danger' | 'muted';

export function Badge({ tone = 'neutral', dot = false, children, className }: { tone?: BadgeTone; dot?: boolean; children: ReactNode; className?: string }) {
  return <span className={cx('ui-badge', `is-${tone}`, dot && 'has-dot', className)}>{children}</span>;
}

const RUN: Record<RunStatus, [BadgeTone, string]> = {
  running: ['solid', 'Running'],
  awaiting_approval: ['cobalt', 'Awaiting approval'],
  approved: ['success', 'Approved'],
  rejected: ['danger', 'Rejected'],
  finalised_by_watchdog: ['warn', 'Watchdog finalised'],
  failed: ['danger', 'Failed'],
};
const DEC: Record<DecisionKind, [string, string]> = { RELEASE: ['rel', 'Release'], ADJUST: ['adj', 'Adjust'], HOLD: ['hold', 'Hold'] };

export function StatusPill({ status, label }: { status: RunStatus | DecisionKind; label?: ReactNode }) {
  if (status in DEC) {
    const [k, l] = DEC[status as DecisionKind];
    return <span className={cx('ui-badge', 'ui-dec', `is-${k}`)}>{label ?? l}</span>;
  }
  const [tone, l] = RUN[status as RunStatus];
  return <Badge tone={tone} dot>{label ?? l}</Badge>;
}
