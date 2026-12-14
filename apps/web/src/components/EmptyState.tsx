/**
 * EmptyState: says what is missing and what to do next.
 *   <EmptyState title="No runs yet" action={<Button variant="primary" onClick={start}>Start a run</Button>}>
 *     Connect Xero or upload a payment file to start one.
 *   </EmptyState>
 *   compact for use inside a table or small panel.
 */
import type { ReactNode } from 'react';
import { cx } from './util';

export function EmptyState({ title, children, action, compact = false, className }: { title: ReactNode; children?: ReactNode; action?: ReactNode; compact?: boolean; className?: string }) {
  return (
    <div className={cx('ui-empty', compact && 'is-compact', className)}>
      <span className="ui-empty-mark" aria-hidden="true" />
      <div>
        <h3>{title}</h3>
        {children && <p>{children}</p>}
        {action && <div className="ui-empty-act">{action}</div>}
      </div>
    </div>
  );
}
