// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useTranslation } from 'react-i18next';

const INPUT_CLASS =
  'mt-1 block w-full rounded-lg border border-line-control bg-control text-fg px-3 py-2 text-sm focus:outline-hidden focus:border-focus focus:ring-2 focus:ring-focus';

/** The identity fields of the form, from a stored provided agent. */
export function identityFormOf(agent) {
  const own = agent?.runsAs === 'agent' && agent.identity;
  const limits = own ? agent.identity.ownUsageLimits || {} : {};
  return {
    ownIdentity: Boolean(own),
    identityGroups: own ? [...(agent.identity.groups || [])] : [],
    dayLimit: limits.day === undefined ? '' : String(limits.day),
    monthLimit: limits.month === undefined ? '' : String(limits.month),
    // User names or emails, as the admin typed them; the stored ids only for a user not listed.
    chatUsers: (
      agent?.chatAccess?.readers?.map(reader => reader.label) ||
      agent?.chatAccess?.users ||
      []
    ).join(', '),
    chatGroups: [...(agent?.chatAccess?.groups || [])]
  };
}

/** A limit field as a number, or undefined when empty (the installation default applies). */
function limitOf(text) {
  const value = String(text ?? '').trim();
  if (value === '') return undefined;
  const number = Number(value);
  return Number.isInteger(number) && number >= -1 ? number : Number.NaN;
}

/**
 * What the save sends for the identity: nothing when it did not change from
 * none, `identity: null` to take it away, else the identity and its chat access.
 *
 * @param {Object} form
 * @param {Object|null} agent - The stored agent, when editing.
 * @returns {Object}
 */
export function identityBodyOf(form, agent) {
  if (!form.ownIdentity) return agent?.runsAs === 'agent' ? { identity: null } : {};
  const usageLimits = {};
  const day = limitOf(form.dayLimit);
  const month = limitOf(form.monthLimit);
  if (day !== undefined) usageLimits.day = day;
  if (month !== undefined) usageLimits.month = month;
  return {
    identity: {
      mode: 'own',
      groups: form.identityGroups,
      ...(Object.keys(usageLimits).length > 0 ? { usageLimits } : {})
    },
    chatAccess: {
      users: form.chatUsers
        .split(/[\s,;]+/)
        .map(entry => entry.trim())
        .filter(Boolean),
      groups: form.chatGroups
    }
  };
}

/**
 * The problems of the identity fields, keyed by field; empty when it can be saved.
 *
 * @param {Object} form
 * @param {Function} t
 * @returns {Object<string, string>}
 */
export function identityErrorsOf(form, t) {
  if (!form.ownIdentity) return {};
  const found = {};
  if (form.identityGroups.length === 0) {
    found.identityGroups = t('admin.agentEditor.identity.groupsRequired');
  }
  for (const key of ['dayLimit', 'monthLimit']) {
    if (Number.isNaN(limitOf(form[key]))) found[key] = t('admin.agentEditor.identity.limitInvalid');
  }
  return found;
}

/**
 * Admin → Agents, the agent form's "Runs as" section: an admin lets a provided
 * agent run its scheduled tasks as itself, with groups that never grant admin
 * rights and token limits of its own, and names who reads its chats.
 *
 * @param {Object} props
 * @param {Object} props.form
 * @param {Function} props.setForm
 * @param {Array<{id: string, name: string}>} props.identityGroups - Groups the identity can act with
 * @param {Array<{id: string, name: string}>} props.groups - Groups that can read its chats
 * @param {Object} props.defaults - The installation's limits (`day`, `month`)
 * @param {Object<string, string>} props.errors
 * @param {string} props.baseId
 */
