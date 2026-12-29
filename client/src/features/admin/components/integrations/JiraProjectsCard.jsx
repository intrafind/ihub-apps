// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useCallback, useEffect, useId, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import { useAnnounce } from '../../../../shared/announce/AnnouncerProvider';
import LoadingSpinner from '../../../../shared/components/LoadingSpinner';
import { getAdminApiErrorMessage } from '../../../../api/adminApi';
import {
  fetchInstallationProjects,
  saveInstallationProjectSettings
} from '../../../../api/integrationsAdminApi';
import { CONTENT_TRUST } from '../../../../../../shared/toolApproval.js';
import { deepEqual } from '../../hooks/useUnsavedChanges';
import { useSaveSection } from '../SaveSections';
import { contentTrustLabel } from '../ToolApprovalFields';
import { CALLOUT_CLASS, SECONDARY_BUTTON_CLASS } from '../formStyles';
import {
  PROJECT_ACCESS,
  projectRows,
  projectSettingsPayload,
  withDefaultAccess,
  withProjectField
} from './jiraProjectSettings';

const NO_SETTINGS = Object.freeze({});
/** Rows shown before "Show more": a large Jira has hundreds of projects. */
const PAGE_SIZE = 25;

const SELECT_CLASS =
  'w-full rounded-md border border-admin-control-border bg-surface px-2 py-1.5 text-sm text-fg focus:outline-hidden focus:ring-2 focus:ring-focus dark:border-admin-control-border-dark';

function accessLabel(t, access) {
  switch (access) {
    case 'read':
      return t('admin.integrations.jiraProjects.access.read', 'Read only');
    case 'none':
      return t('admin.integrations.jiraProjects.access.none', 'Not used');
    default:
      return t('admin.integrations.jiraProjects.access.write', 'Read and change');
  }
}

/**
 * The projects of the Jira integration: what iHub may do in each, whether its
 * content is trusted, and what holds for every other project. The list comes
 * from the admin's own Atlassian account; settings of projects it cannot see
 * are shown too.
 *
 * @param {Object} props
 * @param {string} props.instanceId
 * @param {Object|null|undefined} props.settings - the stored `projectSettings`
 * @param {boolean} [props.disabled]
 * @param {() => Promise<void>} props.onSaved - reloads the installation
 * @param {string} props.className - of the card
 * @param {string} props.titleClassName - of its heading
 * @returns {JSX.Element}
 */
