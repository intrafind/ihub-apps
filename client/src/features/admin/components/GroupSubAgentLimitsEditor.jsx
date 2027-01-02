// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useEffect, useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import { makeAdminApiCall } from '../../../api/adminApi';
import { HELP_CLASS, INPUT_CLASS } from './formStyles';
import { formatLimit } from '../utils/limitValues';
import { limitFieldText } from './limits/limitLabels';

/**
 * The sub-agent limits a group lowers for its members
 * (`group.runLimits.subAgents`), on the group page. A field left empty is the
 * installation's value from Admin → Platform → Limits & retention.
 *
 * A number above the installation's value changes nothing. Where the
 * installation sets none (sub-agents per answer at first), the group's number
 * is the limit. A group without its own value uses the most generous one of
 * its parents; when a person is in several groups that set a limit, the most
 * generous one counts (`server/services/run/limits.js`). The other parts of
 * `runLimits` are kept as they are.
 */

/** The fields in display order, with their bounds (`RUN_LIMIT_FIELDS` on the server). */
export const GROUP_SUB_AGENT_FIELDS = [
  { key: 'maxPerRun', min: 0, max: 50 },
  { key: 'maxConcurrentPerUser', min: 0, max: 50 },
  { key: 'maxToolRounds', min: 1, max: 200 },
  { key: 'maxWallClockMinutes', min: 1, max: 120 },
  { key: 'maxTokens', min: 1, max: 10000000 },
  { key: 'maxTokensPerAnswer', min: 1, max: 100000000 },
  { key: 'maxOutputChars', min: 100, max: 1000000 },
  { key: 'maxFileChars', min: 1000, max: 1000000 }
];

const NUMBER_CLASS = `${INPUT_CLASS.replace('w-full ', '')} w-64 max-w-full`;

/** The text of a field's input from its saved value: empty for the default. */
export function subAgentAmountOf(value) {
  return Number.isInteger(value) ? String(value) : '';
}

/**
 * The value a typed amount saves: undefined for an empty field, else the
 * number (kept as typed when it is none, so the server names a bad one).
 */
function publishedValue(amount) {
  if (amount === undefined || amount === '') return undefined;
  const n = Number(amount);
  return Number.isFinite(n) ? n : amount;
}

/**
 * The error of a field's number, or null. `-1` (set in the file: this group
 * does not lower the limit, whatever its other groups say) is kept.
 *
 * @returns {'range'|null}
 */
export function subAgentFieldError(field, amount) {
  if (amount === undefined || amount === '') return null;
  const n = Number(amount);
  if (n === -1) return null;
  if (!Number.isInteger(n) || n < field.min || n > field.max) return 'range';
  return null;
}

/**
 * `group.runLimits` with the sub-agent fields from the amounts; everything
 * else in it stays.
 *
 * @param {Object|undefined} runLimits
 * @param {Object<string, string>} amounts
 * @returns {Object|null} `null` when nothing is left
 */
export function runLimitsWithSubAgents(runLimits, amounts) {
  const subAgents = {};
  for (const field of GROUP_SUB_AGENT_FIELDS) {
    const value = publishedValue(amounts[field.key]);
    if (value !== undefined) subAgents[field.key] = value;
  }
  const next = { ...(runLimits || {}) };
  if (Object.keys(subAgents).length) next.subAgents = subAgents;
  else delete next.subAgents;
  return Object.keys(next).length ? next : null;
}

/**
 * @param {Object} props
 * @param {Object|undefined} props.value - `group.runLimits`
 * @param {(next: Object|null) => void} props.onChange - `null` when the group has no run limits left
 * @param {(valid: boolean) => void} [props.onValidityChange] - false while a number is out of range
 */
