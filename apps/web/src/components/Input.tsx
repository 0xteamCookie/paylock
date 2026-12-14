/**
 * Input and Textarea, styled square. Inside a Field they pick up id, aria-describedby, aria-invalid and required.
 *   <Field label="Email"><Input type="email" name="email" /></Field>
 *   <Input aria-label="Search" invalid placeholder="Search vendors" />
 *   <Textarea rows={4} />
 */
import { forwardRef, type InputHTMLAttributes, type TextareaHTMLAttributes } from 'react';
import { useField } from './Field';
import { cx } from './util';

export interface InputProps extends InputHTMLAttributes<HTMLInputElement> { invalid?: boolean }

export const Input = forwardRef<HTMLInputElement, InputProps>(function Input({ invalid, className, ...rest }, ref) {
  const f = useField();
  const bad = invalid ?? f?.invalid;
  return (
    <input ref={ref} id={f?.id} aria-describedby={f?.describedBy} required={f?.required || undefined} aria-invalid={bad || undefined}
      className={cx('ui-input', bad && 'is-invalid', className)} {...rest} />
  );
});

export interface TextareaProps extends TextareaHTMLAttributes<HTMLTextAreaElement> { invalid?: boolean }

export const Textarea = forwardRef<HTMLTextAreaElement, TextareaProps>(function Textarea({ invalid, className, rows = 4, ...rest }, ref) {
  const f = useField();
  const bad = invalid ?? f?.invalid;
  return (
    <textarea ref={ref} rows={rows} id={f?.id} aria-describedby={f?.describedBy} required={f?.required || undefined} aria-invalid={bad || undefined}
      className={cx('ui-input', 'ui-textarea', bad && 'is-invalid', className)} {...rest} />
  );
});
