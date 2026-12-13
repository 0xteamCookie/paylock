/**
 * Spinner: small square loader for buttons and inline waits. Prefer Skeleton for content areas.
 *   <Spinner />                     // announces "Loading"
 *   <Spinner size="sm" label="" />  // decorative, inside a busy control
 */
import { cx } from './util';

export function Spinner({ size = 'md', label = 'Loading', className }: { size?: 'sm' | 'md' | 'lg'; label?: string; className?: string }) {
  return (
    <span className={cx('ui-spin', `ui-spin-${size}`, className)} {...(label ? { role: 'status', 'aria-label': label } : { 'aria-hidden': true })}>
      <i /><i /><i /><i />
    </span>
  );
}