function GroupSubAgentLimitsEditor({ value, onChange, onValidityChange }) {
  const { t, i18n } = useTranslation();
  const headingId = useId();
  const baseId = useId();
  const [amounts, setAmounts] = useState(() =>
    Object.fromEntries(
      GROUP_SUB_AGENT_FIELDS.map(f => [f.key, subAgentAmountOf(value?.subAgents?.[f.key])])
    )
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
    let next = amounts;
    for (const field of GROUP_SUB_AGENT_FIELDS) {
      const saved = value?.subAgents?.[field.key];
      if (publishedValue(amounts[field.key]) !== saved) {
        if (next === amounts) next = { ...amounts };
        next[field.key] = subAgentAmountOf(saved);
      }
    }
    if (next !== amounts) setAmounts(next);
  }

  const valid = GROUP_SUB_AGENT_FIELDS.every(
    field => subAgentFieldError(field, amounts[field.key]) === null
  );
  useEffect(() => {
    onValidityChange?.(valid);
  }, [valid, onValidityChange]);

  const update = (key, amount) => {
    const next = { ...amounts, [key]: amount };
    setAmounts(next);
    onChange(runLimitsWithSubAgents(value, next));
  };

  return (
    <section
      aria-labelledby={headingId}
      className="rounded-lg border border-line bg-surface shadow-xs"
      data-testid="group-sub-agent-limits"
    >
      <div className="px-6 py-4 border-b border-line">
        <h3 id={headingId} className="text-lg font-medium text-fg">
          {t('admin.groups.subAgents.title', 'Sub-agents')}
        </h3>
        <p className="mt-1 text-sm text-fg-muted">
          {t(
            'admin.groups.subAgents.intro',
            "Limits of sub-agents for the members. A number above the installation's limit changes nothing. Sub-agents per answer has no installation limit at first: a number there is then the most any level allows, also above the level's own number. An empty field takes the value of a parent group, else the installation's. If a person is in several groups that set a limit, the highest one counts."
          )}{' '}
          <Link to="/admin/limits" className="text-link underline">
            {t('admin.groups.retention.defaultsLink', 'Change the defaults')}
          </Link>
        </p>
      </div>
      <div className="px-6 py-4 grid grid-cols-1 md:grid-cols-2 gap-6">
        {GROUP_SUB_AGENT_FIELDS.map(field => {
          const catalogId = `runs.subAgents.${field.key}`;
          const { label, hint } = limitFieldText(t, catalogId);
          const item = installation[catalogId];
          const defaultValue = item ? formatLimit(item, item.effective, t, i18n.language) : '';
          const error = subAgentFieldError(field, amounts[field.key]);
          const inputId = `${baseId}-${field.key}`;
          const hintId = `${inputId}-hint`;
          const errorId = `${inputId}-error`;
          return (
            <div key={field.key} className="min-w-0" data-testid={`group-sub-agents-${field.key}`}>
              <label htmlFor={inputId} className="block text-sm font-medium text-fg">
                {label}
              </label>
              <input
                id={inputId}
                type="number"
                inputMode="numeric"
                step="1"
                min={field.min}
                max={field.max}
                value={amounts[field.key]}
                placeholder={
                  defaultValue
                    ? t('admin.groups.retention.defaultWith', 'Default ({{value}})', {
                        value: defaultValue
                      })
                    : t('admin.groups.retention.default', 'Default')
                }
                aria-invalid={error ? true : undefined}
                aria-describedby={[hintId, error ? errorId : null].filter(Boolean).join(' ')}
                onChange={event => update(field.key, event.target.value)}
                className={`mt-2 ${NUMBER_CLASS}`}
              />
              <p id={hintId} className={HELP_CLASS}>
                {hint}
              </p>
              {error && (
                <p id={errorId} className="mt-1 text-xs text-danger">
                  {t(
                    'admin.groups.subAgents.range',
                    'Enter a whole number from {{min}} to {{max}}.',
                    {
                      min: field.min,
                      max: field.max
                    }
                  )}
                </p>
              )}
            </div>
          );
        })}
      </div>
    </section>
  );
}

export default GroupSubAgentLimitsEditor;