export default function AgentIdentitySection({
  form,
  setForm,
  identityGroups,
  groups,
  defaults,
  errors = {},
  baseId
}) {
  const { t, i18n } = useTranslation();
  const toggle = (key, value) =>
    setForm(prev => {
      const list = prev[key] || [];
      return {
        ...prev,
        [key]: list.includes(value) ? list.filter(entry => entry !== value) : [...list, value]
      };
    });
  const set = key => event => setForm(prev => ({ ...prev, [key]: event.target.value }));
  const id = key => `${baseId}-identity-${key}`;
  const limitPlaceholder = value =>
    value === undefined || value === -1
      ? t('admin.agentEditor.identity.unlimited')
      : t('admin.agentEditor.identity.defaultLimit', {
          count: value,
          amount: value.toLocaleString(i18n.language)
        });

  return (
    <section
      aria-labelledby={id('title')}
      className="space-y-5"
      data-testid="provided-agent-identity"
    >
      <h2 id={id('title')} className="text-base font-semibold text-fg">
        {t('admin.agentEditor.identity.title')}
      </h2>
      <fieldset>
        <legend className="block text-sm font-medium text-fg">
          {t('admin.agentEditor.identity.runsAsLabel')}
        </legend>
        <div className="mt-2 space-y-2">
          {[
            [false, 'asUser', 'identity-user'],
            [true, 'asItself', 'identity-own']
          ].map(([own, key, testId]) => (
            <div key={key} className="flex items-start gap-2 text-sm text-fg">
              <input
                id={id(key)}
                type="radio"
                name={id('mode')}
                checked={form.ownIdentity === own}
                onChange={() => setForm(prev => ({ ...prev, ownIdentity: own }))}
                aria-describedby={`${id(key)}-hint`}
                className="mt-0.5"
                data-testid={testId}
              />
              <div>
                <label htmlFor={id(key)} className="block">
                  {t(`admin.agentEditor.identity.${key}`)}
                </label>
                <p id={`${id(key)}-hint`} className="text-xs text-fg-tertiary">
                  {t(`admin.agentEditor.identity.${key}Hint`)}
                </p>
              </div>
            </div>
          ))}
        </div>
      </fieldset>

      {form.ownIdentity && (
        <>
          <fieldset aria-describedby={`${id('groups')}-hint`} data-testid="identity-groups">
            <legend className="block text-sm font-medium text-fg">
              {t('admin.agentEditor.identity.groups')}
            </legend>
            <p id={`${id('groups')}-hint`} className="mt-0.5 text-xs text-fg-tertiary">
              {t('admin.agentEditor.identity.groupsHint')}
            </p>
            <div className="mt-2 grid gap-2 sm:grid-cols-2">
              {identityGroups.map(group => (
                <label key={group.id} className="flex items-center gap-2 text-sm text-fg">
                  <input
                    type="checkbox"
                    checked={form.identityGroups.includes(group.id)}
                    onChange={() => toggle('identityGroups', group.id)}
                  />
                  {group.name}
                </label>
              ))}
            </div>
            {errors.identityGroups && (
              <p className="mt-1 text-xs text-danger">{errors.identityGroups}</p>
            )}
          </fieldset>

          <fieldset aria-describedby={`${id('limits')}-hint`}>
            <legend className="block text-sm font-medium text-fg">
              {t('admin.agentEditor.identity.limits')}
            </legend>
            <p id={`${id('limits')}-hint`} className="mt-0.5 text-xs text-fg-tertiary">
              {t('admin.agentEditor.identity.limitsHint')}
            </p>
            <div className="mt-2 grid gap-4 sm:grid-cols-2">
              {[
                ['dayLimit', 'perDay', defaults?.day],
                ['monthLimit', 'perMonth', defaults?.month]
              ].map(([key, label, fallback]) => (
                <div key={key}>
                  <label htmlFor={id(key)} className="block text-sm text-fg">
                    {t(`admin.agentEditor.identity.${label}`)}
                  </label>
                  <input
                    id={id(key)}
                    type="text"
                    inputMode="numeric"
                    value={form[key]}
                    onChange={set(key)}
                    placeholder={limitPlaceholder(fallback)}
                    aria-invalid={errors[key] ? true : undefined}
                    className={INPUT_CLASS}
                  />
                  {errors[key] && <p className="mt-1 text-xs text-danger">{errors[key]}</p>}
                </div>
              ))}
            </div>
          </fieldset>

          <fieldset aria-describedby={`${id('readers')}-hint`} data-testid="identity-chat-access">
            <legend className="block text-sm font-medium text-fg">
              {t('admin.agentEditor.identity.readers')}
            </legend>
            <p id={`${id('readers')}-hint`} className="mt-0.5 text-xs text-fg-tertiary">
              {t('admin.agentEditor.identity.readersHint')}
            </p>
            <label htmlFor={id('users')} className="mt-2 block text-sm text-fg">
              {t('admin.agentEditor.identity.readerUsers')}
            </label>
            <input
              id={id('users')}
              type="text"
              value={form.chatUsers}
              onChange={set('chatUsers')}
              placeholder={t('admin.agentEditor.identity.readerUsersPlaceholder')}
              className={INPUT_CLASS}
            />
            <p className="mt-3 text-sm text-fg">{t('admin.agentEditor.identity.readerGroups')}</p>
            <div className="mt-2 grid gap-2 sm:grid-cols-2">
              {groups.map(group => (
                <label key={group.id} className="flex items-center gap-2 text-sm text-fg">
                  <input
                    type="checkbox"
                    checked={form.chatGroups.includes(group.id)}
                    onChange={() => toggle('chatGroups', group.id)}
                  />
                  {group.name}
                </label>
              ))}
            </div>
          </fieldset>
        </>
      )}
    </section>
  );
}