export default function JiraProjectsCard({
  instanceId,
  settings,
  disabled = false,
  onSaved,
  className,
  titleClassName
}) {
  const { t } = useTranslation();
  const announce = useAnnounce();
  const ids = useId();
  const stored = settings ?? NO_SETTINGS;
  // null: no unsaved edits, the page shows what is stored.
  const [draft, setDraft] = useState(null);
  const current = draft ?? stored;
  const [listing, setListing] = useState({ status: 'loading', items: [] });
  const [query, setQuery] = useState('');
  const [limit, setLimit] = useState(PAGE_SIZE);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState(null);

  const load = useCallback(async () => {
    setListing({ status: 'loading', items: [] });
    try {
      const data = await fetchInstallationProjects(instanceId);
      setListing({ status: 'ready', items: data.items, truncated: data.truncated });
    } catch (error) {
      setListing({ status: 'failed', items: [], error });
    }
  }, [instanceId]);
  useEffect(() => {
    load();
  }, [load]);

  const save = async () => {
    setSaving(true);
    setSaveError(null);
    try {
      await saveInstallationProjectSettings(instanceId, projectSettingsPayload(current));
      await onSaved();
      setDraft(null);
      return true;
    } catch (error) {
      setSaveError(getAdminApiErrorMessage(error));
      return false;
    } finally {
      setSaving(false);
    }
  };
  useSaveSection('jiraProjects', {
    dirty: draft !== null && !deepEqual(draft, stored),
    saving,
    save,
    discard: () => {
      setDraft(null);
      setSaveError(null);
    },
    error: saveError
  });

  const rows = useMemo(
    () => projectRows(listing.items, current, query),
    [listing.items, current, query]
  );
  const defaultAccess = current.defaultAccess ?? 'write';
  const locked = disabled || saving;
  const notConnected = listing.error?.response?.data?.code === 'INTEGRATION_AUTH_REQUIRED';
  let problem = '';
  if (notConnected) {
    problem = t(
      'admin.integrations.jiraProjects.connectFirst',
      'Everybody signs in to Jira with their own account. Connect yours to see its projects here.'
    );
  } else if (listing.status === 'failed') {
    problem = getAdminApiErrorMessage(listing.error);
  }
  useEffect(() => {
    if (problem) announce(problem);
  }, [problem, announce]);

  return (
    <section
      className={className}
      aria-labelledby={`${ids}-title`}
      data-testid="jira-projects-card"
    >
      <h2 id={`${ids}-title`} className={titleClassName}>
        {t('admin.integrations.jiraProjects.title', 'Projects')}
      </h2>
      <p className="mb-3 text-sm text-fg-muted">
        {t(
          'admin.integrations.jiraProjects.intro',
          'Decide what chats, agents and workflows may do in each Jira project. A person never gets more than their own Jira account allows.'
        )}
      </p>
      <div className="mb-4 max-w-sm">
        <label htmlFor={`${ids}-default`} className="mb-1 block text-sm font-medium">
          {t('admin.integrations.jiraProjects.default', 'All other projects')}
        </label>
        <select
          id={`${ids}-default`}
          value={defaultAccess}
          disabled={locked}
          aria-describedby={`${ids}-default-help`}
          onChange={event => setDraft(withDefaultAccess(current, event.target.value))}
          className={SELECT_CLASS}
        >
          {PROJECT_ACCESS.map(access => (
            <option key={access} value={access}>
              {accessLabel(t, access)}
            </option>
          ))}
        </select>
        <p id={`${ids}-default-help`} className="mt-1 text-xs text-fg-muted">
          {t(
            'admin.integrations.jiraProjects.defaultHelp',
            'Holds for every project without its own setting, also for new ones.'
          )}
        </p>
      </div>

      {listing.status === 'loading' && (
        <LoadingSpinner
          message={t('admin.integrations.jiraProjects.loading', 'Loading the projects…')}
        />
      )}
      {listing.status === 'failed' && (
        <div
          className={`${CALLOUT_CLASS.warning} mb-3 flex flex-wrap items-center justify-between gap-2`}
        >
          <span>{problem}</span>
          {notConnected ? (
            <Link to="/settings/integrations" className={SECONDARY_BUTTON_CLASS}>
              {t('admin.integrations.jiraProjects.connect', 'Connect Jira')}
            </Link>
          ) : (
            <button type="button" onClick={load} className={SECONDARY_BUTTON_CLASS}>
              {t('admin.integrations.jiraProjects.retry', 'Try again')}
            </button>
          )}
        </div>
      )}
      {listing.truncated && (
        <p className="mb-2 text-sm text-fg-muted">
          {t(
            'admin.integrations.jiraProjects.truncated',
            'Your account sees more projects than the {{count}} listed here. The default holds for the others.',
            { count: listing.items.length }
          )}
        </p>
      )}

      {(listing.items.length > PAGE_SIZE || query) && (
        <input
          type="search"
          value={query}
          onChange={event => {
            setQuery(event.target.value);
            setLimit(PAGE_SIZE);
          }}
          aria-label={t('admin.integrations.jiraProjects.search', 'Search projects')}
          placeholder={t('admin.integrations.jiraProjects.search', 'Search projects')}
          className={`${SELECT_CLASS} mb-2 max-w-sm`}
        />
      )}
      {listing.status !== 'loading' &&
        rows.length === 0 &&
        (listing.status === 'ready' || query) && (
          <p className="text-sm text-fg-muted">
            {query
              ? t('admin.integrations.jiraProjects.noMatch', 'No project matches your search.')
              : t('admin.integrations.jiraProjects.none', 'Your Jira account sees no projects.')}
          </p>
        )}
      {listing.status !== 'loading' && rows.length > 0 && (
        <ul className="divide-y divide-line">
          {rows.slice(0, limit).map(project => {
            const entry = current.projects?.[project.key] ?? NO_SETTINGS;
            const change = field => event =>
              setDraft(withProjectField(current, project, field, event.target.value || undefined));
            return (
              <li
                key={project.key}
                className="grid grid-cols-1 items-center gap-2 py-2 sm:grid-cols-[minmax(0,1fr)_15rem_14rem]"
                data-testid={`jira-project-${project.key}`}
              >
                <div className="min-w-0">
                  <span className="text-sm font-medium">{project.name}</span>
                  <span className="ml-2 font-mono text-xs text-fg-muted">{project.key}</span>
                  {project.unseen && listing.status === 'ready' && (
                    <p className="text-xs text-fg-muted">
                      {t(
                        'admin.integrations.jiraProjects.unseen',
                        'Your account does not see this project.'
                      )}
                    </p>
                  )}
                </div>
                <select
                  value={entry.access ?? ''}
                  disabled={locked}
                  onChange={change('access')}
                  aria-label={t(
                    'admin.integrations.jiraProjects.accessOf',
                    'Access to {{project}}',
                    { project: project.name }
                  )}
                  className={SELECT_CLASS}
                >
                  <option value="">
                    {t('admin.integrations.jiraProjects.accessDefault', 'Default: {{access}}', {
                      access: accessLabel(t, defaultAccess)
                    })}
                  </option>
                  {PROJECT_ACCESS.map(access => (
                    <option key={access} value={access}>
                      {accessLabel(t, access)}
                    </option>
                  ))}
                </select>
                <select
                  value={entry.content ?? ''}
                  disabled={locked || (entry.access ?? defaultAccess) === 'none'}
                  onChange={change('content')}
                  aria-label={t(
                    'admin.integrations.jiraProjects.contentOf',
                    'Content of {{project}}',
                    { project: project.name }
                  )}
                  className={SELECT_CLASS}
                >
                  <option value="">
                    {t(
                      'admin.integrations.jiraProjects.contentDefault',
                      'Content: as the integration'
                    )}
                  </option>
                  {CONTENT_TRUST.map(content => (
                    <option key={content} value={content}>
                      {contentTrustLabel(t, content)}
                    </option>
                  ))}
                </select>
              </li>
            );
          })}
        </ul>
      )}
      {rows.length > limit && (
        <button
          type="button"
          onClick={() => setLimit(limit + PAGE_SIZE)}
          className={`${SECONDARY_BUTTON_CLASS} mt-2`}
        >
          {t('admin.integrations.jiraProjects.more', 'Show more ({{count}} left)', {
            count: rows.length - limit
          })}
        </button>
      )}
    </section>
  );
}
