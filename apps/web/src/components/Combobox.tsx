/**
 * Combobox: searchable single select (APG combobox with list autocomplete). Static options filter locally; loadOptions fetches.
 *   <Field label="Vendor"><Combobox name="vendor" value={vendorId} onChange={(v) => setVendorId(v)}
 *     loadOptions={async (q, signal) => (await api.searchVendors(q, { signal })).map((v) => ({ value: v.id, label: v.name }))} /></Field>
 *   <Combobox aria-label="Country" options={countries} value={c} onChange={setC} />
 *   Keys: Down/Up move, Enter picks, Esc closes then clears. selectedLabel shows a value not in the current options.
 */
import { useCallback, useEffect, useId, useRef, useState, type KeyboardEvent } from 'react';
import { createPortal } from 'react-dom';
import { useField } from './Field';
import { useAnchored } from './floating';
import { IconCheck, IconChevron } from './icons';
import type { SelectOption } from './Select';
import { Spinner } from './Spinner';
import { cx, useOutside } from './util';

export interface ComboboxProps {
  value: string | null;
  onChange: (value: string | null, option: SelectOption | null) => void;
  options?: SelectOption[];
  loadOptions?: (query: string, signal: AbortSignal) => Promise<SelectOption[]>;
  selectedLabel?: string;
  placeholder?: string;
  emptyText?: string;
  name?: string;
  disabled?: boolean;
  invalid?: boolean;
  required?: boolean;
  id?: string;
  debounceMs?: number;
  className?: string;
  'aria-label'?: string;
}

