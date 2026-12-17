// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useTranslation } from 'react-i18next';
import { getLocalizedContent } from '../../../utils/localizeContent';

/**
 * Parts of the scheduled-task form that a user's own editor and the admin
 * form for tasks set up for users share: the app's variables, the run
 * variables the instructions can use, and the settings of the runs (notes,
 * notifications, how long runs are kept). Each takes an `idPrefix`, so the two
 * forms keep their own element ids.
 */

/** Variables the instructions can use; filled in on every run. */
export const RUN_VARIABLES = [
  'run_time',
  'scheduled_time',
  'last_run_at',
  'last_successful_run_at',
  'run_number',
  'task_name'
];

const errorText = 'mt-1 text-xs text-red-600';

/**
 * One field per variable of the app, typed as the app defines it.
 *
 * @param {Object} props
 * @param {Object[]} props.variables - `app.variables`
 * @param {Object<string, string>} props.values
 * @param {(name: string, value: string) => void} props.onChange
 * @param {Object<string, string>} [props.errors] - By field (`variables.<name>`)
 * @param {string} [props.idPrefix='task']
 * @param {string} props.inputClassName
 * @param {string} props.labelClassName
 */
export function TaskVariableFields({
  variables,
  values,
  onChange,
  errors = {},
  idPrefix = 'task',
  inputClassName,
  labelClassName
}) {
  const { i18n } = useTranslation();
  const language = i18n.language;
  if (!Array.isArray(variables) || variables.length === 0) return null;
  return (
    <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
      {variables.map(variable => {
        const id = `${idPrefix}-var-${variable.name}`;
        const value = values?.[variable.name] ?? '';
        const fieldLabel = getLocalizedContent(variable.label, language) || variable.name;
        const error = errors[`variables.${variable.name}`];
        return (
          <div key={variable.name}>
            <label htmlFor={id} className={labelClassName}>
              {fieldLabel}
              {variable.required ? ' *' : ''}
            </label>
            {variable.type === 'select' && Array.isArray(variable.predefinedValues) ? (
              <select
                id={id}
                className={inputClassName}
                value={value}
                onChange={e => onChange(variable.name, e.target.value)}
              >
                <option value="" />
                {variable.predefinedValues.map(option => (
                  <option key={option.value} value={option.value}>
                    {getLocalizedContent(option.label, language) || option.value}
                  </option>
                ))}
              </select>
            ) : variable.type === 'text' ? (
              <textarea
                id={id}
                rows={3}
                className={inputClassName}
                value={value}
                onChange={e => onChange(variable.name, e.target.value)}
              />
            ) : (
              <input
                id={id}
                type={
                  variable.type === 'number' ? 'number' : variable.type === 'date' ? 'date' : 'text'
                }
                className={inputClassName}
                value={value}
                onChange={e => onChange(variable.name, e.target.value)}
              />
            )}
            {error && <p className={errorText}>{error}</p>}
          </div>
        );
      })}
    </div>
  );
}

/**
 * "Variables you can use": the run variables, each a button that appends it to
 * the instructions.
 *
 * @param {Object} props
 * @param {(variable: string) => void} props.onInsert - Gets `{{name}}`.
 */
export function RunVariablesHelp({ onInsert }) {
  const { t } = useTranslation();
  return (
    <details className="mt-2 text-xs text-gray-600 dark:text-gray-400">
      <summary className="cursor-pointer">
        {t('scheduledTasks.variablesHelp', 'Variables you can use')}
      </summary>
      <p className="mt-1">
        {t(
          'scheduledTasks.variablesHelpText',
          'Without "Remember between runs", runs do not see each other. To ask for "what changed since last time", use the time of the last run in the instructions:'
        )}
      </p>
      <ul className="mt-1 space-y-0.5 font-mono">
        {RUN_VARIABLES.map(name => (
          <li key={name}>
            <button
              type="button"
              className="hover:underline"
              onClick={() => onInsert(`{{${name}}}`)}
            >{`{{${name}}}`}</button>{' '}
            <span className="font-sans">— {t(`scheduledTasks.variables.${name}`, name)}</span>
          </li>
        ))}
      </ul>
    </details>
  );
}

/**
 * Notes between runs, notifications and how long runs are kept.
 *
 * @param {Object} props
 * @param {{notify: string, memory: {enabled: boolean}, retention: {maxRuns: string|number, maxAgeDays: string|number}}} props.draft
 * @param {(enabled: boolean) => void} props.onMemoryChange - Falls back from `changes` when off.
 * @param {(patch: Object) => void} props.onChange - Merges `{ notify }` or `{ retention }`.
 * @param {Object} props.limits - `useScheduledTaskLimits()`
 * @param {Object<string, string>} [props.errors]
 * @param {string} [props.idPrefix='task']
 * @param {string} [props.notifyLabel] - Replaces "Notify me".
 * @param {string} [props.memoryLabel] - Replaces "Remember between runs".
 * @param {string} props.inputClassName
 * @param {string} props.labelClassName
 * @param {string} [props.className] - Section classes.
 */
