// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useEffect, useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import { makeAdminApiCall } from '../../../api/adminApi';
import { HELP_CLASS, INPUT_CLASS, RADIO_CLASS } from './formStyles';
import { formatLimit } from '../utils/limitValues';

/**
 * Retention periods a group sets for its members (`group.retention`), on the
 * group page. Each field is Default (the installation's value, from
 * Admin → Platform → Limits & retention), a number, or its "none" choice.
 *
 * When a person is in several groups, the group that keeps longest counts;
 * the installation can cap kept chats and original files
 * (`chats.groupRetentionMaxDays`). See `server/services/retention/retentionPolicy.js`.
 */

/** The fields in display order, with their limits catalog id and bounds (groupRetentionSchema). */
export const GROUP_RETENTION_FIELDS = [
  {
    key: 'keptChatsDays',
    catalogId: 'retention.keptChats',
    unit: 'days',
    min: 1,
    max: 36500,
    none: 'forever',
    capped: true
  },
  {
    key: 'maxChats',
    catalogId: 'retention.maxChatsPerUser',
    unit: 'count',
    min: 1,
    max: 100000,
    none: 'noLimit',
    capped: false
  },
  {
    key: 'temporaryChatsHours',
    catalogId: 'retention.temporaryChats',
    unit: 'hours',
    min: 1,
    max: 720,
    none: null,
    capped: false
  },
  {
    key: 'originalFilesDays',
    catalogId: 'retention.originalFiles',
    unit: 'days',
    min: 1,
    max: 36500,
    none: 'withChat',
    capped: true
  }
];

const NUMBER_CLASS = `${INPUT_CLASS.replace('w-full ', '')} w-32`;

/**
 * The form state of one field from its saved value.
 *
 * @param {number|undefined} value
 * @returns {{mode: 'default'|'set'|'none', amount: string}}
 */
export function retentionFormOf(value) {
  if (!Number.isInteger(value)) return { mode: 'default', amount: '' };
  if (value === 0) return { mode: 'none', amount: '' };
  return { mode: 'set', amount: String(value) };
}

/**
 * `group.retention` from the forms: Default leaves the key out, the "none"
 * choice is 0, a number is kept as typed so the server names a bad one.
 *
 * @param {Object<string, {mode: string, amount: string}>} forms
 * @returns {Object|null} `null` when every field is Default
 */
export function retentionOfForms(forms) {
  const out = {};
  for (const field of GROUP_RETENTION_FIELDS) {
    const value = publishedValue(forms[field.key]);
    if (value !== undefined) out[field.key] = value;
  }
  return Object.keys(out).length ? out : null;
}

/**
 * The value a form saves for its field: undefined for Default (and for a
 * number not typed yet), 0 for the "none" choice, else the number.
 */
function publishedValue(form) {
  if (!form || form.mode === 'default') return undefined;
  if (form.mode === 'none') return 0;
  if (form.amount === '') return undefined;
  const n = Number(form.amount);
  return Number.isFinite(n) ? n : form.amount;
}

/**
 * The error of a field's number, or null.
 *
 * @returns {'required'|'range'|null}
 */
export function retentionFieldError(field, form) {
  if (form?.mode !== 'set') return null;
  if (form.amount === '') return 'required';
  const n = Number(form.amount);
  if (!Number.isInteger(n) || n < field.min || n > field.max) return 'range';
  return null;
}

/**
 * The forms after `value` changed outside the editor: each field whose saved
 * value no longer matches its form is read again; the rest stay as typed.
 *
 * @returns {Object} The same object when nothing changed
 */
export function reconcileForms(forms, value) {
  let next = forms;
  for (const field of GROUP_RETENTION_FIELDS) {
    const saved = value?.[field.key];
    if (publishedValue(forms[field.key]) !== saved) {
      if (next === forms) next = { ...forms };
      next[field.key] = retentionFormOf(saved);
    }
  }
  return next;
}

