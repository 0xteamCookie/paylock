/**
 * Banner: page or panel level message. error uses role="alert"; info, warn and success use role="status".
 *   <Banner tone="error" title="Could not load runs." onRetry={reload}>{error}</Banner>
 *   <Banner tone="warn" title="Xero is disconnected." action={<Button size="sm">Reconnect</Button>} onDismiss={hide} />
 */
import type { ReactNode } from 'react';
import { Button, IconButton } from './Button';
import { IconCheck, IconClose, IconInfo, IconWarn } from './icons';
import { cx } from './util';

export function Banner({ tone = 'info', title, children, action, onRetry, retryLabel = 'Try again', onDismiss, className }: {
  tone?: 'info' | 'warn' | 'error' | 'success'; title?: ReactNode; children?: ReactNode; action?: ReactNode;
  onRetry?: () => void; retryLabel?: string; onDismiss?: () => void; className?: string;
}) {
  return (
    <div className={cx('ui-banner', `is-${tone}`, className)} role={tone === 'error' ? 'alert' : 'status'}>
      <span className="ui-banner-ic">{tone === 'success' ? <IconCheck /> : tone === 'info' ? <IconInfo /> : <IconWarn />}</span>
      <div className="ui-banner-m">{title && <b>{title}</b>}{title && children ? ' ' : null}{children}</div>
      {(action || onRetry) && <div className="ui-banner-a">{action}{onRetry && <Button size="sm" onClick={onRetry}>{retryLabel}</Button>}</div>}
      {onDismiss && <IconButton label="Dismiss" size="sm" onClick={onDismiss}><IconClose /></IconButton>}
    </div>
  );
}
