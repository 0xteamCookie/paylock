/**
 * DateField: themed date input. Type YYYY-MM-DD or pick from a calendar popover. The value is always a YYYY-MM-DD string ('' when empty).
 *   <Field label="From"><DateField value={from} max={to} onChange={setFrom} /></Field>
 *   <DateField aria-label="To date" value={to} min={from} onChange={setTo} size="sm" />
 *   Input: Alt+Down or the calendar button opens. Calendar: arrows move a day or week, Home/End the week, PageUp/Down the month
 *   (Shift: the year), Enter or Space picks, Esc closes and returns focus. Days outside min/max are disabled.
 */
import { useCallback, useEffect, useId, useMemo, useRef, useState, type ChangeEvent, type KeyboardEvent } from 'react';
import { createPortal } from 'react-dom';
import { useField } from './Field';
import { useAnchored } from './floating';
import { IconCalendar, IconLeft, IconRight } from './icons';
import { addDays, addMonths, clampISO, isISO, longLabel, monthGrid, monthLabel, parseISO, todayISO, weekday } from './dateMath';
import { cx, useOutside } from './util';

export interface DateFieldProps {
  value: string | null | undefined;
  onChange: (value: string) => void;
  min?: string;
  max?: string;
  name?: string;
  id?: string;
  placeholder?: string;
  disabled?: boolean;
  required?: boolean;
  invalid?: boolean;
  size?: 'sm' | 'md';
  className?: string;
  'aria-label'?: string;
  'aria-labelledby'?: string;
}

const DOW = ['Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa', 'Su'];
const DOW_LONG = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];