function fieldText(t, key) {
  switch (key) {
    case 'keptChatsDays':
      return {
        label: t('admin.groups.retention.keptChats', 'Kept chats'),
        hint: t('admin.groups.retention.keptChatsHint', 'Counted from the last message of a chat.')
      };
    case 'maxChats':
      return {
        label: t('admin.groups.retention.maxChats', 'Chats per person'),
        hint: t(
          'admin.groups.retention.maxChatsHint',
          'Each member keeps this many most recent chats.'
        )
      };
    case 'temporaryChatsHours':
      return {
        label: t('admin.groups.retention.temporaryChats', 'Temporary chats'),
        hint: t(
          'admin.groups.retention.temporaryChatsHint',
          'Incognito chats and chats while the history is off. At most 30 days.'
        )
      };
    default:
      return {
        label: t('admin.groups.retention.originalFiles', 'Original files'),
        hint: t(
          'admin.groups.retention.originalFilesHint',
          'Afterwards only the text of a chat file stays.'
        )
      };
  }
}

function unitWord(t, unit) {
  if (unit === 'days') return t('admin.limits.units.days', 'days');
  if (unit === 'hours') return t('admin.limits.units.hours', 'hours');
  return t('admin.groups.retention.chatsUnit', 'chats');
}

function noneWord(t, none) {
  if (none === 'forever') return t('admin.limits.value.forever', 'Keep forever');
  if (none === 'withChat') return t('admin.limits.value.withChat', 'As long as the chat');
  return t('admin.limits.value.noLimit', 'No limit');
}

function setWord(t, field) {
  return field.unit === 'count'
    ? t('admin.limits.mode.limitTo', 'Limit to')
    : t('admin.limits.mode.deleteAfter', 'Delete after');
}

function RetentionField({ field, form, installation, capDays, onChange }) {
  const { t, i18n } = useTranslation();
  const base = `group-retention-${field.key}`;
  const { label, hint } = fieldText(t, field.key);
  const error = retentionFieldError(field, form);
  const hintId = `${base}-hint`;
  const errorId = `${base}-error`;
  const defaultValue = installation
    ? formatLimit(installation, installation.effective, t, i18n.language)
    : null;
  const capText =
    field.capped && capDays
      ? t('admin.groups.retention.capNote', 'This installation allows at most {{value}}.', {
          value: t('admin.limits.value.days', '{{count}} days', { count: capDays })
        })
      : null;
  const errorTexts = {
    required: t('admin.limits.errors.required', 'Enter a number.'),
    range: t('admin.limits.errors.range', 'Enter a number from {{min}} to {{max}}.', {
      min: field.min,
      max: field.max
    })
  };
  const errorText = error ? errorTexts[error] : null;

  const choose = mode => {
    if (mode === 'set' && form.amount === '') {
      // Start from the value in force, so Delete after is never empty.
      const current = installation?.effective;
      const start =
        current?.mode === 'set' && Number.isInteger(current.value) ? current.value : field.min;
      onChange({ mode, amount: String(start) });
      return;
    }
    onChange({ ...form, mode });
  };

  return (
    <fieldset data-testid={base} className="min-w-0">
      <legend className="text-sm font-medium text-fg">{label}</legend>
      <div className="mt-2 space-y-2">
        <label className="flex items-center gap-2 text-sm text-fg-secondary">
          <input
            type="radio"
            name={base}
            className={RADIO_CLASS}
            checked={form.mode === 'default'}
            onChange={() => choose('default')}
          />
          {defaultValue
            ? t('admin.groups.retention.defaultWith', 'Default ({{value}})', {
                value: defaultValue
              })
            : t('admin.groups.retention.default', 'Default')}
        </label>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
          <label className="flex items-center gap-2 text-sm text-fg-secondary">
            <input
              type="radio"
              name={base}
              className={RADIO_CLASS}
              checked={form.mode === 'set'}
              onChange={() => choose('set')}
            />
            {setWord(t, field)}
          </label>
          <div className="flex items-center gap-2">
            <input
              id={`${base}-amount`}
              type="number"
              inputMode="numeric"
              step="1"
              min={field.min}
              max={field.max}
              value={form.mode === 'set' ? form.amount : ''}
              disabled={form.mode !== 'set'}
              aria-label={`${label}: ${setWord(t, field)}`}
              aria-invalid={error ? true : undefined}
              aria-describedby={[hintId, error ? errorId : null].filter(Boolean).join(' ')}
              onChange={event => onChange({ mode: 'set', amount: event.target.value })}
              className={NUMBER_CLASS}
            />
            <span className="text-sm text-fg-muted">{unitWord(t, field.unit)}</span>
          </div>
        </div>
        {field.none && (
          <label className="flex items-center gap-2 text-sm text-fg-secondary">
            <input
              type="radio"
              name={base}
              className={RADIO_CLASS}
              checked={form.mode === 'none'}
              onChange={() => choose('none')}
            />
            {noneWord(t, field.none)}
          </label>
        )}
      </div>
      <p id={hintId} className={HELP_CLASS}>
        {[hint, capText].filter(Boolean).join(' ')}
      </p>
      {errorText && (
        <p id={errorId} className="mt-1 text-xs text-danger">
          {errorText}
        </p>
      )}
    </fieldset>
  );
}