export function Combobox(p: ComboboxProps) {
  const { value, onChange, options, loadOptions, placeholder = 'Search', emptyText = 'No matches', name, disabled, debounceMs = 200 } = p;
  const f = useField();
  const auto = useId();
  const id = p.id ?? f?.id ?? `${auto}i`;
  const listId = `${auto}l`;
  const optId = (i: number) => `${auto}o${i}`;
  const [sel, setSel] = useState<SelectOption | null>(null);
  const known = options?.find((o) => o.value === value) ?? (sel?.value === value ? sel : null);
  const label = known?.label ?? (value ? p.selectedLabel ?? value : '');
  const [text, setText] = useState(label);
  const [editing, setEditing] = useState(false);
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const [results, setResults] = useState<SelectOption[]>([]);
  const [loading, setLoading] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const fl = useAnchored(open, 'bottom-start', { matchWidth: true });
  const invalid = p.invalid ?? f?.invalid;
  const query = editing ? text : '';

  useEffect(() => { if (!editing) setText(label); }, [label, editing]);

  useEffect(() => {
    if (!open) return;
    if (!loadOptions) {
      const q = query.trim().toLowerCase();
      const r = (options ?? []).filter((o) => o.label.toLowerCase().includes(q));
      setResults(r);
      setActive((a) => (a >= r.length ? r.findIndex((o) => !o.disabled) : a));
      return;
    }
    const ctl = new AbortController();
    setLoading(true); setErr(null);
    const t = setTimeout(() => {
      loadOptions(query.trim(), ctl.signal).then(
        (r) => { if (!ctl.signal.aborted) { setResults(r); setActive(r.findIndex((o) => !o.disabled)); setLoading(false); } },
        (e: unknown) => { if (!ctl.signal.aborted) { setErr(e instanceof Error ? e.message : 'Could not load options'); setResults([]); setLoading(false); } },
      );
    }, debounceMs);
    return () => { clearTimeout(t); ctl.abort(); };
  }, [open, query, options, loadOptions, debounceMs]);

  const close = useCallback(() => { setOpen(false); setEditing(false); setActive(-1); }, []);
  useOutside(open, useCallback(() => [input.current, fl.refs.floating.current], [fl.refs.floating]), close);
  useEffect(() => { if (open && active >= 0) document.getElementById(optId(active))?.scrollIntoView?.({ block: 'nearest' }); });

  const choose = (o: SelectOption | undefined) => {
    if (!o || o.disabled) return;
    setSel(o);
    onChange(o.value, o);
    setText(o.label);
    close();
  };
  const move = (d: 1 | -1) => {
    if (!results.length) return;
    let i = active;
    for (let k = 0; k < results.length; k++) {
      i = (i + d + results.length) % results.length;
      if (!results[i]!.disabled) break;
    }
    setActive(i);
  };

  const onKey = (e: KeyboardEvent<HTMLInputElement>) => {
    switch (e.key) {
      case 'ArrowDown': e.preventDefault(); if (!open) { setOpen(true); setActive(results.findIndex((o) => !o.disabled)); } else move(1); return;
      case 'ArrowUp': e.preventDefault(); if (open) move(-1); return;
      case 'Enter': if (open && active >= 0) { e.preventDefault(); choose(results[active]); } return;
      case 'Escape':
        if (open) { e.preventDefault(); close(); setText(label); }
        else if (text) { e.preventDefault(); setText(''); setSel(null); onChange(null, null); }
        return;
      case 'Tab': close(); return;
    }
  };

  const showList = open && (loading || !!err || results.length > 0 || query !== '');
  return (
    <span className={cx('ui-combo', p.className)}>
      <input ref={(el) => { input.current = el; fl.refs.setReference(el); }} id={id} type="text" role="combobox"
        aria-autocomplete="list" aria-expanded={showList} aria-controls={showList ? listId : undefined}
        aria-activedescendant={showList && active >= 0 ? optId(active) : undefined}
        aria-label={p['aria-label']} aria-describedby={f?.describedBy} aria-invalid={invalid || undefined}
        required={(p.required ?? f?.required) || undefined} disabled={disabled} autoComplete="off" placeholder={placeholder}
        className={cx('ui-input', invalid && 'is-invalid')} value={text}
        onChange={(e) => { setText(e.target.value); setEditing(true); setOpen(true); setActive(-1); }}
        onClick={() => setOpen(true)} onKeyDown={onKey}
        onBlur={(e) => { if (!fl.refs.floating.current?.contains(e.relatedTarget as Node)) { if (open) close(); if (!text && value) onChange(null, null); else setText(label); } }} />
      <span className="ui-combo-ic" aria-hidden="true">{loading ? <Spinner size="sm" label="" /> : <IconChevron />}</span>
      {name && <input type="hidden" name={name} value={value ?? ''} />}
      <span className="ui-sr" role="status">{open && !loading ? (err ? err : `${results.length} ${results.length === 1 ? 'result' : 'results'}`) : ''}</span>
      {showList && createPortal(
        <div ref={fl.refs.setFloating} style={fl.floatingStyles} className="ui-pop">
          <div role="listbox" id={listId} aria-label={p['aria-label'] ?? 'Options'} aria-busy={loading || undefined}>
            {results.map((o, i) => (
              <div key={o.value} id={optId(i)} role="option" aria-selected={o.value === value} aria-disabled={o.disabled || undefined}
                className={cx('ui-opt', i === active && 'is-active', o.value === value && 'is-selected', o.disabled && 'is-disabled')}
                onMouseDown={(e) => e.preventDefault()} onMouseMove={() => { if (!o.disabled && i !== active) setActive(i); }} onClick={() => choose(o)}>
                <span className="ui-opt-l">{o.label}{o.hint && <span className="ui-opt-h">{o.hint}</span>}</span>
                {o.value === value && <IconCheck />}
              </div>
            ))}
            {loading && !results.length && <div className="ui-opt-note"><Spinner size="sm" label="" />Searching</div>}
            {err && <div className="ui-opt-note is-err">{err}</div>}
            {!loading && !err && !results.length && <div className="ui-opt-note">{emptyText}</div>}
          </div>
        </div>,
        document.body,
      )}
    </span>
  );
}