export function DateField(p: DateFieldProps) {
  const { min, max, disabled, size = 'md', onChange } = p;
  const f = useField();
  const auto = useId();
  const id = p.id ?? f?.id ?? `${auto}i`;
  const calId = `${auto}c`;
  const value = p.value ?? '';
  const [draft, setDraft] = useState(value);
  const [open, setOpen] = useState(false);
  const [cursor, setCursor] = useState('');
  const input = useRef<HTMLInputElement>(null);
  const btn = useRef<HTMLButtonElement>(null);
  const wrap = useRef<HTMLDivElement>(null);
  const grid = useRef<HTMLTableElement>(null);
  const fl = useAnchored(open, 'bottom-start');
  const today = todayISO();
  const invalid = p.invalid ?? f?.invalid;

  useEffect(() => { setDraft(value); }, [value]);

  const inRange = useCallback((s: string) => (!min || s >= min) && (!max || s <= max), [min, max]);
  const ok = (s: string) => isISO(s) && inRange(s);
  const badDraft = draft !== '' && !ok(draft);

  const close = useCallback(() => setOpen(false), []);
  const show = () => {
    if (disabled) return;
    setCursor(clampISO(ok(value) ? value : today, min, max));
    setOpen(true);
  };
  const pick = (s: string) => { if (!inRange(s)) return; onChange(s); setDraft(s); setOpen(false); input.current?.focus(); };

  useOutside(open, useCallback(() => [wrap.current, fl.refs.floating.current], [fl.refs.floating]), close);
  const refocus = useRef(false);
  useEffect(() => {
    if (open) refocus.current = true;
  }, [open]);
  useEffect(() => {
    if (open && refocus.current) { refocus.current = false; grid.current?.querySelector<HTMLElement>('[tabindex="0"]')?.focus({ preventScroll: true }); }
  }, [open, cursor]);

  const onInput = (e: ChangeEvent<HTMLInputElement>) => {
    const v = e.target.value.trim();
    setDraft(v);
    if (v === '') onChange('');
    else if (ok(v)) onChange(v);
  };
  const onInputBlur = () => { if (badDraft) setDraft(value); };
  const onInputKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'ArrowDown' && e.altKey) { e.preventDefault(); show(); }
    else if (e.key === 'Escape' && open) { e.preventDefault(); close(); }
  };

  const move = (to: string) => setCursor(clampISO(to, min, max));
  const onGridKey = (e: KeyboardEvent<HTMLTableElement>) => {
    const k = e.key;
    const big = e.shiftKey;
    const next: Record<string, string> = {
      ArrowLeft: addDays(cursor, -1), ArrowRight: addDays(cursor, 1), ArrowUp: addDays(cursor, -7), ArrowDown: addDays(cursor, 7),
      Home: addDays(cursor, -weekday(cursor)), End: addDays(cursor, 6 - weekday(cursor)),
      PageUp: addMonths(cursor, big ? -12 : -1), PageDown: addMonths(cursor, big ? 12 : 1),
    };
    if (k in next) { e.preventDefault(); refocus.current = true; move(next[k]!); return; }
    if (k === 'Enter' || k === ' ') { e.preventDefault(); pick(cursor); }
  };
  const onPopKey = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); input.current?.focus(); }
    else if (e.key === 'Tab') { e.preventDefault(); close(); (e.shiftKey ? input.current : btn.current)?.focus(); }
  };

  const weeks = useMemo(() => (open ? monthGrid(cursor) : []), [open, cursor]);
  const cm = parseISO(cursor)?.m;
  const firstOfMonth = cursor.slice(0, 8) + '01';
  const prevOk = open && (!min || addDays(firstOfMonth, -1) >= min);
  const nextOk = open && (!max || addMonths(firstOfMonth, 1) <= max);
  const labelledBy = p['aria-labelledby'] ?? (f && !p['aria-label'] ? `${f.labelId} ${id}` : undefined);

  return (
    <div ref={(el) => { wrap.current = el; fl.refs.setReference(el); }} className={cx('ui-date', `ui-date-${size}`, p.className)}>
      <input ref={input} id={id} type="text" inputMode="numeric" autoComplete="off" spellCheck={false} maxLength={10}
        className={cx('ui-input', 'ui-date-in', (invalid || badDraft) && 'is-invalid')}
        placeholder={p.placeholder ?? 'YYYY-MM-DD'} value={draft} disabled={disabled} required={(p.required ?? f?.required) || undefined}
        aria-label={p['aria-label']} aria-labelledby={labelledBy} aria-describedby={f?.describedBy} aria-invalid={(invalid || badDraft) || undefined}
        onChange={onInput} onBlur={onInputBlur} onKeyDown={onInputKey} />
      <button ref={btn} type="button" className="ui-date-btn" disabled={disabled} aria-haspopup="dialog" aria-expanded={open} aria-controls={open ? calId : undefined}
        aria-label={`${p['aria-label'] ?? 'Date'}: open calendar${ok(value) ? `, ${longLabel(value)} selected` : ''}`}
        onClick={() => (open ? close() : show())}>
        <IconCalendar />
      </button>
      {p.name && <input type="hidden" name={p.name} value={value} />}
      {open && createPortal(
        <div ref={fl.refs.setFloating} style={fl.floatingStyles} className="ui-pop ui-cal" id={calId} role="dialog" aria-label={`Choose date, ${monthLabel(cursor)}`} onKeyDown={onPopKey}>
          <div className="ui-cal-h">
            <button type="button" className="ui-cal-nav" aria-label="Previous month" disabled={!prevOk} onClick={() => move(addMonths(cursor, -1))}><IconLeft /></button>
            <div className="ui-cal-t" aria-live="polite">{monthLabel(cursor)}</div>
            <button type="button" className="ui-cal-nav" aria-label="Next month" disabled={!nextOk} onClick={() => move(addMonths(cursor, 1))}><IconRight /></button>
          </div>
          <table ref={grid} className="ui-cal-g" role="grid" aria-label={monthLabel(cursor)} onKeyDown={onGridKey}>
            <thead><tr>{DOW.map((d, i) => <th key={d} scope="col" abbr={DOW_LONG[i]}>{d}</th>)}</tr></thead>
            <tbody>
              {weeks.map((w) => (
                <tr key={w[0]}>
                  {w.map((s) => {
                    const off = !inRange(s);
                    const sel = s === value;
                    const cur = s === cursor;
                    return (
                      <td key={s} role="gridcell" aria-selected={sel} aria-disabled={off || undefined}>
                        <button type="button" tabIndex={cur ? 0 : -1} disabled={off} aria-label={longLabel(s)} aria-current={s === today ? 'date' : undefined}
                          className={cx('ui-cal-d', parseISO(s)!.m !== cm && 'is-out', sel && 'is-sel', s === today && 'is-today')}
                          onClick={() => pick(s)}>{parseISO(s)!.d}</button>
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
          <div className="ui-cal-f">
            <button type="button" className="ui-cal-act" disabled={!inRange(today)} onClick={() => pick(today)}>Today</button>
            <button type="button" className="ui-cal-act" disabled={!value} onClick={() => { onChange(''); setDraft(''); setOpen(false); input.current?.focus(); }}>Clear</button>
          </div>
        </div>,
        document.body,
      )}
    </div>
  );
}
