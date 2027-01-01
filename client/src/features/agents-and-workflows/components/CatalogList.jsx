// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useEffect, useMemo, useState } from 'react';
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { apiClient } from '../../../api/client';
import { deleteUserWorkflow, duplicateUserWorkflow, fetchUserWorkflow } from '../../../api';
import { useAnnounce } from '../../../shared/announce/AnnouncerProvider';
import ConfirmDialog from '../../../shared/components/ConfirmDialog';
import Icon from '../../../shared/components/Icon';
import LoadingSpinner from '../../../shared/components/LoadingSpinner';
import useFavorites from '../../../shared/hooks/useFavorites';
import { resetChatId } from '../../../utils/chatId';
import { getLocalizedContent } from '../../../utils/localizeContent';
import useAgentTemplates from '../../agents/hooks/useAgentTemplates';
import { AGENTS_PATH } from '../../agents/utils/agentRoutes';
import { newAgentFromTemplatePath, templateText } from '../../agents/utils/agentTemplates';
import { setPendingChatStart } from '../../chat/startChatHandoff';
import StartPlaceField from '../../workflows/components/StartPlaceField';
import StartWorkflowModal from '../../workflows/components/StartWorkflowModal';
import UserWorkflowCard from '../../workflows/components/UserWorkflowCard';
import UserWorkflowShareDialog from '../../workflows/components/UserWorkflowShareDialog';
import WorkflowCard from '../../workflows/components/WorkflowCard';
import { useUserWorkflowList, useWorkflowList } from '../../workflows/hooks';
import { useStartPlace } from '../../workflows/hooks/useStartPlace';
import { chatStartOf } from '../../workflows/utils/workflowChatStart';
import { userWorkflowErrorMessage } from '../../workflows/utils/userWorkflowErrors';
import {
  FAVORITE_WORKFLOWS_KEY,
  getRecentWorkflowIds,
  recordWorkflowUsage,
  subscribeRecentWorkflows
} from '../../workflows/utils/workflowCatalog';
import { SHOW, catalogEntries, catalogSections } from '../utils/catalog';
import AgentCard from './AgentCard';

/** From this many agents and workflows on, the page offers a search. */
const SEARCH_FROM = 4;

/**
 * The list of the agents and workflows the viewer may use, in sections by
 * whose they are, with a filter, a search and what each card can do.
 *
 * @param {Object} props
 * @param {boolean} props.both - Agents and workflows are both on: shows the filter.
 * @param {boolean} props.agentsOn
 * @param {Object} props.agentList - From `useAgentList`.
 * @param {boolean} props.atAgentLimit
 * @param {Object|null} props.personalSettings - From `useUserWorkflowSettings`.
 * @param {boolean} props.personalLoading
 * @param {boolean} props.isAdmin
 */