/**
 * @param {Object} props
 * @param {Object|undefined} props.value - `group.retention`
 * @param {(next: Object|null) => void} props.onChange - `null` when every field is Default
 * @param {(valid: boolean) => void} [props.onValidityChange] - false while a field on
 *   "Delete after" has no valid number
 */
function GroupRetentionEditor({ value, onChange, onValidityChange }) {
  const { t } = useTranslation();
  const headingId = useId();
  const [forms, setForms] = useState(() =>
    Object.fromEntries(GROUP_RETENTION_FIELDS.map(f => [f.key, retentionFormOf(value?.[f.key])]))
  );
  const [installation, setInstallation] = useState({});

  useEffect(() => {
    let cancelled = false;
    makeAdminApiCall('/admin/limits')
      .then(response => {
        if (cancelled) return;
        const items = response.data?.items || [];
        setInstallation(Object.fromEntries(items.map(item => [item.id, item])));
      })
      .catch(() => {
        // The defaults are a hint; the editor works without them.
      });
    return () => {
      cancelled = true;
    };
  }, []);

  // A change made elsewhere (the JSON editor) replaces the fields it touches;
  // a number still being typed stays as long as the saved value agrees.
  const [seenValue, setSeenValue] = useState(value);
  if (value !== seenValue) {
    setSeenValue(value);
    const reconciled = reconcileForms(forms, value);
    if (reconciled !== forms) setForms(reconciled);
  }

  const valid = GROUP_RETENTION_FIELDS.every(
    field => retentionFieldError(field, forms[field.key]) === null
  );
  useEffect(() => {
    onValidityChange?.(valid);
  }, [valid, onValidityChange]);

  const cap = installation['retention.groupMax']?.effective;
  const capDays = cap?.mode === 'set' ? cap.value : null;

  const update = (key, form) => {
    const next = { ...forms, [key]: form };
    setForms(next);
    onChange(retentionOfForms(next));
  };

  return (
    <section
      aria-labelledby={headingId}
      className="rounded-lg border border-line bg-surface shadow-xs"
      data-testid="group-retention"
    >
      <div className="px-6 py-4 border-b border-line">
        <h3 id={headingId} className="text-lg font-medium text-fg">
          {t('admin.groups.retention.title', 'Retention')}
        </h3>
        <p className="mt-1 text-sm text-fg-muted">
          {t(
            'admin.groups.retention.intro',
            "How long the members' chats and files are kept. If a person is in several groups, the group that keeps longest counts."
          )}{' '}
          <Link to="/admin/limits" className="text-link underline">
            {t('admin.groups.retention.defaultsLink', 'Change the defaults')}
          </Link>
        </p>
      </div>
      <div className="px-6 py-4 grid grid-cols-1 md:grid-cols-2 gap-6">
        {GROUP_RETENTION_FIELDS.map(field => (
          <RetentionField
            key={field.key}
            field={field}
            form={forms[field.key]}
            installation={installation[field.catalogId]}
            capDays={capDays}
            onChange={form => update(field.key, form)}
          />
        ))}
      </div>
    </section>
  );
}

export default GroupRetentionEditor;
