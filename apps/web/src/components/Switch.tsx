/**
 * Switch: native checkbox with role="switch", so it submits with forms. Use for settings that apply at once.
 *   <Switch checked={auto} onChange={(e) => setAuto(e.target.checked)}>Auto-approve under limit</Switch>
 *   <Switch name="notify" defaultChecked hint="Sends one email per run">Email alerts</Switch>
 */
import { forwardRef, useId, type InputHTMLAttributes, type ReactNode } from 'react';
import { cx } from './util';

export interface SwitchProps extends Omit<InputHTMLAttributes<HTMLInputElement>, 'type' | 'role'> { children?: ReactNode; hint?: ReactNode }

export const Switch = forwardRef<HTMLInputElement, SwitchProps>(function Switch({ children, hint, className, id: idProp, ...rest }, ref) {
  const auto = useId();
  const id = idProp ?? auto;
  return (
    <label className={cx('ui-check', 'ui-switch', rest.disabled && 'is-disabled', className)} htmlFor={id}>
      <input ref={ref} id={id} type="checkbox" role="switch" className="ui-sw" aria-describedby={hint ? `${id}h` : undefined} {...rest} />
      {children && <span className="ui-check-l">{children}{hint && <span className="ui-check-h" id={`${id}h`}>{hint}</span>}</span>}
    </label>
  );
});