export default function CatalogList({
  both,
  agentsOn,
  agentList,
  atAgentLimit,
  personalSettings,
  personalLoading,
  isAdmin
}) {
  const { t, i18n } = useTranslation();
  const language = i18n.language;
  const announce = useAnnounce();
  const navigate = useNavigate();
  const location = useLocation();
  const [searchParams, setSearchParams] = useSearchParams();

  const workflowList = useWorkflowList();
  const personalList = useUserWorkflowList(t, Boolean(personalSettings));
  const templates = useAgentTemplates(agentsOn);

  const [query, setQuery] = useState('');
  const [starting, setStarting] = useState(null);
  const startPlace = useStartPlace(starting);
  const [sharing, setSharing] = useState(null);
  const [deleting, setDeleting] = useState(null);
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState(null);

  // One list of favorites and one of recently used ids: an id names an agent or a workflow.
  const { favorites, isFavorite, toggleFavorite } = useFavorites(FAVORITE_WORKFLOWS_KEY);
  const [recentIds, setRecentIds] = useState(() => getRecentWorkflowIds());
  useEffect(() => subscribeRecentWorkflows(() => setRecentIds(getRecentWorkflowIds())), []);

  // `/agents` starts on the agents, `/workflows` on everything.
  const defaultShow = location.pathname.startsWith(AGENTS_PATH) ? 'agents' : 'all';
  const wanted = searchParams.get('show');
  let show = 'all';
  if (both) show = SHOW.includes(wanted) ? wanted : defaultShow;
  const here = `${location.pathname}${location.search}`;

  const { agents } = agentList;
  const { workflows } = workflowList;
  const personal = personalSettings ? personalList.workflows : undefined;
  const entries = useMemo(
    () => catalogEntries({ agents, personal, workflows }, language),
    [agents, personal, workflows, language]
  );
  const sections = useMemo(
    () => catalogSections(entries, { show, query, favorites, recentIds, language }),
    [entries, show, query, favorites, recentIds, language]
  );

  const failed = [
    { ...agentList, id: 'agents' },
    { ...personalList, id: 'personal' },
    { ...workflowList, id: 'workflows' }
  ].filter(source => source.error);
  const loading =
    personalLoading || agentList.loading || workflowList.loading || personalList.loading;
  const failures = failed.map(source => source.error).join(' ');

  // A failed load is said through the page's one live region.
  useEffect(() => {
    if (failures) announce(failures);
  }, [failures, announce]);

  // Say how many match once the typing settles.
  const matchCount = query.trim() ? sections[0]?.entries.length || 0 : null;
  useEffect(() => {
    if (matchCount === null) return undefined;
    const timer = setTimeout(
      () => announce(t('agentsAndWorkflows.matches', '{{count}} found', { count: matchCount })),
      600
    );
    return () => clearTimeout(timer);
  }, [matchCount, announce, t]);

  const nameOf = workflow => getLocalizedContent(workflow.name, language) || workflow.id;

  const runPersonal = async workflow => {
    setActionError(null);
    try {
      const detail = await fetchUserWorkflow(workflow.id);
      setStarting({ workflow: { ...detail.workflow, id: workflow.id }, personal: true });
    } catch (err) {
      setActionError(userWorkflowErrorMessage(err, t));
    }
  };

  const duplicate = async workflow => {
    setActionError(null);
    try {
      const copy = await duplicateUserWorkflow(workflow.id);
      announce(
        t('workflows.personal.copied', 'Copied as {{name}}', { name: nameOf(copy || workflow) })
      );
      await personalList.refetch();
    } catch (err) {
      setActionError(userWorkflowErrorMessage(err, t));
    }
  };

  const confirmDelete = async () => {
    setBusy(true);
    setActionError(null);
    try {
      await deleteUserWorkflow(deleting.id);
      announce(t('workflows.personal.deleted', 'Deleted {{name}}', { name: nameOf(deleting) }));
      await personalList.refetch();
    } catch (err) {
      setActionError(userWorkflowErrorMessage(err, t));
    } finally {
      setDeleting(null);
      setBusy(false);
    }
  };

  const card = ({ kind, id, item }) => {
    const star = {
      showKind: both,
      isFavorite: isFavorite(id),
      onToggleFavorite: (_event, favoriteId) => toggleFavorite(favoriteId)
    };
    if (kind === 'agent') {
      return <AgentCard agent={item} onOpen={() => recordWorkflowUsage(id)} {...star} />;
    }
    if (kind === 'personal') {
      return (
        <UserWorkflowCard
          workflow={item}
          onRun={runPersonal}
          onEdit={workflow => navigate(`/workflows/mine/${encodeURIComponent(workflow.id)}`)}
          onShare={setSharing}
          onDuplicate={duplicate}
          onDelete={setDeleting}
          {...star}
        />
      );
    }
    return (
      <WorkflowCard
        workflow={item}
        onStart={workflow => setStarting({ workflow, personal: false })}
        onEdit={isAdmin ? () => navigate(`/admin/workflows/${id}/edit`) : undefined}
        {...star}
      />
    );
  };

  const headings = {
    favorites: t('workflows.list.favorites', 'Favorites'),
    recent: t('workflows.list.recent', 'Recently used'),
    yours: t('agentsAndWorkflows.sections.yours', 'Yours'),
    shared: t('agents.sharing.sharedWithYou'),
    provided: t('agents.provided.heading'),
    matches: t('agentsAndWorkflows.matches', '{{count}} found', { count: matchCount || 0 })
  };

  // What to say when nothing of the viewer's own is shown.
  const showsAgents = agentsOn && show !== 'workflows';
  const canCreateWorkflow = Boolean(personalSettings?.canCreate) && show !== 'agents';
  const hasOwn = sections.some(section => section.id === 'yours');
  const invites =
    !loading &&
    failed.length === 0 &&
    !query.trim() &&
    !hasOwn &&
    (showsAgents || canCreateWorkflow);
  const isEmpty = !loading && failed.length === 0 && !query.trim() && sections.length === 0;

  if (loading && entries.length === 0) {
    return (
      <div className="flex justify-center py-12">
        <LoadingSpinner message={t('agents.list.loading')} />
      </div>
    );
  }

  return (
    <>
      {(both || entries.length >= SEARCH_FROM) && (
        <div className="mb-6 flex flex-wrap items-center justify-between gap-3">
          {both && (
            <fieldset className="inline-flex rounded-control border border-line-control bg-surface p-0.5">
              <legend className="sr-only">{t('workflows.personal.scope.label', 'Show')}</legend>
              {SHOW.map(value => (
                <button
                  key={value}
                  type="button"
                  aria-pressed={show === value}
                  onClick={() =>
                    setSearchParams(value === defaultShow ? {} : { show: value }, { replace: true })
                  }
                  data-testid={`show-${value}`}
                  className={`rounded-control px-3 py-1 text-sm focus:outline-hidden focus-visible:ring-2 focus-visible:ring-focus ${
                    show === value
                      ? 'bg-subtle-strong font-medium text-fg'
                      : 'text-fg-secondary hover:text-fg'
                  }`}
                >
                  {t(`agentsAndWorkflows.show.${value}`)}
                </button>
              ))}
            </fieldset>
          )}
          {entries.length >= SEARCH_FROM && (
            <div className="relative w-full sm:w-80">
              <span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-fg-muted">
                <Icon name="search" size="sm" />
              </span>
              <input
                type="search"
                value={query}
                onChange={event => setQuery(event.target.value)}
                placeholder={t('agentsAndWorkflows.search', 'Search by name or description')}
                aria-label={t('agentsAndWorkflows.search', 'Search by name or description')}
                className="block w-full rounded-control border border-line-control bg-surface py-2 pl-9 pr-3 text-sm text-fg placeholder:text-fg-muted focus:outline-hidden focus:ring-2 focus:ring-focus"
                autoComplete="off"
                data-testid="workflows-search"
              />
            </div>
          )}
        </div>
      )}

      {atAgentLimit && show !== 'workflows' && (
        <p className="mb-4 text-sm text-warning">
          {t('agents.list.limitReached', { limit: agentList.limit })}
        </p>
      )}

      {failed.map(source => (
        <div
          key={source.id}
          className="mb-4 flex flex-wrap items-center gap-3 rounded-lg border border-danger/30 bg-danger-subtle px-4 py-3 text-sm text-danger-strong"
        >
          <span className="flex-1">{source.error}</span>
          <button
            type="button"
            onClick={source.refetch}
            className="font-medium underline hover:no-underline"
          >
            {t('common.retry')}
          </button>
        </div>
      ))}

      {actionError && <p className="mb-4 text-sm text-danger">{actionError}</p>}

      {invites && (
        <div className="mb-8 rounded-xl border border-dashed border-line p-8 text-center">
          <h2 className="text-base font-semibold text-fg">
            {t(
              showsAgents && canCreateWorkflow
                ? 'agentsAndWorkflows.emptyTitle'
                : showsAgents
                  ? 'agents.list.emptyTitle'
                  : 'workflows.personal.empty.title'
            )}
          </h2>
          {showsAgents && (
            <p className="mx-auto mt-2 max-w-xl text-sm text-fg-tertiary">
              {t('agents.list.emptyText')}
            </p>
          )}
          {canCreateWorkflow && (
            <p className="mx-auto mt-2 max-w-xl text-sm text-fg-tertiary">
              {t('workflows.personal.empty.body')}
            </p>
          )}
          {showsAgents &&
            !atAgentLimit &&
            templates.map(template => (
              <p key={template.id} className="mt-3 text-sm">
                <Link
                  to={newAgentFromTemplatePath(template.id)}
                  className="text-primary-fg underline hover:no-underline"
                >
                  {t('agents.templates.startFrom', { name: templateText(template, 'name', t) })}
                </Link>
              </p>
            ))}
        </div>
      )}

      {isEmpty && !invites && (
        <div className="py-12 text-center">
          <h2 className="mb-2 text-lg font-medium text-fg">
            {t('workflows.emptyState.available.title', 'No workflows available yet')}
          </h2>
          <p className="mx-auto max-w-md text-fg-muted">
            {isAdmin
              ? t('workflows.emptyState.available.bodyAdmin')
              : t('workflows.emptyState.available.bodyUser')}
          </p>
        </div>
      )}

      {sections.map(section => (
        <section
          key={section.id}
          aria-labelledby={`workflows-group-${section.id}`}
          className="mb-8 last:mb-0"
          data-testid={`workflows-group-${section.id}`}
        >
          <h2
            id={`workflows-group-${section.id}`}
            className="mb-3 text-sm font-semibold text-fg-muted"
          >
            {headings[section.id]}
          </h2>
          {section.entries.length > 0 ? (
            <ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
              {section.entries.map(entry => (
                <li key={`${entry.kind}-${entry.id}`}>{card(entry)}</li>
              ))}
            </ul>
          ) : (
            <p className="text-sm text-fg-muted">
              {t('agentsAndWorkflows.noMatches', 'Nothing matches your search.')}
            </p>
          )}
        </section>
      ))}

      <StartWorkflowModal
        workflow={starting?.workflow || null}
        isOpen={Boolean(starting)}
        onClose={() => setStarting(null)}
        modelChoice={startPlace.place === 'run'}
        footerNote={
          startPlace.apps.length > 0 && (
            <StartPlaceField
              apps={startPlace.apps}
              place={startPlace.place}
              appId={startPlace.appId}
              onChange={startPlace.choose}
            />
          )
        }
        startRequest={
          startPlace.place === 'chat'
            ? async inputs => ({ data: { inputs } })
            : starting?.personal
              ? initialData =>
                  apiClient.post(
                    `/user-workflows/${encodeURIComponent(starting.workflow.id)}/executions`,
                    { initialData }
                  )
              : undefined
        }
        onStarted={data => {
          recordWorkflowUsage(starting.workflow.id);
          setStarting(null);
          if (data.inputs) {
            const { appId } = startPlace;
            // A new chat, also where the app would reopen the one this tab holds.
            resetChatId(appId);
            setPendingChatStart({
              appId,
              workflow: chatStartOf(starting.workflow, data.inputs, language, t)
            });
            navigate(`/apps/${encodeURIComponent(appId)}`);
            return;
          }
          navigate(`/workflows/runs/${data.executionId}`, { state: { from: here } });
        }}
      />

      {sharing && (
        <UserWorkflowShareDialog
          workflow={sharing}
          onClose={() => setSharing(null)}
          onSaved={() => {
            setSharing(null);
            void personalList.refetch();
          }}
        />
      )}

      <ConfirmDialog
        isOpen={Boolean(deleting)}
        danger
        irreversible
        busy={busy}
        title={t('workflows.personal.confirmDelete', 'Delete workflow "{{name}}"?', {
          name: deleting ? nameOf(deleting) : ''
        })}
        message={t('workflows.personal.confirmDeleteBody')}
        confirmLabel={t('workflows.personal.actions.delete', 'Delete')}
        onConfirm={confirmDelete}
        onDeny={() => setDeleting(null)}
      />
    </>
  );
}
