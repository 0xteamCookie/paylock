/**
 * Field wraps one control with label, hint, error and required mark, and wires ids and aria for it.
 *   <Field label="Vendor name" hint="As on the invoice" error={errors.name} required>
 *     <Input value={name} onChange={(e) => setName(e.target.value)} />
 *   </Field>
 *   Works with Input, Textarea, Select and Combobox. Checkbox, Switch and RadioGroup carry their own labels.
 */
import { createContext, useContext, useId, type ReactNode } from 'react';
import { cx } from './util';

export interface FieldCtx { id: string; labelId: string; describedBy?: string; invalid: boolean; required: boolean }
const Ctx = createContext<FieldCtx | null>(null);
export const useField = () => useContext(Ctx);

export function Field({ label, hint, error, required = false, children, className, id: idProp }: {
  label: ReactNode; hint?: ReactNode; error?: ReactNode; required?: boolean; children: ReactNode; className?: string; id?: string;
}) {
  const auto = useId();
  const id = idProp ?? `${auto}c`;
  const hintId = hint ? `${auto}h` : undefined;
  const errId = error ? `${auto}e` : undefined;
  const describedBy = [errId, hintId].filter(Boolean).join(' ') || undefined;
  const ctx: FieldCtx = { id, labelId: `${auto}l`, describedBy, invalid: !!error, required };
  return (
    <div className={cx('ui-field', !!error && 'is-invalid', className)}>
      <label className="ui-label" id={ctx.labelId} htmlFor={id}>
        {label}{required && <span className="ui-req" aria-hidden="true">*</span>}
      </label>
      <Ctx.Provider value={ctx}>{children}</Ctx.Provider>
      {error && <p className="ui-err" id={errId}>{error}</p>}
      {hint && <p className="ui-hint" id={hintId}>{hint}</p>}
    </div>
  );
}
