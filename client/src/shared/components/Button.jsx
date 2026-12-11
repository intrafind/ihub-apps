// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useEffect } from 'react';
// Heroicons directly, not ./Icon: Icon pulls in the runtime base path, which
// every dialog that renders a Button (ConfirmDialog, Modal footers) would then
// depend on.
import { ArrowPathIcon } from '@heroicons/react/24/outline';
import { IS_DEV_BUILD } from '../utils/isDevBuild';

/**
 * Classes every variant shares: layout, a 1px border (transparent unless the
 * variant colours it, so every variant has the same box), the radius token,
 * the focus ring and the disabled look. The ring is the Classic one: 2px in
 * `--if-focus`, offset by 2px in the surface colour, so it never sits
 * directly on a primary fill. `aria-disabled` gets the same look as
 * `disabled`, for buttons that stay focusable while they cannot act.
 */
export const BUTTON_BASE_CLASS =
  'inline-flex items-center justify-center gap-2 border border-transparent rounded-control text-sm font-medium transition-colors ' +
  'focus:outline-hidden focus-visible:ring-2 focus-visible:ring-offset-2 focus-visible:ring-offset-surface ' +
  'disabled:opacity-50 disabled:cursor-not-allowed aria-disabled:opacity-50 aria-disabled:cursor-not-allowed';

/**
 * Colours per variant, all from semantic tokens (docs/design-tokens.md), so a
 * customer theme or a new look reaches every button without a code change.
 */
export const BUTTON_VARIANT_CLASSES = {
  primary:
    'bg-primary text-on-primary hover:bg-primary-hover active:bg-primary-pressed focus-visible:ring-focus',
  secondary:
    'border-button-secondary-border bg-button-secondary text-button-secondary-fg ' +
    'hover:bg-button-secondary-hover active:bg-button-secondary-hover focus-visible:ring-focus',
  ghost:
    'bg-transparent text-fg-muted hover:bg-subtle hover:text-fg active:bg-subtle-strong focus-visible:ring-focus',
  danger:
    'bg-danger-fill text-white hover:bg-danger-fill-hover active:bg-danger-fill-hover focus-visible:ring-danger'
};

/**
 * Sizes. `md` is at least 36px high; with its padding and the 1px border a
 * one-line label makes it 38px, the height of the shared dialogs' buttons
 * before `Button`. `min-h-*` instead of a fixed height lets a long label wrap
 * at large text sizes (WCAG 1.4.4) instead of being clipped. `icon` is a
 * 36px square for a button that shows only an icon.
 */
export const BUTTON_SIZE_CLASSES = {
  sm: 'min-h-8 px-3 py-1 text-sm',
  md: 'min-h-9 px-4 py-2 text-sm',
  icon: 'h-9 w-9 shrink-0 p-0'
};

/**
 * Builds the class string of a button. Exported for the rare element that
 * cannot render `<Button>` itself (for example a `<label>` that opens a file
 * picker) but must look like one.
 *
 * @param {Object} [options]
 * @param {'primary'|'secondary'|'ghost'|'danger'} [options.variant='primary']
 * @param {'sm'|'md'|'icon'} [options.size='md']
 * @param {string} [options.className] - Extra classes (layout such as `w-full`, not colours)
 * @returns {string} The class string
 * @example
 * buttonClassName({ variant: 'secondary', size: 'sm' });
 */
export function buttonClassName({ variant = 'primary', size = 'md', className = '' } = {}) {
  const variantClass = BUTTON_VARIANT_CLASSES[variant] || BUTTON_VARIANT_CLASSES.primary;
  const sizeClass = BUTTON_SIZE_CLASSES[size] || BUTTON_SIZE_CLASSES.md;
  return [BUTTON_BASE_CLASS, variantClass, sizeClass, className].filter(Boolean).join(' ');
}

/**
 * The shared button of the client. Use it for every new button instead of
 * hand-written colour classes.
 *
 * States:
 * - hover and pressed (`:active`) colours per variant;
 * - focus-visible: a 2px outline in `--if-focus` with a 2px offset;
 * - `disabled`: sets both `disabled` and `aria-disabled` on a `<button>`; on
 *   any other element only `aria-disabled`, and clicks are swallowed;
 * - `loading`: `aria-busy`, `aria-disabled`, a spinner before the label, and
 *   clicks are swallowed. The button stays focusable and its label stays, so a
 *   screen reader still hears what is running.
 *
 * An `icon` button has no visible text, so it needs an `aria-label` (or
 * `aria-labelledby`); outside production builds a missing one logs a warning.
 *
 * @param {Object} props
 * @param {'primary'|'secondary'|'ghost'|'danger'} [props.variant='primary'] - The colour role.
 * @param {'sm'|'md'|'icon'} [props.size='md'] - The size.
 * @param {boolean} [props.disabled=false] - The button cannot be used.
 * @param {boolean} [props.loading=false] - An action the button started is running.
 * @param {import('react').ElementType} [props.as='button'] - The element or component to
 *   render, for example `'a'` or react-router's `Link` for a link that looks like a button.
 * @param {'button'|'submit'|'reset'} [props.type='button'] - The type of a `<button>`.
 * @param {string} [props.className] - Extra classes for layout (`w-full`, margins).
 * @param {import('react').ReactNode} [props.children] - The label, and an optional icon.
 * @param {import('react').Ref} [props.ref] - The rendered element (React 19 passes `ref` as a prop).
 * @returns {JSX.Element}
 * @example
 * <Button variant="primary" loading={saving} onClick={save}>
 *   {t('common.save', 'Save')}
 * </Button>
 * <Button variant="ghost" size="icon" aria-label={t('common.close', 'Close')}>
 *   <XMarkIcon className="h-5 w-5" aria-hidden="true" />
 * </Button>
 */
function Button({
  variant = 'primary',
  size = 'md',
  disabled = false,
  loading = false,
  as: Component = 'button',
  type,
  className = '',
  children,
  onClick,
  ref,
  ...rest
}) {
  const isNativeButton = Component === 'button';
  const inactive = disabled || loading;

  const missingIconLabel = size === 'icon' && !rest['aria-label'] && !rest['aria-labelledby'];
  useEffect(() => {
    if (missingIconLabel && IS_DEV_BUILD) {
      console.warn(
        'Button: an icon-only button (size="icon") needs an aria-label or aria-labelledby.'
      );
    }
  }, [missingIconLabel]);

  /** Swallows clicks while the button is disabled or loading. */
  const handleClick = event => {
    if (inactive) {
      event.preventDefault();
      return;
    }
    onClick?.(event);
  };

  return (
    <Component
      ref={ref}
      {...(isNativeButton ? { type: type || 'button', disabled: disabled || undefined } : {})}
      aria-disabled={inactive ? 'true' : rest['aria-disabled']}
      aria-busy={loading ? 'true' : rest['aria-busy']}
      className={buttonClassName({ variant, size, className })}
      onClick={handleClick}
      {...omit(rest, ['aria-disabled', 'aria-busy'])}
    >
      {loading && (
        <ArrowPathIcon
          className="h-4 w-4 shrink-0 motion-safe:animate-spin"
          aria-hidden="true"
          data-testid="button-spinner"
        />
      )}
      {/* An icon button shows only the spinner while it loads; its name stays in aria-label. */}
      {loading && size === 'icon' ? null : children}
    </Component>
  );
}

/**
 * A shallow copy of |object| without |keys|.
 *
 * @param {Object} object
 * @param {string[]} keys
 * @returns {Object}
 */
function omit(object, keys) {
  const copy = { ...object };
  for (const key of keys) delete copy[key];
  return copy;
}

export default Button;