export function TaskRunSettings({
  draft,
  onMemoryChange,
  onChange,
  limits,
  errors = {},
  idPrefix = 'task',
  notifyLabel,
  memoryLabel,
  inputClassName,
  labelClassName,
  className = ''
}) {
  const { t } = useTranslation();
  const memoryOn = draft.memory?.enabled === true;
  const id = name => `${idPrefix}-${name}`;
  return (
    <section className={className}>
      <div>
        <label className="inline-flex items-center gap-2 text-sm font-medium text-gray-700 dark:text-gray-300">
          <input
            id={id('memory')}
            type="checkbox"
            className="rounded border-gray-300 text-indigo-600"
            checked={memoryOn}
            disabled={!limits.memoryEnabled}
            aria-describedby={id('memory-help')}
            onChange={e => onMemoryChange(e.target.checked)}
          />
          {memoryLabel || t('scheduledTasks.memory.label', 'Remember between runs')}
        </label>
        <p
          id={id('memory-help')}
          className="mt-1 text-xs text-gray-600 dark:text-gray-400 sm:max-w-xl"
        >
          {t(
            'scheduledTasks.memory.help',
            'The task keeps notes and updates them after each run, so the next run knows what was already reported. You can read and edit the notes on the task page. A run can also look at earlier runs.'
          )}
        </p>
        {!limits.memoryEnabled && (
          <p className="mt-1 text-xs text-amber-700 dark:text-amber-300">
            {t(
              'scheduledTasks.memory.platformOff',
              'An administrator has switched memory off for all tasks. Your setting is kept but has no effect for now.'
            )}
          </p>
        )}
      </div>
      <div className="sm:w-1/2">
        <label htmlFor={id('notify')} className={labelClassName}>
          {notifyLabel || t('scheduledTasks.fields.notify', 'Notify me')}
        </label>
        <select
          id={id('notify')}
          className={inputClassName}
          value={draft.notify}
          aria-describedby={memoryOn ? undefined : id('notify-hint')}
          onChange={e => onChange({ notify: e.target.value })}
        >
          <option value="always">{t('scheduledTasks.notify.always', 'After every run')}</option>
          <option value="failure">
            {t('scheduledTasks.notify.failure', 'Only when a run fails')}
          </option>
          <option value="changes" disabled={!memoryOn}>
            {t('scheduledTasks.notify.changes', 'Only when something changed (and on failures)')}
          </option>
          <option value="never">{t('scheduledTasks.notify.never', 'Never')}</option>
        </select>
        {!memoryOn && (
          <p id={id('notify-hint')} className="mt-1 text-xs text-gray-600 dark:text-gray-400">
            {t(
              'scheduledTasks.memory.notifyNeedsMemory',
              '"Only when something changed" needs "Remember between runs".'
            )}
          </p>
        )}
        {errors.notify && <p className={errorText}>{errors.notify}</p>}
      </div>
      <div className="sm:w-1/2">
        <label htmlFor={id('retention-runs')} className={labelClassName}>
          {t('scheduledTasks.retention.maxRuns', 'Keep at most this many runs')}
        </label>
        <input
          id={id('retention-runs')}
          type="number"
          min="1"
          max="10000"
          className={inputClassName}
          value={draft.retention?.maxRuns ?? ''}
          placeholder={
            limits.maxRunsPerTask > 0
              ? t(
                  'scheduledTasks.retention.platformMax',
                  'Up to {{count}} (set by your administrator)',
                  { count: limits.maxRunsPerTask }
                )
              : t('scheduledTasks.retention.unlimited', 'No limit')
          }
          aria-describedby={id('retention-help')}
          onChange={e => onChange({ retention: { ...draft.retention, maxRuns: e.target.value } })}
        />
        {errors['retention.maxRuns'] && <p className={errorText}>{errors['retention.maxRuns']}</p>}
      </div>
      <div className="sm:w-1/2">
        <label htmlFor={id('retention-days')} className={labelClassName}>
          {t('scheduledTasks.retention.maxAgeDays', 'Delete runs older than (days)')}
        </label>
        <input
          id={id('retention-days')}
          type="number"
          min="1"
          max="3650"
          className={inputClassName}
          value={draft.retention?.maxAgeDays ?? ''}
          placeholder={
            limits.runRetentionDays > 0
              ? t(
                  'scheduledTasks.retention.platformDays',
                  'Up to {{count}} (set by your administrator)',
                  { count: limits.runRetentionDays }
                )
              : t('scheduledTasks.retention.unlimited', 'No limit')
          }
          aria-describedby={id('retention-help')}
          onChange={e =>
            onChange({ retention: { ...draft.retention, maxAgeDays: e.target.value } })
          }
        />
        {errors['retention.maxAgeDays'] && (
          <p className={errorText}>{errors['retention.maxAgeDays']}</p>
        )}
      </div>
      <p id={id('retention-help')} className="w-full text-xs text-gray-600 dark:text-gray-400">
        {t(
          'scheduledTasks.retention.help',
          'Older runs and their chats are deleted automatically. Leave a field empty to use the default. Runs in progress are never deleted.'
        )}
      </p>
    </section>
  );
}

/**
 * The retention of a form (strings from number fields) as the server takes it.
 *
 * @param {{maxRuns?: string|number, maxAgeDays?: string|number}} [retention]
 * @returns {{maxRuns: number|null, maxAgeDays: number|null}}
 */
export function retentionToTask(retention) {
  const value = v => (v === '' || v === null || v === undefined ? null : Number(v));
  return { maxRuns: value(retention?.maxRuns), maxAgeDays: value(retention?.maxAgeDays) };
}
