// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useId } from 'react';

/**
 * Track, thumb and "on" offset per size. The track carries a 2px transparent
 * border, so the thumb travels exactly the inner width minus its own width.
 * `hit` widens the pointer target to at least 24px high without changing the
 * look (WCAG 2.5.8): the small track is 20px, so an invisible `::before`
 * reaches 4px beyond its 16px padding box on both sides.
 */
const SIZES = {
  sm: {
    track: 'h-5 w-9',
    thumb: 'h-4 w-4',
    on: 'translate-x-4',
    hit: 'before:absolute before:inset-x-0 before:-inset-y-1'
  },
  md: { track: 'h-6 w-11', thumb: 'h-5 w-5', on: 'translate-x-5', hit: '' }
};

/**
 * Classes of the track (the pill) in its on or off state. Shared by
 * {@link Switch} and {@link SwitchIndicator} so both look the same. The off
 * track carries a 1px inset ring (gray-500, dark gray-400) so its outline
 * keeps 3:1 against white and gray-800 surfaces (WCAG 1.4.11); the light
 * gray fill alone does not. It is Tailwind's `inset-ring`, not `ring-inset`,
 * so the focus ring (`focus-visible:ring-2` with its offset) stays outside
 * the track in both states.
 *
 * @param {boolean} isOn - Whether the switch is on.
 * @param {{track: string}} dimensions - An entry of `SIZES`.
 * @returns {string}
 */
function trackClassName(isOn, dimensions) {
  return `relative inline-flex ${dimensions.track} shrink-0 rounded-full border-2 border-transparent transition-colors duration-200 ease-in-out motion-reduce:transition-none ${
    isOn
      ? 'bg-indigo-600'
      : 'bg-gray-200 inset-ring-1 inset-ring-gray-500 dark:bg-gray-600 dark:inset-ring-gray-400'
  }`;
}

/**
 * Classes of the thumb (the knob) in its on or off state.
 *
 * @param {boolean} isOn - Whether the switch is on.
 * @param {{thumb: string, on: string}} dimensions - An entry of `SIZES`.
 * @returns {string}
 */
function thumbClassName(isOn, dimensions) {
  return `pointer-events-none inline-block ${dimensions.thumb} transform rounded-full bg-white shadow ring-0 transition duration-200 ease-in-out motion-reduce:transition-none ${
    isOn ? dimensions.on : 'translate-x-0'
  }`;
}

/**
 * SwitchIndicator — the look of a {@link Switch} without its behaviour: a
 * track and thumb hidden from assistive technology, not focusable and not
 * clickable on its own.
 *
 * Use it only where an enclosing element already is the control and owns
 * the role, the state and the keyboard: a `role="menuitemcheckbox"` row of a
 * menu, for example. A real switch inside such a row would be a nested
 * interactive control, which ARIA does not allow (axe `nested-interactive`).
 * Everywhere else use {@link Switch}.
 *
 * @param {Object} props
 * @param {boolean} props.checked - Whether to draw the "on" state.
 * @param {'sm'|'md'} [props.size='md'] - Same sizes as {@link Switch}.
 * @param {string} [props.className] - Extra classes for the track.
 * @returns {JSX.Element}
 *
 * @example
 * <div role="menuitemcheckbox" aria-checked={enabled} tabIndex={0} onClick={toggle}>
 *   <span>{t('websearch.toggleLabel', 'Web Search')}</span>
 *   <SwitchIndicator checked={enabled} />
 * </div>
 */
export function SwitchIndicator({ checked, size = 'md', className = '' }) {
  const isOn = Boolean(checked);
  const dimensions = SIZES[size] || SIZES.md;
  return (
    <span
      aria-hidden="true"
      data-state={isOn ? 'on' : 'off'}
      className={`pointer-events-none ${trackClassName(isOn, dimensions)} ${className}`}
    >
      <span className={thumbClassName(isOn, dimensions)} />
    </span>
  );
}

