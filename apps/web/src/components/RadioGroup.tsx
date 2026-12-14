/**
 * RadioGroup: native radios in a labelled radiogroup (arrow keys move and select, as browsers do).
 *   <RadioGroup label="Currency" name="ccy" value={ccy} onChange={setCcy}
 *     options={[{ value: 'GBP', label: 'GBP' }, { value: 'EUR', label: 'EUR', disabled: true }]} />
 *   layout="segmented" gives the black segmented bar; "list" (default) stacks square radios with hints.
 */
import { useId, type ReactNode } from 'react';
import { cx } from './util';

export interface RadioOption<T extends string = string> { value: T; label: ReactNode; hint?: ReactNode; disabled?: boolean }

export function RadioGroup<T extends string>({ label, name, options, value, defaultValue, onChange, layout = 'list', error, hint, required, disabled, className }: {
  label: ReactNode; name: string; options: RadioOption<T>[]; value?: T; defaultValue?: T; onChange?: (v: T) => void;
  layout?: 'list' | 'segmented'; error?: ReactNode; hint?: ReactNode; required?: boolean; disabled?: boolean; className?: string;
}) {
  const id = useId();
  const describedBy = [error && `${id}e`, hint && `${id}h`].filter(Boolean).join(' ') || undefined;
  return (
    <div className={cx('ui-field', !!error && 'is-invalid', className)}>
      <span className="ui-label" id={`${id}l`}>{label}{required && <span className="ui-req" aria-hidden="true">*</span>}</span>
      <div role="radiogroup" aria-labelledby={`${id}l`} aria-describedby={describedBy} aria-required={required || undefined} aria-invalid={!!error || undefined}
        className={cx('ui-radios', `is-${layout}`)}>
        {options.map((o) => (
          <label key={o.value} className={cx('ui-radio', (disabled || o.disabled) && 'is-disabled')}>
            <input type="radio" name={name} value={o.value} disabled={disabled || o.disabled} required={required}
              {...(value !== undefined ? { checked: value === o.value } : { defaultChecked: defaultValue === o.value })}
              onChange={() => onChange?.(o.value)} />
            <span className="ui-check-l">{o.label}{o.hint && layout === 'list' && <span className="ui-check-h">{o.hint}</span>}</span>
          </label>
        ))}
      </div>
      {error && <p className="ui-err" id={`${id}e`}>{error}</p>}
      {hint && <p className="ui-hint" id={`${id}h`}>{hint}</p>}
    </div>
  );
}
