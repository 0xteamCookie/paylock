/**
 * Select: themed single-select listbox (APG select-only combobox). Submits through a hidden input when given a name.
 *   <Field label="Currency"><Select name="ccy" value={ccy} onChange={setCcy} placeholder="Choose a currency"
 *     options={[{ value: 'GBP', label: 'Pound' }, { label: 'Euro area', options: [{ value: 'EUR', label: 'Euro' }] }]} /></Field>
 *   Keys: arrows, Home/End, PageUp/Down, Enter/Space, Esc, Tab, and typeahead. Options can be disabled.
 *   Without a Field pass aria-label. invalid shows the error state (a Field error sets it too).
 */
import { useCallback, useEffect, useId, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { useField } from './Field';
import { useAnchored } from './floating';
import { IconCheck, IconChevron } from './icons';
import { cx, useOutside, useTypeahead } from './util';

export interface SelectOption<V extends string = string> { value: V; label: string; disabled?: boolean; hint?: ReactNode }
export interface SelectGroup<V extends string = string> { label: string; options: SelectOption<V>[] }
export type SelectItems<V extends string = string> = (SelectOption<V> | SelectGroup<V>)[];

export const isGroup = <V extends string>(x: SelectOption<V> | SelectGroup<V>): x is SelectGroup<V> => 'options' in x;

export interface SelectProps<V extends string> {
  options: SelectItems<V>;
  value?: V | null;
  defaultValue?: V;
  onChange?: (value: V, option: SelectOption<V>) => void;
  placeholder?: string;
  name?: string;
  required?: boolean;
  disabled?: boolean;
  invalid?: boolean;
  id?: string;
  size?: 'sm' | 'md';
  block?: boolean;
  className?: string;
  'aria-label'?: string;
  'aria-labelledby'?: string;
}

export function Select<V extends string>(p: SelectProps<V>) {
  const { options, placeholder = 'Choose', name, disabled, size = 'md', block, className } = p;
  const f = useField();
  const auto = useId();
  const id = p.id ?? f?.id ?? `${auto}b`;
  const listId = `${auto}l`;
  const optId = (i: number) => `${auto}o${i}`;
  const flat = useMemo(() => options.flatMap((o) => (isGroup(o) ? o.options : [o])), [options]);
  const [inner, setInner] = useState<V | null>(p.defaultValue ?? null);
  const value = p.value !== undefined ? p.value : inner;
  const selIdx = flat.findIndex((o) => o.value === value);
  const selected = flat[selIdx];
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const btn = useRef<HTMLButtonElement>(null);
  const type = useTypeahead();
  const fl = useAnchored(open, 'bottom-start', { matchWidth: true });
  const invalid = p.invalid ?? f?.invalid;

  const enabled = (i: number) => !!flat[i] && !flat[i]!.disabled;
  const first = () => flat.findIndex((o) => !o.disabled);
  const last = () => { for (let i = flat.length - 1; i >= 0; i--) if (enabled(i)) return i; return -1; };
  const step = (from: number, d: number, n = 1) => {
    let i = from, best = from;
    for (let k = 0; k < n; k++) {
      let j = i + d;
      while (j >= 0 && j < flat.length && !enabled(j)) j += d;
      if (j < 0 || j >= flat.length) break;
      i = best = j;
    }
    return best;
  };

  const show = (i: number) => { setOpen(true); setActive(i); };
  const close = useCallback(() => setOpen(false), []);
  const choose = (i: number) => {
    const o = flat[i];
    if (!o || o.disabled) return;
    if (p.value === undefined) setInner(o.value);
    if (o.value !== value) p.onChange?.(o.value, o);
  };

  useOutside(open, useCallback(() => [btn.current, fl.refs.floating.current], [fl.refs.floating]), close);
  useEffect(() => { if (open && active >= 0) document.getElementById(optId(active))?.scrollIntoView?.({ block: 'nearest' }); });

  const onKey = (e: KeyboardEvent<HTMLButtonElement>) => {
    const k = e.key;
    const cur = selIdx >= 0 ? selIdx : first();
    if (!open) {
      if (['ArrowDown', 'ArrowUp', 'Enter', ' '].includes(k)) { e.preventDefault(); show(cur); }
      else if (k === 'Home') { e.preventDefault(); show(first()); }
      else if (k === 'End') { e.preventDefault(); show(last()); }
      else if (k.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) {
        const i = type(k, flat.map((o) => o.label), cur, enabled);
        show(i >= 0 ? i : cur);
      }
      return;
    }
    switch (k) {
      case 'ArrowDown': e.preventDefault(); if (e.altKey) break; setActive(step(active, 1)); return;
      case 'ArrowUp': e.preventDefault(); if (e.altKey) { choose(active); close(); return; } setActive(step(active, -1)); return;
      case 'PageDown': e.preventDefault(); setActive(step(active, 1, 10)); return;
      case 'PageUp': e.preventDefault(); setActive(step(active, -1, 10)); return;
      case 'Home': e.preventDefault(); setActive(first()); return;
      case 'End': e.preventDefault(); setActive(last()); return;
      case 'Enter': case ' ': e.preventDefault(); choose(active); close(); return;
      case 'Escape': e.preventDefault(); close(); return;
      case 'Tab': choose(active); close(); return;
    }
    if (k.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) {
      const i = type(k, flat.map((o) => o.label), active, enabled);
      if (i >= 0) setActive(i);
    }
  };

  let n = -1;
  const renderOpt = (o: SelectOption<V>) => {
    const i = ++n;
    const sel = i === selIdx;
    return (
      <div key={o.value} id={optId(i)} role="option" aria-selected={sel} aria-disabled={o.disabled || undefined}
        className={cx('ui-opt', i === active && 'is-active', sel && 'is-selected', o.disabled && 'is-disabled')}
        onMouseDown={(e) => e.preventDefault()} onMouseMove={() => { if (!o.disabled && active !== i) setActive(i); }}
        onClick={() => { if (o.disabled) return; choose(i); close(); btn.current?.focus(); }}>
        <span className="ui-opt-l">{o.label}{o.hint && <span className="ui-opt-h">{o.hint}</span>}</span>
        {sel && <IconCheck />}
      </div>
    );
  };

  const labelledBy = p['aria-labelledby'] ?? (f && !p['aria-label'] ? `${f.labelId} ${id}` : undefined);
  return (
    <>
      <button ref={(el) => { btn.current = el; fl.refs.setReference(el); }} id={id} type="button" role="combobox"
        aria-haspopup="listbox" aria-expanded={open} aria-controls={open ? listId : undefined}
        aria-activedescendant={open && active >= 0 ? optId(active) : undefined}
        aria-label={p['aria-label']} aria-labelledby={labelledBy} aria-describedby={f?.describedBy}
        aria-invalid={invalid || undefined} aria-required={(p.required ?? f?.required) || undefined} disabled={disabled}
        className={cx('ui-input', 'ui-sel', `ui-sel-${size}`, block && 'ui-sel-block', invalid && 'is-invalid', open && 'is-open', className)}
        onClick={() => (open ? close() : show(selIdx >= 0 ? selIdx : first()))} onKeyDown={onKey}>
        <span className={cx('ui-sel-v', !selected && 'is-ph')}>{selected ? selected.label : placeholder}</span>
        <IconChevron />
      </button>
      {name && <input type="hidden" name={name} value={value ?? ''} />}
      {open && createPortal(
        <div ref={fl.refs.setFloating} style={fl.floatingStyles} className="ui-pop">
          <div role="listbox" id={listId} aria-labelledby={labelledBy} aria-label={p['aria-label']} tabIndex={-1}>
            {options.map((o, gi) => isGroup(o)
              ? <div key={`g${gi}`} role="group" aria-labelledby={`${auto}g${gi}`} className="ui-optg">
                  <div id={`${auto}g${gi}`} role="presentation" className="ui-optg-l">{o.label}</div>
                  {o.options.map(renderOpt)}
                </div>
              : renderOpt(o))}
          </div>
        </div>,
        document.body,
      )}
    </>
  );
}