/**
 * Switch — the one on/off control of the client (WAI-ARIA "switch" pattern).
 *
 * Renders a native `<button role="switch" aria-checked>`, so Space and Enter
 * toggle it, it is in the tab order, and it is disabled by `disabled` or by an
 * enclosing `<fieldset disabled>` without extra code.
 *
 * Every switch needs an accessible name. Give it one of:
 *   - `label`: a visible label rendered by the switch itself (a `<label>` that
 *     also toggles the switch on click), optionally with a `description`;
 *   - `aria-labelledby`: the id of a visible label the screen renders itself
 *     (pair it with `<label htmlFor={id}>` when that label is a `<label>`);
 *   - `aria-label`: when there is no visible label at all (a switch in a table
 *     row whose name is the row's title, for example).
 *
 * Any other prop (`data-testid`, `title`, `name`, `onBlur`, …) is passed to
 * the button. `role`, `aria-checked`, `type` and `onClick` cannot be
 * overridden.
 *
 * @param {Object} props
 * @param {boolean} props.checked - Whether the switch is on.
 * @param {(nextChecked: boolean, event: React.MouseEvent<HTMLButtonElement>) => void} props.onChange
 *   Called with the new value when the user toggles the switch.
 * @param {boolean} [props.disabled=false] - Disables the switch.
 * @param {'sm'|'md'} [props.size='md'] - `md` is 44×24px, `sm` is 36×20px.
 * @param {string} [props.id] - Id of the button; generated when omitted.
 * @param {React.ReactNode} [props.label] - Visible label rendered next to the switch.
 * @param {React.ReactNode} [props.description] - Help text under the label,
 *   wired to the switch with `aria-describedby`.
 * @param {'start'|'end'} [props.labelPosition='end'] - `start` puts the label
 *   before the switch and spreads the row (settings-list layout); `end` puts it
 *   after the switch.
 * @param {string} [props.className] - Classes for the outermost element: the
 *   row when a label or description is rendered, the button otherwise.
 * @param {string} [props.aria-label] - Accessible name without a visible label.
 * @param {string} [props.aria-labelledby] - Id(s) of the element(s) naming the switch.
 * @param {string} [props.aria-describedby] - Id(s) of the element(s) describing the switch.
 * @returns {JSX.Element}
 *
 * @example
 * // Label and description rendered by the switch
 * <Switch
 *   checked={settings.enabled}
 *   onChange={enabled => update({ enabled })}
 *   label={t('admin.example.enable', 'Enable example')}
 *   description={t('admin.example.enableHelp', 'What switching it on does.')}
 *   labelPosition="start"
 * />
 *
 * @example
 * // A label the screen lays out itself
 * <span id="pwa-enabled-label">{t('admin.ui.pwa.enable', 'Enable PWA')}</span>
 * <Switch checked={pwa.enabled} onChange={toggle} aria-labelledby="pwa-enabled-label" />
 */
function Switch({
  checked,
  onChange,
  disabled = false,
  size = 'md',
  id,
  label,
  description,
  labelPosition = 'end',
  className = '',
  'aria-label': ariaLabel,
  'aria-labelledby': ariaLabelledBy,
  'aria-describedby': ariaDescribedBy,
  ...buttonProps
}) {
  const generatedId = useId();
  const switchId = id || `switch-${generatedId}`;
  const labelId = `${switchId}-label`;
  const descriptionId = `${switchId}-description`;
  const hasLabel = label !== undefined && label !== null && label !== '';
  const hasDescription = description !== undefined && description !== null && description !== '';
  const isOn = Boolean(checked);
  const dimensions = SIZES[size] || SIZES.md;

  const labelledBy = ariaLabelledBy || (hasLabel && !ariaLabel ? labelId : undefined);
  const describedBy =
    [ariaDescribedBy, hasDescription ? descriptionId : null].filter(Boolean).join(' ') || undefined;
  const hasRow = hasLabel || hasDescription;

  const button = (
    <button
      {...buttonProps}
      type="button"
      role="switch"
      id={switchId}
      aria-checked={isOn}
      aria-label={ariaLabel}
      aria-labelledby={labelledBy}
      aria-describedby={describedBy}
      disabled={disabled}
      onClick={event => onChange?.(!isOn, event)}
      className={`${trackClassName(isOn, dimensions)} ${dimensions.hit} cursor-pointer focus:outline-hidden focus-visible:ring-2 focus-visible:ring-indigo-600 focus-visible:ring-offset-2 dark:focus-visible:ring-indigo-400 dark:focus-visible:ring-offset-gray-800 disabled:cursor-not-allowed disabled:opacity-50 ${
        hasRow ? '' : className
      }`}
    >
      <span aria-hidden="true" className={thumbClassName(isOn, dimensions)} />
    </button>
  );

  if (!hasRow) return button;

  const text = (
    <span className={`min-w-0 ${labelPosition === 'start' ? 'flex-1' : ''}`}>
      {hasLabel && (
        <label
          id={labelId}
          htmlFor={switchId}
          className={`block text-sm font-medium text-gray-900 dark:text-gray-100 ${
            disabled ? 'cursor-not-allowed' : 'cursor-pointer'
          }`}
        >
          {label}
        </label>
      )}
      {hasDescription && (
        <span id={descriptionId} className="mt-0.5 block text-sm text-gray-500 dark:text-gray-400">
          {description}
        </span>
      )}
    </span>
  );

  return (
    <div
      className={`flex items-center gap-3 ${labelPosition === 'start' ? 'justify-between' : ''} ${className}`}
    >
      {labelPosition === 'start' ? text : button}
      {labelPosition === 'start' ? button : text}
    </div>
  );
}

export default Switch;
