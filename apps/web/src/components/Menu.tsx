/**
 * Menu: actions dropdown (APG menu button). Focus moves into the menu; arrows, Home/End, typeahead, Enter/Space, Esc, Tab.
 *   <Menu label="Actions" items={[
 *     { label: 'Download CSV', onSelect: download },
 *     'separator',
 *     { label: 'Delete run', tone: 'danger', onSelect: remove, disabled: !canDelete },
 *   ]} />
 *   Icon trigger: <Menu icon label="Run actions" align="end" items={...} />   // shows the three-square icon, label becomes aria-label
 */
import { useCallback, useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import type { ButtonSize, ButtonVariant } from './Button';
import { useAnchored } from './floating';
import { IconChevron, IconMore } from './icons';
import { cx, useOutside, useTypeahead } from './util';

export interface MenuAction { label: string; onSelect: () => void; disabled?: boolean; tone?: 'danger'; hint?: ReactNode }
export type MenuItem = MenuAction | 'separator';

export function Menu({ label, items, icon = false, align = 'start', variant = icon ? 'ghost' : 'secondary', size = 'md', className }: {
  label: string; items: MenuItem[]; icon?: boolean; align?: 'start' | 'end'; variant?: ButtonVariant; size?: ButtonSize; className?: string;
}) {
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const btn = useRef<HTMLButtonElement>(null);
  const id = useId();
  const fl = useAnchored(open, align === 'end' ? 'bottom-end' : 'bottom-start');
  const type = useTypeahead();
  const acts = items.filter((i): i is MenuAction => i !== 'separator');
  const enabled = (i: number) => !!acts[i] && !acts[i]!.disabled;

  const show = (where: 'first' | 'last') => {
    const order = acts.map((_, i) => i);
    if (where === 'last') order.reverse();
    setActive(order.find(enabled) ?? 0);
    setOpen(true);
  };
  const close = useCallback((refocus = true) => { setOpen(false); if (refocus) btn.current?.focus(); }, []);
  useOutside(open, useCallback(() => [btn.current, fl.refs.floating.current], [fl.refs.floating]), () => close(false));
  useEffect(() => { if (open) document.getElementById(`${id}i${active}`)?.focus(); }, [open, active, id]);

  const step = (d: 1 | -1) => {
    let i = active;
    for (let k = 0; k < acts.length; k++) { i = (i + d + acts.length) % acts.length; if (enabled(i)) break; }
    setActive(i);
  };
  const run = (i: number) => { const a = acts[i]; if (!a || a.disabled) return; close(); a.onSelect(); };

  const onMenuKey = (e: KeyboardEvent) => {
    const k = e.key;
    if (k === 'ArrowDown') { e.preventDefault(); step(1); }
    else if (k === 'ArrowUp') { e.preventDefault(); step(-1); }
    else if (k === 'Home') { e.preventDefault(); setActive(acts.findIndex((_, i) => enabled(i))); }
    else if (k === 'End') { e.preventDefault(); for (let i = acts.length - 1; i >= 0; i--) if (enabled(i)) { setActive(i); break; } }
    else if (k === 'Enter' || k === ' ') { e.preventDefault(); run(active); }
    else if (k === 'Escape') { e.preventDefault(); close(); }
    else if (k === 'Tab') { e.preventDefault(); close(); }
    else if (k.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) {
      const i = type(k, acts.map((a) => a.label), active, enabled);
      if (i >= 0) setActive(i);
    }
  };

  let n = -1;
  return (
    <>
      <button ref={(el) => { btn.current = el; fl.refs.setReference(el); }} type="button" id={`${id}b`}
        aria-haspopup="menu" aria-expanded={open} aria-controls={open ? `${id}m` : undefined} aria-label={icon ? label : undefined} title={icon ? label : undefined}
        className={cx('ui-btn', `ui-btn-${variant}`, `ui-btn-${size}`, icon && 'ui-ibtn', className)}
        onClick={() => (open ? close() : show('first'))}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown' || e.key === 'Enter' || e.key === ' ') { e.preventDefault(); show('first'); }
          else if (e.key === 'ArrowUp') { e.preventDefault(); show('last'); }
        }}>
        {icon ? <IconMore /> : <><span className="ui-btn-tx">{label}</span><span className="ui-btn-ic"><IconChevron /></span></>}
      </button>
      {open && createPortal(
        <div ref={fl.refs.setFloating} style={fl.floatingStyles} className="ui-pop ui-menu">
          <div role="menu" id={`${id}m`} aria-labelledby={`${id}b`} onKeyDown={onMenuKey}>
            {items.map((it, k) => {
              if (it === 'separator') return <div key={`s${k}`} role="separator" className="ui-menu-sep" />;
              const i = ++n;
              return (
                <div key={i} id={`${id}i${i}`} role="menuitem" tabIndex={-1} aria-disabled={it.disabled || undefined}
                  className={cx('ui-opt', i === active && 'is-active', it.disabled && 'is-disabled', it.tone === 'danger' && 'is-danger')}
                  onMouseMove={() => { if (enabled(i) && active !== i) setActive(i); }} onClick={() => run(i)}>
                  <span className="ui-opt-l">{it.label}{it.hint && <span className="ui-opt-h">{it.hint}</span>}</span>
                </div>
              );
            })}
          </div>
        </div>,
        document.body,
      )}
    </>
  );
}
