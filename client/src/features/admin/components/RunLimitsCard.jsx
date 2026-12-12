// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useCallback, useState } from 'react';
import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { getAdminApiErrorMessage, makeAdminApiCall } from '../../../api/adminApi';
import AdminLoadGate from './AdminLoadGate';
import ImplicitSubmit from '../../../shared/components/ImplicitSubmit';
import { useAdminConfigLoad } from '../hooks/useAdminConfigLoad';
import { HELP_CLASS, INPUT_CLASS, LABEL_CLASS } from './formStyles';
import { useSaveSection } from './SaveSections';
import { useAnnounce } from '../../../shared/announce/AnnouncerProvider';

const CARD =
  'rounded-lg border border-gray-200 bg-white p-5 shadow-sm dark:border-gray-700 dark:bg-gray-800'; // palette-ok: fixed admin card surface and border (white/gray-800, gray-200/700); no admin role for them

/** `interactive.maxWallClockMinutes` → `{ section: 'interactive', name: 'maxWallClockMinutes' }`. */
function partsOf(key) {
  const [section, name] = key.split('.');
  return { section, name };
}

/** The saved values as the form's text (an unset limit is an empty field). */
function toForm(limits) {
  return Object.fromEntries(
    (limits || []).map(limit => [limit.key, limit.saved === null ? '' : String(limit.saved)])
  );
}

/**
 * The PATCH body (a JSON Merge Patch): every changed field, nested as in `platform.runs`. A field
 * emptied that had a saved value sends `null`, so the default applies again.
 */
export function runLimitsRequest(limits, form) {
  const body = {};
  for (const limit of limits) {
    const before = limit.saved === null ? '' : String(limit.saved);
    const text = String(form[limit.key] ?? '').trim();
    if (text === before) continue;
    const { section, name } = partsOf(limit.key);
    body[section] = { ...body[section], [name]: text === '' ? null : Number(text) };
  }
  return body;
}

/**
 * Admin → Usage Reports → Limits & quotas → "Run limits": the limits of
 * `platform.runs` this version enforces (`/api/admin/run-limits`): the time
 * limit and tool rounds of an answer a person waits for, and how many
 * scheduled runs execute at once and for how long. Each field shows its
 * default and range; an empty field uses the default. Saved with the page's
 * bar; the next run reads the new values, no restart.
 */
