// The one button. Every clickable control that looks like a button renders through this, so its look lives in a single
// place (.ui-btn in base.css). Calm, Cursor-style: 6 px radius, 13 px medium text, no shadows, no bright fills.
import type { ButtonHTMLAttributes, ReactNode, Ref } from 'react';
import { LoaderCircle, type LucideIcon } from 'lucide-react';

export type ButtonVariant = 'primary' | 'secondary' | 'ghost' | 'danger' | 'link';
export type ButtonSize = 'sm' | 'md' | 'icon';

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  readonly variant?: ButtonVariant;
  readonly size?: ButtonSize;
  /** Optional leading Lucide icon, drawn at 14 px. For size="icon" pass the icon here or as children. */
  readonly icon?: LucideIcon;
  /** Optional trailing keyboard hint (e.g. "Enter"), shown as a muted kbd pill. Text comes from the catalogue. */
  readonly kbd?: string;
  /** Shows a small spinner in place of the icon and disables the button; the width stays the same. */
  readonly loading?: boolean;
  readonly ref?: Ref<HTMLButtonElement>;
  readonly children?: ReactNode;
}

export function Button({
  variant = 'secondary', size = 'md', icon: IconCmp, kbd, loading = false, disabled, className, type = 'button', children, ref, ...rest
}: ButtonProps) {
  const cls = `ui-btn ui-btn--${variant} ui-btn--${size}${loading ? ' is-loading' : ''}${className ? ` ${className}` : ''}`;
  const lead = loading
    ? <LoaderCircle className="ui-btn-icon ui-btn-spin" size={14} aria-hidden="true" focusable="false" data-testid="button-spinner" />
    : IconCmp ? <IconCmp className="ui-btn-icon" size={14} aria-hidden="true" focusable="false" /> : null;
  // An icon-only button that is loading swaps its content for the spinner; others keep their label so width holds.
  const body = size === 'icon' && loading ? null : children;
  return (
    <button
      {...rest}
      ref={ref}
      type={type}
      className={cls}
      disabled={disabled || loading}
      aria-busy={loading || undefined}
      data-variant={variant}
      data-size={size}
    >
      {lead}
      {body}
      {kbd ? <kbd className="ui-btn-kbd">{kbd}</kbd> : null}
    </button>
  );
}
