/**
 * Button and IconButton.
 *   <Button variant="primary" onClick={save} loading={saving}>Save</Button>
 *   <Button variant="danger" size="sm" icon={<IconClose />}>Remove</Button>
 *   Links that look like buttons: <Link to="/app/runs" className="ui-btn ui-btn-secondary ui-btn-md">Runs</Link>
 *   <IconButton label="Close" onClick={close}><IconClose /></IconButton>   // label is required (aria-label + tooltip title)
 */
import { forwardRef, type ButtonHTMLAttributes, type ReactNode } from 'react';
import { Spinner } from './Spinner';
import { cx } from './util';

export type ButtonVariant = 'primary' | 'secondary' | 'ghost' | 'danger' | 'cobalt';
export type ButtonSize = 'sm' | 'md' | 'lg';

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  size?: ButtonSize;
  loading?: boolean;
  icon?: ReactNode;
  iconEnd?: ReactNode;
  block?: boolean;
}

export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  { variant = 'secondary', size = 'md', loading = false, icon, iconEnd, block, className, children, disabled, type = 'button', onClick, ...rest },
  ref,
) {
  return (
    <button
      ref={ref}
      type={type}
      className={cx('ui-btn', `ui-btn-${variant}`, `ui-btn-${size}`, block && 'ui-btn-block', loading && 'is-loading', className)}
      disabled={disabled}
      aria-busy={loading || undefined}
      aria-disabled={loading || undefined}
      onClick={loading ? (e) => e.preventDefault() : onClick}
      {...rest}
    >
      {loading ? <Spinner size="sm" label="" /> : icon && <span className="ui-btn-ic">{icon}</span>}
      {children !== undefined && <span className="ui-btn-tx">{children}</span>}
      {iconEnd && <span className="ui-btn-ic">{iconEnd}</span>}
    </button>
  );
});

export interface IconButtonProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'aria-label'> {
  label: string;
  variant?: ButtonVariant;
  size?: ButtonSize;
  loading?: boolean;
}

export const IconButton = forwardRef<HTMLButtonElement, IconButtonProps>(function IconButton(
  { label, variant = 'ghost', size = 'md', loading, className, children, type = 'button', title, ...rest },
  ref,
) {
  return (
    <button ref={ref} type={type} aria-label={label} title={title ?? label} aria-busy={loading || undefined}
      className={cx('ui-btn', 'ui-ibtn', `ui-btn-${variant}`, `ui-btn-${size}`, className)} {...rest}>
      {loading ? <Spinner size="sm" label="" /> : children}
    </button>
  );
});