function RunLimitsCard() {
  const { t } = useTranslation();
  const [limits, setLimits] = useState([]);
  const [form, setForm] = useState({});
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState(null);
  const announce = useAnnounce();

  const apply = useCallback(data => {
    setLimits(Array.isArray(data?.limits) ? data.limits : []);
    setForm(toForm(data?.limits));
  }, []);

  // No form and no Save until the limits loaded: a save after a failed load
  // would not know which values are saved.
  const load = useAdminConfigLoad({
    sources: {
      runLimits: {
        load: async () => (await makeAdminApiCall('/admin/run-limits')).data,
        onLoad: apply
      }
    }
  });
  const ready = load.status === 'ready';

  const body = ready ? runLimitsRequest(limits, form) : {};
  const dirty = Object.keys(body).length > 0;

  const save = async () => {
    if (!ready || !dirty) return true;
    setSaving(true);
    setMessage(null);
    try {
      const response = await makeAdminApiCall('/admin/run-limits', { method: 'PATCH', body });
      apply(response.data);
      const text = t('admin.runLimits.saved', 'Run limits saved. They apply to the next run.');
      setMessage({ type: 'success', text });
      // Said through the page's one live region; the line under the card shows it.
      announce(text);
      return true;
    } catch (error) {
      setMessage({
        type: 'error',
        text: error?.response
          ? getAdminApiErrorMessage(error)
          : t('admin.runLimits.saveFailed', 'The run limits could not be saved.')
      });
      return false;
    } finally {
      setSaving(false);
    }
  };

  useSaveSection('run-limits', {
    dirty: ready && dirty,
    saving,
    error: message?.type === 'error' ? message.text : null,
    save,
    discard: () => {
      setForm(toForm(limits));
      setMessage(null);
    }
  });

  const labels = {
    'interactive.maxWallClockMinutes': t(
      'admin.runLimits.fields.interactiveMaxWallClockMinutes',
      'Time limit of an answer (minutes)'
    ),
    'interactive.maxToolRounds': t(
      'admin.runLimits.fields.interactiveMaxToolRounds',
      'Tool rounds per answer'
    ),
    'unattended.maxConcurrent': t(
      'admin.runLimits.fields.unattendedMaxConcurrent',
      'Runs at the same time'
    ),
    'unattended.maxConcurrentPerUser': t(
      'admin.runLimits.fields.unattendedMaxConcurrentPerUser',
      'Runs at the same time per user'
    ),
    'unattended.maxWallClockMinutes': t(
      'admin.runLimits.fields.unattendedMaxWallClockMinutes',
      'Longest run (minutes)'
    )
  };
  const groups = [
    {
      section: 'interactive',
      title: t('admin.runLimits.interactiveTitle', 'Answers people wait for'),
      hint: t(
        'admin.runLimits.interactiveHint',
        'An answer in a chat, or an app called through the API. At the time limit the answer stops as with Stop answer and keeps what it wrote.'
      )
    },
    {
      section: 'unattended',
      title: t('admin.runLimits.unattendedTitle', 'Scheduled tasks'),
      hint: t(
        'admin.runLimits.unattendedHint',
        'Runs that start by themselves. Runs beyond these limits wait in the queue.'
      )
    }
  ];

  const fieldId = key => `run-limit-${key.replace('.', '-')}`;

  return (
    <section className={CARD} aria-labelledby="run-limits-title" data-testid="run-limits-card">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h3
          id="run-limits-title"
          className="text-sm font-semibold text-admin-fg dark:text-admin-fg-dark"
        >
          {t('admin.runLimits.title', 'Run limits')}
        </h3>
        <Link
          to="/admin/docs/usage-limits.md#all-run-limits"
          className={
            'text-xs font-medium text-indigo-700 underline hover:text-indigo-900 dark:text-indigo-300 dark:hover:text-indigo-200' /* palette-ok: admin link primary-700/300 with 900/200 hover, as the other admin links; no token */
          }
        >
          {t('admin.runLimits.docs', 'All run limits')}
        </Link>
      </div>
      <p className="mt-1 text-xs text-admin-fg-secondary dark:text-admin-fg-secondary-dark">
        {t(
          'admin.runLimits.description',
          'How long one answer may take and how many scheduled runs execute at once. Changes apply to the next run; no restart is needed. Leave a field empty to use the default.'
        )}
      </p>

      {load.status === 'failed' && (
        <AdminLoadGate
          load={load}
          resourceLabel={t('admin.runLimits.title', 'Run limits')}
          className="mt-4"
        />
      )}
      {load.status === 'loading' && (
        <p className="mt-4 text-sm text-admin-fg-secondary dark:text-admin-fg-secondary-dark">
          {t('common.loading', 'Loading...')}
        </p>
      )}

      {ready && (
        <form
          className="mt-4 grid gap-6 lg:grid-cols-2"
          onSubmit={event => {
            event.preventDefault();
            void save();
          }}
        >
          <ImplicitSubmit disabled={saving || !dirty} />
          {groups.map(group => (
            <fieldset key={group.section}>
              <legend className="text-sm font-medium text-admin-fg dark:text-admin-fg-dark">
                {group.title}
              </legend>
              <p className={HELP_CLASS}>{group.hint}</p>
              <div className="mt-3 grid gap-3 sm:grid-cols-2">
                {limits
                  .filter(limit => partsOf(limit.key).section === group.section)
                  .map(limit => (
                    <div key={limit.key}>
                      <label htmlFor={fieldId(limit.key)} className={LABEL_CLASS}>
                        {labels[limit.key] || limit.key}
                      </label>
                      <input
                        id={fieldId(limit.key)}
                        type="number"
                        inputMode="numeric"
                        min={limit.min}
                        max={limit.max}
                        step="1"
                        value={form[limit.key] ?? ''}
                        placeholder={limit.default === null ? '' : String(limit.default)}
                        aria-describedby={`${fieldId(limit.key)}-hint`}
                        onChange={event =>
                          setForm(prev => ({ ...prev, [limit.key]: event.target.value }))
                        }
                        className={INPUT_CLASS}
                      />
                      <p id={`${fieldId(limit.key)}-hint`} className={HELP_CLASS}>
                        {t('admin.runLimits.range', '{{min}} to {{max}}, default {{default}}', {
                          min: limit.min,
                          max: limit.max,
                          default: limit.default ?? '—'
                        })}
                      </p>
                    </div>
                  ))}
              </div>
            </fieldset>
          ))}
        </form>
      )}

      {ready && (
        <p className="mt-4 text-xs text-admin-fg-secondary dark:text-admin-fg-secondary-dark">
          {t(
            'admin.runLimits.groupsHint',
            "A group can lower these limits for its members, except Runs at the same time: set runLimits in the group's JSON view under Admin → Groups."
          )}
        </p>
      )}
      {message?.type === 'success' && (
        <p className="mt-4 text-right text-sm text-success" data-testid="run-limits-saved">
          {message.text}
        </p>
      )}
    </section>
  );
}

export default RunLimitsCard;
