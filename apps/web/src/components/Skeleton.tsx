/**
 * Skeleton placeholders for loading content (shimmer stops under reduced motion).
 *   <Skeleton lines={4} />            // text block, announced once as "Loading"
 *   <Skeleton variant="block" h="lg" />   // a box the size of a chart or card (sm 48px, md 96px, lg 180px)
 */
import { cx } from './util';

export function Skeleton({ lines = 3, variant = 'text', h = 'md', label = 'Loading', className }: {
  lines?: number; variant?: 'text' | 'block'; h?: 'sm' | 'md' | 'lg'; label?: string; className?: string;
}) {
  return (
    <div className={cx('ui-skel', className)} role="status" aria-label={label} aria-busy="true">
      {variant === 'block'
        ? <span className={cx('ui-sk', 'ui-sk-block', `is-${h}`)} />
        : Array.from({ length: lines }, (_, i) => <span key={i} className={cx('ui-sk', `ui-sk-w${i % 4}`)} />)}
    </div>
  );
}
