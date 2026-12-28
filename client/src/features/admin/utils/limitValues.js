// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Values of Admin → Platform → Limits & retention (`/api/admin/limits`): how a
 * field is shown, edited and sent back.
 *
 * The server describes every value as `{ mode, value }`: `set` with a number
 * in the field's base unit (bytes, tokens, days, hours, minutes), `none` for
 * "no limit" or "keep forever", `default` when nothing is saved. The form
 * never shows the `0` or `-1` the file holds for "none"; it shows a choice.
 */

const MB = 1024 * 1024;
const GB = 1024 * MB;

/** Units the admin picks from, per field unit, with their size in base units. */
export const UNIT_CHOICES = Object.freeze({
  bytes: [
    { id: 'MB', size: MB },
    { id: 'GB', size: GB }
  ]
});

/** The value the field is in force at (saved, else the built-in default). */
function inForce(item) {
  if (item.saved?.mode === 'set' || item.saved?.mode === 'none') return item.saved;
  // With cleanup off the server reports "none"; the period itself is the default.
  if (item.cleanupOff && typeof item.default === 'number' && item.default > 0) {
    return { mode: 'set', value: item.default };
  }
  return item.effective || { mode: 'none', value: null };
}

/** The unit a byte value is shown in: GB when it is a whole number of GB. */
export function pickByteUnit(bytes) {
  return Number.isFinite(bytes) && bytes >= GB && bytes % GB === 0 ? 'GB' : 'MB';
}

/** A number for an input: up to two decimals, no trailing zeros. */
function amountText(value) {
  return String(Math.round(value * 100) / 100);
}

/**
 * The form state of one field.
 *
 * @param {Object} item - An item of `GET /api/admin/limits`
 * @returns {{mode: 'set'|'none', amount: string, unit: string|null, on: boolean}}
 */
export function formOfItem(item) {
  const current = inForce(item);
  if (item.unit === 'switch') {
    return { mode: 'set', amount: '', unit: null, on: current.value !== false };
  }
  const value = current.mode === 'set' && Number.isFinite(current.value) ? current.value : null;
  if (item.unit === 'bytes') {
    const unit = pickByteUnit(value ?? item.default ?? MB);
    const size = unit === 'GB' ? GB : MB;
    return {
      mode: current.mode === 'none' ? 'none' : 'set',
      amount: value === null ? '' : amountText(value / size),
      unit,
      on: false
    };
  }
  return {
    mode: current.mode === 'none' ? 'none' : 'set',
    amount: value === null ? '' : String(value),
    unit: null,
    on: false
  };
}

/**
 * The value to send for one field, or an error.
 *
 * @param {Object} item
 * @param {{mode: string, amount: string, unit: string|null, on: boolean}} form
 * @returns {{value?: number|boolean|'none', error?: 'required'|'whole'|'range'}}
 */
export function valueOfForm(item, form) {
  if (item.unit === 'switch') return { value: Boolean(form.on) };
  if (form.mode === 'none' && item.none) return { value: 'none' };
  const text = String(form.amount ?? '').trim();
  if (text === '') return { error: 'required' };
  const amount = Number(text);
  if (!Number.isFinite(amount)) return { error: 'whole' };
  let value = amount;
  if (item.unit === 'bytes') {
    const size = (UNIT_CHOICES.bytes.find(choice => choice.id === form.unit) || {}).size || MB;
    value = Math.round(amount * size);
  } else if (!Number.isInteger(amount)) {
    return { error: 'whole' };
  }
  if ((item.min !== null && value < item.min) || (item.max !== null && value > item.max)) {
    return { error: 'range' };
  }
  return { value };
}

/** Whether two form states describe the same value. */
function sameForm(item, a, b) {
  if (item.unit === 'switch') return Boolean(a.on) === Boolean(b.on);
  if (a.mode !== b.mode) return false;
  if (a.mode === 'none') return true;
  return a.amount.trim() === b.amount.trim() && a.unit === b.unit;
}

/**
 * The PATCH body for the fields that changed, and the errors of those fields.
 *
 * @param {Array<Object>} items - The items being edited
 * @param {Object<string, Object>} forms - Form state by id
 * @param {Object<string, Object>} initial - Form state as loaded, by id
 * @returns {{body: Object<string, number|boolean|'none'>, errors: Object<string, string>}}
 */
export function limitsPatch(items, forms, initial) {
  const body = {};
  const errors = {};
  for (const item of items) {
    if (item.readOnly) continue;
    const form = forms[item.id];
    const before = initial[item.id];
    if (!form || !before || sameForm(item, form, before)) continue;
    const { value, error } = valueOfForm(item, form);
    if (error) errors[item.id] = error;
    else body[item.id] = value;
  }
  return { body, errors };
}

/** A whole number with the locale's grouping. */
function formatNumber(value, locale) {
  try {
    return new Intl.NumberFormat(locale).format(value);
  } catch {
    return String(value);
  }
}

/** Bytes as "25 MB" or "1 GB" (base 1,024, at most one decimal). */
export function formatLimitBytes(bytes, locale) {
  const unit = bytes >= GB ? 'GB' : 'MB';
  const size = unit === 'GB' ? GB : MB;
  const amount = Math.round((bytes / size) * 10) / 10;
  return `${formatNumber(amount, locale)} ${unit}`;
}

/**
 * The value a field is in force at, in words; "Cleanup off" while its cleanup
 * switch keeps the period from deleting anything.
 *
 * @param {Object} item - Item of `/api/admin/limits`
 * @param {Function} t
 * @param {string} [locale]
 * @returns {string}
 */
export function formatInForce(item, t, locale) {
  if (item.cleanupOff) return t('admin.limits.value.cleanupOff', 'Cleanup off');
  return formatLimit(item, item.effective, t, locale);
}

/**
 * A value as words: "90 days", "1 GB", "Keep forever", "No limit".
 *
 * @param {Object} item - The field (`unit`, `none`)
 * @param {{mode: string, value: number|boolean|null}} value
 * @param {Function} t
 * @param {string} [locale]
 * @returns {string}
 */
export function formatLimit(item, value, t, locale) {
  if (!value) return '';
  if (item.unit === 'switch') {
    return value.value === false
      ? t('admin.limits.value.off', 'Off')
      : t('admin.limits.value.on', 'On');
  }
  if (value.mode === 'none' || value.value == null) {
    if (item.none === 'forever') return t('admin.limits.value.forever', 'Keep forever');
    if (item.none === 'withChat') return t('admin.limits.value.withChat', 'As long as the chat');
    if (item.none === 'byLevel') return t('admin.limits.value.byLevel', 'As the level says');
    return t('admin.limits.value.noLimit', 'No limit');
  }
  const n = value.value;
  switch (item.unit) {
    case 'bytes':
      return formatLimitBytes(n, locale);
    case 'days':
      return t('admin.limits.value.days', '{{count}} days', { count: n });
    case 'hours':
      return t('admin.limits.value.hours', '{{count}} hours', { count: n });
    case 'minutes':
      return t('admin.limits.value.minutes', '{{count}} min', { count: n });
    case 'tokens':
      return t('admin.limits.value.tokens', '{{value}} tokens', { value: formatNumber(n, locale) });
    default:
      return formatNumber(n, locale);
  }
}
