/**
 * Checkbox: native input (works in forms), square cobalt box. Supports indeterminate.
 *   <Checkbox checked={on} onChange={(e) => setOn(e.target.checked)}>Email me when a run is ready</Checkbox>
 *   <Checkbox hint="Applies to new runs only" name="strict" defaultChecked>Strict mode</Checkbox>
 *   <Checkbox aria-label="Select row" indeterminate={some} checked={all} onChange={...} />
 */
import { forwardRef, useEffect, useId, useImperativeHandle, useRef, type InputHTMLAttributes, type ReactNode } from 'react';
import { cx } from './util';

export interface CheckboxProps extends Omit<InputHTMLAttributes<HTMLInputElement>, 'type'> {
  children?: ReactNode; hint?: ReactNode; indeterminate?: boolean; invalid?: boolean;
}

export const Checkbox = forwardRef<HTMLInputElement, CheckboxProps>(function Checkbox({ children, hint, indeterminate = false, invalid, className, id: idProp, ...rest }, ref) {
  const inner = useRef<HTMLInputElement>(null);
  useImperativeHandle(ref, () => inner.current!);
  useEffect(() => { if (inner.current) inner.current.indeterminate = indeterminate; }, [indeterminate]);
  const auto = useId();
  const id = idProp ?? auto;
  return (
    <label className={cx('ui-check', !children && 'is-bare', rest.disabled && 'is-disabled', className)} htmlFor={id}>
      <input ref={inner} id={id} type="checkbox" className={cx('ui-box', invalid && 'is-invalid')} aria-invalid={invalid || undefined}
        aria-describedby={hint ? `${id}h` : undefined} {...rest} />
      {children && <span className="ui-check-l">{children}{hint && <span className="ui-check-h" id={`${id}h`}>{hint}</span>}</span>}
    </label>
  );
});
