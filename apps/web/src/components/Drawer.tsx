/**
 * Drawer: side panel (right by default) with Dialog's modal behaviour, form support, busy and error.
 *   const [row, setRow] = useUrlState('row');   // deep link: /app/runs/r1?row=6
 *   <Drawer open={row !== null} onClose={() => setRow(null)} title={`Payment ${row}`} width="lg"
 *     footer={<Button variant="primary">Approve</Button>}>...evidence...</Drawer>
 *   Open from a row with setRow(String(i), { push: true }) so Back closes it.
 */
import { ModalFrame, type ModalProps } from './Dialog';
import { cx } from './util';

export interface DrawerProps extends ModalProps {
  side?: 'left' | 'right';
  width?: 'sm' | 'md' | 'lg';
}

export function Drawer({ side = 'right', width = 'md', ...p }: DrawerProps) {
  return <ModalFrame {...p} overlayClass={cx('ui-overlay-drawer', `is-${side}`)} panelClass={cx('ui-drawer', `ui-drawer-${width}`, `is-${side}`)} />;
}
