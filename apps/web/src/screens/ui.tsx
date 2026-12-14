import type { DecisionKind, ReasonCode, Severity, SourceRef } from '../../../../packages/core/src/types';
import type { ReactNode } from 'react';
import type { Payout } from '../lib/types';

const DECISION_CLASS: Record<DecisionKind, string> = { RELEASE: 'chip-green', ADJUST: 'chip-amber', HOLD: 'chip-red' };

export function DecisionChip({ d }: { d: DecisionKind }) {
  return <span className={`chip ${DECISION_CLASS[d]}`}>{d}</span>;
}

export function SeverityChip({ s }: { s: Severity }) {
  const cls = s === 'hold' ? 'chip-red' : s === 'adjust' ? 'chip-amber' : 'chip-grey';
  return <span className={`chip chip-small ${cls}`}>{s}</span>;
}

export function PayoutChip({ s }: { s: Payout['status'] }) {
  const cls = s === 'processed' ? 'chip-green' : s === 'pending' ? 'chip-amber' : 'chip-red';
  return <span className={`chip ${cls}`}>{s}</span>;
}

export function sourceLabel(s: SourceRef): string {
  const loc = s.row !== undefined ? `row ${s.row}` : s.page !== undefined ? `page ${s.page}` : '';
  return loc ? `${s.file}  ${loc}` : s.file;
}

export function SourceChip({ s }: { s: SourceRef }) {
  return <span className="source-chip" title={s.column ? `column ${s.column}` : undefined}>{sourceLabel(s)}</span>;
}

export function Page({ title, lead, actions, children }: { title: string; lead?: string; actions?: ReactNode; children: ReactNode }) {
  return (
    <section className="page">
      <header className="page-head">
        <div>
          <h1>{title}</h1>
          {lead && <p className="lead">{lead}</p>}
        </div>
        {actions && <div className="page-actions">{actions}</div>}
      </header>
      {children}
    </section>
  );
}

export function Empty({ children }: { children: ReactNode }) {
  return <div className="empty">{children}</div>;
}

export type { ReasonCode };
