// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useTranslation } from 'react-i18next';
import { CHECKBOX_CLASS, HELP_CLASS, INPUT_CLASS, RADIO_CLASS } from '../formStyles';
import { UNIT_CHOICES, formatLimit } from '../../utils/limitValues';
import { Link } from 'react-router-dom';
import { limitFieldText } from './limitLabels';

// The shared input class stretches to the row; a limit takes a short, fixed width.
const NUMBER_CLASS = `${INPUT_CLASS.replace('w-full ', '')} w-32`;
const UNIT_CLASS = `${INPUT_CLASS.replace('w-full ', '')} w-auto`;

/** The unit word shown after the number of a field without a unit picker. */
function unitWord(t, unit) {
  switch (unit) {
    case 'days':
      return t('admin.limits.units.days', 'days');
    case 'hours':
      return t('admin.limits.units.hours', 'hours');
    case 'minutes':
      return t('admin.limits.units.minutes', 'minutes');
    case 'tokens':
      return t('admin.limits.units.tokens', 'tokens');
    default:
      return '';
  }
}

/** The words of a field's "none" choice. */
function noneLabel(t, none) {
  if (none === 'forever') return t('admin.limits.value.forever', 'Keep forever');
  if (none === 'withChat') return t('admin.limits.value.withChat', 'As long as the chat');
  if (none === 'byLevel') return t('admin.limits.value.byLevel', 'As the level says');
  return t('admin.limits.value.noLimit', 'No limit');
}

/** The words of a field's "set" choice. */
function setLabel(t, item) {
  if (item.category === 'retention' && item.unit !== 'count') {
    return t('admin.limits.mode.deleteAfter', 'Delete after');
  }
  return t('admin.limits.mode.limitTo', 'Limit to');
}

/**
 * Says that a period deletes nothing while its cleanup switch is off, and
 * what turns it on: saving here, or the page that has the switch.
 */
function CleanupOffNote({ item }) {
  const { t } = useTranslation();
  if (item.cleanupTurnsOn) {
    return (
      <p className="mt-1 text-xs text-warning">
        {t(
          'admin.limits.cleanupOff.turnsOn',
          'Cleanup is off on this installation, so nothing is deleted yet. Saving a period turns it on.'
        )}
      </p>
    );
  }
  return (
    <p className="mt-1 text-xs text-warning">
      {t('admin.limits.cleanupOff.elsewhere', 'Daily cleanup is off, so nothing is deleted.')}
      {item.cleanupAt && (
        <>
          {' '}
          <Link to={item.cleanupAt} className="text-link underline">
            {t('admin.limits.cleanupOff.turnOn', 'Turn it on')}
          </Link>
        </>
      )}
    </p>
  );
}

/**
 * One limit on Admin → Platform → Limits & retention: an explicit choice
 * ("Limit to …" or "No limit", "Delete after …" or "Keep forever") instead of
 * a magic number, a unit picker for sizes, the built-in default as a hint,
 * and the field's own error.
 *
 * @param {Object} props
 * @param {Object} props.item - Item of `/api/admin/limits`
 * @param {{mode: string, amount: string, unit: string|null, on: boolean}} props.form
 * @param {(next: Object) => void} props.onChange
 * @param {string|null} [props.error] - `required`, `whole` or `range`
 */
