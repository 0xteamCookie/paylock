/**
 * focusAfterRemoval: when the row someone just acted on disappears (signed, rejected, removed), focus would
 * drop to <body>. Waits until `gone()` is true and no dialog is open, then, if focus is still lost, moves it to
 * the primary control of the row now at `index` (the next row), else the one before, else the empty state or the page heading.
 *   focusAfterRemoval({ rows: '[data-focus-row]', index: 2, gone: () => !items.some((i) => i.id === id) });
 */
interface Opts { rows: string; index: number; gone: () => boolean }
let token = 0;

export function focusAfterRemoval({ rows, index, gone }: Opts): void {
  const mine = ++token;
  const until = performance.now() + 10_000;
  const lost = () => { const a = document.activeElement; return !a || a === document.body || !a.isConnected; };
  const tick = () => {
    if (mine !== token || performance.now() > until) return;
    if (!gone() || document.querySelector('[data-modal]')) { requestAnimationFrame(tick); return; }
    if (!lost()) return;
    const list = Array.from(document.querySelectorAll<HTMLElement>(rows));
    const row = list[Math.min(index, list.length - 1)];
    const target = row?.querySelector<HTMLElement>('.ui-btn-primary, button:not(:disabled), a[href]')
      ?? document.querySelector<HTMLElement>('[data-focus-empty]')
      ?? document.querySelector<HTMLElement>('h1');
    if (!target) return;
    if (!target.matches('a, button, input, select, textarea, [tabindex]')) target.tabIndex = -1;
    target.focus();
  };
  requestAnimationFrame(tick);
}
