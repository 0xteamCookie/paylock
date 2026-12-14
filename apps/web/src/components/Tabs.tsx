/**
 * Tabs (APG, automatic activation): arrows, Home/End move and select; only the active panel renders.
 *   <Tabs label="Run sections" urlParam="tab" tabs={[
 *     { id: 'decisions', label: 'Decisions', count: 12, panel: <Decisions /> },
 *     { id: 'session', label: 'Session', panel: <Session /> },
 *   ]} />
 *   Controlled: value + onChange. urlParam keeps the active tab in ?tab= so it can be linked.
 */
import { useId, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { useUrlState } from './useUrlState';
import { cx } from './util';

export interface TabDef { id: string; label: ReactNode; count?: number; panel: ReactNode; disabled?: boolean }

export function Tabs({ tabs, label, value, defaultValue, onChange, urlParam, className }: {
  tabs: TabDef[]; label: string; value?: string; defaultValue?: string; onChange?: (id: string) => void; urlParam?: string; className?: string;
}) {
  const auto = useId();
  const [url, setUrl] = useUrlState(urlParam ?? '__none');
  const [inner, setInner] = useState(defaultValue ?? tabs[0]?.id);
  const raw = value ?? (urlParam ? url ?? defaultValue ?? tabs[0]?.id : inner);
  const cur = tabs.find((t) => t.id === raw && !t.disabled) ?? tabs.find((t) => !t.disabled);
  const refs = useRef<(HTMLButtonElement | null)[]>([]);

  const select = (id: string) => {
    if (value === undefined) { if (urlParam) setUrl(id === tabs[0]?.id && !defaultValue ? null : id); else setInner(id); }
    onChange?.(id);
  };
  const onKey = (e: KeyboardEvent, i: number) => {
    const live = tabs.map((t, k) => (t.disabled ? -1 : k)).filter((k) => k >= 0);
    const at = live.indexOf(i);
    let to: number | undefined;
    if (e.key === 'ArrowRight') to = live[(at + 1) % live.length];
    else if (e.key === 'ArrowLeft') to = live[(at - 1 + live.length) % live.length];
    else if (e.key === 'Home') to = live[0];
    else if (e.key === 'End') to = live[live.length - 1];
    if (to === undefined) return;
    e.preventDefault();
    refs.current[to]?.focus();
    select(tabs[to]!.id);
  };

  return (
    <div className={cx('ui-tabs', className)}>
      <div role="tablist" aria-label={label} className="ui-tablist">
        {tabs.map((t, i) => {
          const on = t.id === cur?.id;
          return (
            <button key={t.id} ref={(el) => { refs.current[i] = el; }} type="button" role="tab" id={`${auto}t${t.id}`}
              aria-selected={on} aria-controls={`${auto}p${t.id}`} tabIndex={on ? 0 : -1} disabled={t.disabled}
              onClick={() => select(t.id)} onKeyDown={(e) => onKey(e, i)}>
              {t.label}{t.count !== undefined && <span className="ui-tab-n">{t.count}</span>}
            </button>
          );
        })}
      </div>
      {cur && <div role="tabpanel" id={`${auto}p${cur.id}`} aria-labelledby={`${auto}t${cur.id}`} tabIndex={0} className="ui-tabpanel">{cur.panel}</div>}
    </div>
  );
}