function LimitField({ item, form, onChange, error = null }) {
  const { t, i18n } = useTranslation();
  const { label, hint } = limitFieldText(t, item.id);
  const base = `limit-${item.id.replaceAll('.', '-')}`;
  const hintId = `${base}-hint`;
  const errorId = `${base}-error`;
  const describedBy = [hintId, error ? errorId : null].filter(Boolean).join(' ');

  if (item.unit === 'switch') {
    return (
      <div data-testid={base}>
        <label htmlFor={base} className="flex items-start gap-2">
          <input
            id={base}
            type="checkbox"
            className={`${CHECKBOX_CLASS} mt-0.5`}
            checked={Boolean(form.on)}
            aria-describedby={hint ? hintId : undefined}
            onChange={event => onChange({ ...form, on: event.target.checked })}
          />
          <span className="text-sm font-medium text-fg">{label}</span>
        </label>
        {hint && (
          <p id={hintId} className={`${HELP_CLASS} ml-6`}>
            {hint}
          </p>
        )}
      </div>
    );
  }

  const defaultText =
    item.default === null || item.default === undefined
      ? null
      : formatLimit(
          item,
          { mode: item.none && item.default <= 0 ? 'none' : 'set', value: item.default },
          t,
          i18n.language
        );
  const rangeText =
    item.unit === 'bytes' || item.max == null || item.max >= 10000
      ? null
      : t('admin.limits.range', 'From {{min}} to {{max}}.', { min: item.min, max: item.max });

  const numberInput = (
    <div className="flex items-center gap-2">
      <input
        id={`${base}-amount`}
        type="number"
        inputMode={item.unit === 'bytes' ? 'decimal' : 'numeric'}
        step={item.unit === 'bytes' ? 'any' : '1'}
        min={item.unit === 'bytes' ? 0 : (item.min ?? undefined)}
        max={item.unit === 'bytes' ? undefined : (item.max ?? undefined)}
        value={form.amount}
        disabled={form.mode === 'none'}
        aria-label={item.none ? `${label}: ${setLabel(t, item)}` : label}
        aria-invalid={error ? true : undefined}
        aria-describedby={describedBy}
        onChange={event => onChange({ ...form, mode: 'set', amount: event.target.value })}
        className={NUMBER_CLASS}
      />
      {item.unit === 'bytes' ? (
        <select
          aria-label={t('admin.limits.unit', 'Unit')}
          value={form.unit || 'MB'}
          disabled={form.mode === 'none'}
          onChange={event => onChange({ ...form, unit: event.target.value })}
          className={UNIT_CLASS}
        >
          {UNIT_CHOICES.bytes.map(choice => (
            <option key={choice.id} value={choice.id}>
              {choice.id}
            </option>
          ))}
        </select>
      ) : (
        <span className="text-sm text-fg-muted">{unitWord(t, item.unit)}</span>
      )}
    </div>
  );

  const hintLine = [
    hint,
    defaultText ? t('admin.limits.default', 'Default: {{value}}.', { value: defaultText }) : null,
    rangeText
  ]
    .filter(Boolean)
    .join(' ');

  const errorText = {
    required: t('admin.limits.errors.required', 'Enter a number.'),
    whole: t('admin.limits.errors.whole', 'Enter a whole number.'),
    range:
      item.unit === 'bytes'
        ? t('admin.limits.errors.rangeBytes', 'Enter a size above 0.')
        : t('admin.limits.errors.range', 'Enter a number from {{min}} to {{max}}.', {
            min: item.min,
            max: item.max
          })
  }[error];

  return (
    <fieldset data-testid={base} className="min-w-0">
      <legend className="text-sm font-medium text-fg">{label}</legend>
      {item.none ? (
        <div className="mt-2 space-y-2">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
            <label className="flex items-center gap-2 text-sm text-fg-secondary">
              <input
                type="radio"
                name={base}
                className={RADIO_CLASS}
                checked={form.mode !== 'none'}
                onChange={() => onChange({ ...form, mode: 'set' })}
              />
              {setLabel(t, item)}
            </label>
            {numberInput}
          </div>
          <label className="flex items-center gap-2 text-sm text-fg-secondary">
            <input
              type="radio"
              name={base}
              className={RADIO_CLASS}
              checked={form.mode === 'none'}
              onChange={() => onChange({ ...form, mode: 'none' })}
            />
            {noneLabel(t, item.none)}
          </label>
        </div>
      ) : (
        <div className="mt-2">{numberInput}</div>
      )}
      {hintLine && (
        <p id={hintId} className={HELP_CLASS}>
          {hintLine}
        </p>
      )}
      {item.cleanupOff && <CleanupOffNote item={item} />}
      {errorText && (
        <p id={errorId} className="mt-1 text-xs text-danger">
          {errorText}
        </p>
      )}
    </fieldset>
  );
}

export default LimitField;
