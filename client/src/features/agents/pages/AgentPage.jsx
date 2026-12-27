// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useCallback, useEffect, useId, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import Icon from '../../../shared/components/Icon';
import Tabs from '../../../shared/components/Tabs';
import { useAnnounce } from '../../../shared/announce/AnnouncerProvider';
import ConfirmDialog from '../../../shared/components/ConfirmDialog';
import AgentUserSettings from '../components/AgentUserSettings';
import NotFound from '../../../pages/error/NotFound';
import {
  deleteAgent,
  fetchAgent,
  fetchAgentChats,
  fetchAgentFeed,
  fetchAgentShareTargets,
  handOverAgent
} from '../../../api';
import { errorMessage } from '../../tasks/utils/taskFormat';
import AgentAvatar from '../components/AgentAvatar';
import AgentChatEntry from '../components/AgentChatEntry';
import AgentMemoryPanel from '../components/AgentMemoryPanel';
import AgentLessonsPanel from '../components/AgentLessonsPanel';
import AgentScheduledTasks from '../components/AgentScheduledTasks';
import UnattendedConsentCard from '../components/UnattendedConsentCard';
import AgentPausedNotice from '../components/AgentPausedNotice';
import AgentShareDialog from '../components/AgentShareDialog';
import HandOverAgentDialog from '../components/HandOverAgentDialog';
import AgentLoadError from '../components/AgentLoadError';
import {
  AGENTS_PATH,
  AGENT_TABS,
  NEEDS_YOU_STATES,
  agentEditPath,
  newAgentChatPath
} from '../utils/agentRoutes';
import { isAgentId } from '../../../../../shared/agentDefinition.js';
import { GOAL_RUNS_FEATURE } from '../../../../../shared/goalRuns.js';
import { AGENT_LEARNING_FEATURE } from '../../../../../shared/agentLearning.js';
import useFeatureFlags from '../../../shared/hooks/useFeatureFlags';

/** A list of chats of the agent, loaded when its tab opens. */
function ChatList({ agentId, load, empty, showAction }) {
  const { t } = useTranslation();
  const [state, setState] = useState({ items: null, error: null });
  const announce = useAnnounce();

  useEffect(() => {
    let cancelled = false;
    load(agentId)
      .then(page => !cancelled && setState({ items: page.items, error: null }))
      .catch(err => !cancelled && setState({ items: [], error: errorMessage(err) }));
    return () => {
      cancelled = true;
    };
  }, [agentId, load]);

  // A failed load is said through the page's one live region.
  useEffect(() => {
    if (state.error) announce(state.error);
  }, [state.error, announce]);

  if (state.error) {
    return <p className="text-sm text-danger-strong">{state.error}</p>;
  }
  if (!state.items) {
    return <p className="text-sm text-fg-muted">{t('agents.list.loading')}</p>;
  }
  if (state.items.length === 0) {
    return <p className="text-sm text-fg-tertiary">{empty}</p>;
  }
  return (
    <ul className="space-y-3">
      {state.items.map(entry => (
        <AgentChatEntry
          key={entry.chatId}
          agentId={agentId}
          entry={entry}
          showAction={showAction}
        />
      ))}
    </ul>
  );
}

/**
 * `/agents/:agentId` — one agent: what it is for, what waits for the person,
 * a box to give it a task, and the tabs Activity, Chats, Scheduled and Memory
 * (the tab is in the address as `?tab=`). Feature `agents`.
 */
export default function AgentPage() {
  const { agentId } = useParams();
  const { t } = useTranslation();
  const navigate = useNavigate();
  const baseId = useId();
  const [searchParams, setSearchParams] = useSearchParams();
  // Keyed by the agent: another agent's page starts empty without a reset.
  const [loaded, setLoaded] = useState({ agentId: null, agent: null, failed: null });
  const [attempt, setAttempt] = useState(0);
  const [needsYou, setNeedsYou] = useState([]);
  const [task, setTask] = useState('');
  // Work until done (feature `goalRuns`): the task goes to the chat as a goal.
  const featureFlags = useFeatureFlags();
  const goalRunsFeature = featureFlags.isEnabled(GOAL_RUNS_FEATURE, false);
  // Agents that learn (feature `agentLearning`): a Lessons tab for the owner.
  const learningFeature = featureFlags.isEnabled(AGENT_LEARNING_FEATURE, false);
  const [untilDone, setUntilDone] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState(null);
  const [sharing, setSharing] = useState(false);
  const [handingOver, setHandingOver] = useState(false);
  const announce = useAnnounce();

  const requestedTab = searchParams.get('tab');
  const ownAgent = loaded.agentId === agentId ? loaded.agent : null;
  // Only the owner's view carries `learning`: the Lessons tab is theirs.
  const visibleTabs = AGENT_TABS.filter(
    id => id !== 'lessons' || (learningFeature && ownAgent?.learning !== undefined)
  );
  const tab = visibleTabs.includes(requestedTab) ? requestedTab : AGENT_TABS[0];

  useEffect(() => {
    if (!isAgentId(agentId)) return undefined;
    let cancelled = false;
    fetchAgent(agentId)
      .then(found => !cancelled && setLoaded({ agentId, agent: found, failed: null }))
      .catch(err => {
        if (cancelled) return;
        // Only a 404 is a missing agent; anything else can be tried again.
        const failed = err?.status === 404 ? 'notFound' : 'error';
        setLoaded({ agentId, agent: null, failed });
      });
    fetchAgentFeed(agentId, { limit: 50 })
      .then(
        page =>
          !cancelled &&
          setNeedsYou(
            page.items.filter(
              // A goal that goes on in a new run by itself waits for nobody yet.
              entry => NEEDS_YOU_STATES.includes(entry.endState) && !entry.continues
            )
          )
      )
      .catch(() => !cancelled && setNeedsYou([]));
    return () => {
      cancelled = true;
    };
  }, [agentId, attempt]);

  const loadFeed = useCallback(id => fetchAgentFeed(id, { limit: 50 }), []);
  const loadChats = useCallback(id => fetchAgentChats(id, { limit: 50 }), []);

  if (!isAgentId(agentId)) return <NotFound />;
  if (loaded.agentId === agentId && loaded.failed === 'notFound') return <NotFound />;
  if (loaded.agentId === agentId && loaded.failed) {
    return (
      <AgentLoadError
        onRetry={() => {
          setLoaded({ agentId: null, agent: null, failed: null });
          setAttempt(value => value + 1);
        }}
      />
    );
  }
  const agent = loaded.agentId === agentId ? loaded.agent : null;
  // A fixed agent runs its procedure once per message: it offers no goal.
  const goalRunsEnabled = goalRunsFeature && agent?.mode !== 'fixed';
  if (!agent) {
    return (
      <div className="min-h-full px-4 sm:px-6 py-8">
        <p className="max-w-5xl mx-auto text-sm text-fg-muted">{t('agents.list.loading')}</p>
      </div>
    );
  }

  const selectTab = id => {
    const next = new URLSearchParams(searchParams);
    if (id === AGENT_TABS[0]) next.delete('tab');
    else next.set('tab', id);
    setSearchParams(next, { replace: true });
  };

  function startTask(event) {
    event.preventDefault();
    // A paused share or agent starts nothing, also from the keyboard.
    if (agent.suspended || agent.paused) return;
    const message = task.trim();
    navigate(
      newAgentChatPath(agent.id, message || undefined, {
        goal: goalRunsEnabled && untilDone && Boolean(message)
      })
    );
  }

  async function remove() {
    setDeleting(true);
    setDeleteError(null);
    try {
      await deleteAgent(agent.id);
      navigate(AGENTS_PATH);
    } catch (err) {
      setDeleteError(errorMessage(err, t('agents.delete.failed')));
      setDeleting(false);
    }
  }

  const isProvided = agent.access === 'provided';
  // Named in the chat access of its own identity, without using the agent.
  const readsOnly = agent.access === 'chatAccess';
  // Someone the agent is shared with, or a person a provided agent is for: neither changes it.
  const isMember = agent.access === 'use' || isProvided || readsOnly;
  const counts = agent.counts || {};
  const consequences = [
    t('agents.delete.chats', { count: counts.chats || 0 }),
    ...(counts.scheduledRuns
      ? [t('agents.delete.scheduledRuns', { count: counts.scheduledRuns })]
      : []),
    ...(counts.memory ? [t('agents.delete.memory')] : []),
    // Tasks are not deleted: they are paused and no longer run as the agent.
    ...(counts.tasks ? [t('agents.delete.tasks', { count: counts.tasks })] : []),
    t('agents.delete.versions')
  ];

  const tabs = visibleTabs.map(id => ({ id, label: t(`agents.page.tabs.${id}`) }));

  return (
    <div className="min-h-full px-4 sm:px-6 py-8">
      <div className="max-w-5xl mx-auto">
        <Link
          to={AGENTS_PATH}
          className="inline-flex items-center gap-1 text-sm text-fg-tertiary hover:text-primary-fg"
        >
          <Icon name="chevron-left" size="sm" />
          {t('agents.editor.backToList')}
        </Link>

        <div className="mt-3 flex flex-wrap items-start gap-4">
          <AgentAvatar agent={agent} size="lg" />
          <div className="min-w-0 flex-1">
            <h1 className="text-2xl font-semibold text-fg break-words">{agent.name}</h1>
            {agent.description && (
              <p className="mt-1 text-sm text-fg-tertiary break-words">{agent.description}</p>
            )}
            <p className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-fg-tertiary">
              {!readsOnly && (
                <span className="inline-flex items-center gap-1">
                  <Icon name="user" size="xs" />
                  {t('agents.runsAsYou')}
                </span>
              )}
              {(isProvided || readsOnly) && (
                <span className="inline-flex items-center gap-1" data-testid="agent-provided">
                  <Icon name="shield-check" size="xs" />
                  {t('agents.provided.label')}
                </span>
              )}
              {agent.hasOwnIdentity && (
                <span className="inline-flex items-center gap-1" data-testid="agent-own-identity">
                  <Icon name="cpu-chip" size="xs" />
                  {t('agents.identity.scheduledRunsAsItself')}
                </span>
              )}
              {agent.access === 'use' && agent.owner?.name && (
                <span className="inline-flex items-center gap-1" data-testid="agent-shared-by">
                  <Icon name="user-group" size="xs" />
                  {t('agents.sharing.sharedBy', { name: agent.owner.name })}
                </span>
              )}
              {!isMember && agent.shares?.length > 0 && (
                <span className="inline-flex items-center gap-1" data-testid="agent-shared-with">
                  <Icon name="user-group" size="xs" />
                  {t('agents.sharing.sharedWithCount', { count: agent.shares.length })}
                </span>
              )}
            </p>
          </div>
          {!isMember && (
            <div className="flex flex-wrap gap-2 w-full sm:w-auto">
              {agent.canShare && (
                <button
                  type="button"
                  onClick={() => setSharing(true)}
                  className="inline-flex items-center gap-2 px-3 py-2 rounded-lg text-sm font-medium border border-button-secondary-border bg-button-secondary text-button-secondary-fg hover:bg-button-secondary-hover"
                >
                  <Icon name="share" size="sm" />
                  {t('agents.sharing.share')}
                </button>
              )}
              <Link
                to={agentEditPath(agent.id)}
                className="inline-flex items-center gap-2 px-3 py-2 rounded-lg text-sm font-medium border border-button-secondary-border bg-button-secondary text-button-secondary-fg hover:bg-button-secondary-hover"
              >
                <Icon name="pencil" size="sm" />
                {t('common.edit')}
              </Link>
              {agent.canShare && (
                <button
                  type="button"
                  onClick={() => setHandingOver(true)}
                  data-testid="hand-over-agent"
                  className="inline-flex items-center gap-2 px-3 py-2 rounded-lg text-sm font-medium border border-button-secondary-border bg-button-secondary text-button-secondary-fg hover:bg-button-secondary-hover"
                >
                  <Icon name="user" size="sm" />
                  {t('agents.handOver.action')}
                </button>
              )}
              <button
                type="button"
                onClick={() => setConfirming(true)}
                className="inline-flex items-center gap-2 px-3 py-2 rounded-lg text-sm font-medium border border-danger/40 text-danger-strong hover:bg-danger-subtle"
              >
                <Icon name="trash" size="sm" />
                {t('common.delete')}
              </button>
            </div>
          )}
        </div>

        <AgentPausedNotice paused={agent.paused} className="mt-4" />

        {/* Without an owner, the notice above says it all. */}
        {isMember && !agent.paused?.noOwner && (
          <p
            className="mt-4 rounded-xl border border-line bg-surface-muted px-4 py-3 text-sm text-fg-secondary"
            data-testid="agent-member-note"
          >
            {readsOnly
              ? t('agents.identity.readerNote')
              : isProvided
                ? t(
                    agent.memoryScope === 'shared'
                      ? 'agents.provided.noteShared'
                      : 'agents.provided.note'
                  )
                : agent.suspended
                  ? t('agents.sharing.suspended')
                  : t(
                      agent.memoryScope === 'shared'
                        ? 'agents.sharing.memberNoteShared'
                        : 'agents.sharing.memberNote'
                    )}
          </p>
        )}
        {isProvided && agent.userSettableFields?.length > 0 && <AgentUserSettings agent={agent} />}

        <section className="mt-4 rounded-xl bg-surface-muted p-4">
          <h2 className="text-xs font-semibold uppercase tracking-wide text-fg-tertiary">
            {t('agents.page.goal')}
          </h2>
          <p className="mt-1 text-sm text-fg-emphasis whitespace-pre-wrap break-words">
            {agent.goal}
          </p>
        </section>

        {needsYou.length > 0 && (
          <section
            aria-labelledby={`${baseId}-needs-you`}
            className="mt-4 rounded-xl border border-warning/40 bg-warning-subtle p-4"
            data-testid="agent-needs-you"
          >
            <h2 id={`${baseId}-needs-you`} className="text-sm font-semibold text-warning">
              {t('agents.page.needsYou', { count: needsYou.length })}
            </h2>
            <ul className="mt-3 space-y-3">
              {needsYou.map(entry => (
                <AgentChatEntry key={entry.chatId} agentId={agent.id} entry={entry} showAction />
              ))}
            </ul>
          </section>
        )}

        {!readsOnly && (
          <form onSubmit={startTask} className="mt-4">
            <label htmlFor={`${baseId}-task`} className="block text-sm font-medium text-fg">
              {t('agents.page.taskLabel')}
            </label>
            <div className="mt-1 flex flex-col sm:flex-row gap-2">
              <textarea
                id={`${baseId}-task`}
                rows={2}
                value={task}
                onChange={e => setTask(e.target.value)}
                onKeyDown={e => {
                  if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) startTask(e);
                }}
                placeholder={t('agents.page.taskPlaceholder')}
                className="flex-1 rounded-lg border border-line-control bg-control text-fg px-3 py-2 text-sm focus:outline-hidden focus:border-focus focus:ring-2 focus:ring-focus"
              />
              <button
                type="submit"
                disabled={Boolean(agent.suspended || agent.paused)}
                className="inline-flex items-center justify-center gap-2 px-4 py-2 rounded-lg text-sm font-medium text-white bg-primary hover:bg-primary-hover sm:self-start disabled:opacity-50 disabled:cursor-not-allowed"
              >
                <Icon name={task.trim() ? 'send' : 'plus'} size="sm" />
                {task.trim() ? t('agents.page.start') : t('agents.page.newChat')}
              </button>
            </div>
            {goalRunsEnabled && (
              <label className="mt-2 inline-flex items-center gap-2 text-sm text-fg-secondary">
                <input
                  type="checkbox"
                  checked={untilDone}
                  onChange={e => setUntilDone(e.target.checked)}
                  data-testid="agent-task-until-done"
                  className="h-4 w-4 rounded border-line-control text-primary-fg focus:ring-focus"
                />
                {t('agents.goal.toggle')}
              </label>
            )}
          </form>
        )}

        <div className="mt-8">
          <Tabs
            tabs={tabs}
            activeId={tab}
            onChange={selectTab}
            ariaLabel={t('agents.page.tabsLabel')}
          />
          <div role="tabpanel" id={`tabpanel-${tab}`} aria-labelledby={`tab-${tab}`}>
            {tab === 'activity' && (
              <ChatList
                agentId={agent.id}
                load={loadFeed}
                empty={t('agents.page.activityEmpty')}
                showAction
              />
            )}
            {tab === 'chats' && (
              <ChatList agentId={agent.id} load={loadChats} empty={t('agents.page.chatsEmpty')} />
            )}
            {tab === 'scheduled' && (
              <>
                <AgentScheduledTasks agentId={agent.id} />
                {/* Only the owner's view carries the consent (null when none was given). */}
                {agent.unattendedConsent !== undefined && (
                  <UnattendedConsentCard
                    agentId={agent.id}
                    consent={agent.unattendedConsent}
                    updatedAt={agent.updatedAt || null}
                    onChange={consent =>
                      setLoaded(prev => ({
                        ...prev,
                        agent: { ...prev.agent, unattendedConsent: consent }
                      }))
                    }
                  />
                )}
              </>
            )}
            {tab === 'memory' && (
              <AgentMemoryPanel agentId={agent.id} ownNotes={agent.ownNotes === true} />
            )}
            {tab === 'lessons' && (
              <AgentLessonsPanel
                agent={agent}
                onAgentChange={saved =>
                  // A save that ends after the page moved to another agent changes nothing.
                  setLoaded(prev =>
                    prev.agent?.id === saved?.id
                      ? { ...prev, agent: { ...prev.agent, ...saved } }
                      : prev
                  )
                }
                onApplied={() =>
                  // An approval saved a new version of the agent: take it, so the
                  // next change of the settings names the version stored now.
                  fetchAgent(agent.id)
                    .then(fresh =>
                      setLoaded(prev =>
                        prev.agent?.id === fresh?.id ? { ...prev, agent: fresh } : prev
                      )
                    )
                    .catch(() => {})
                }
              />
            )}
          </div>
        </div>
      </div>

      {handingOver && (
        <HandOverAgentDialog
          agent={agent}
          fetchTargets={fetchAgentShareTargets}
          transfer={handOverAgent}
          onClose={() => setHandingOver(false)}
          onDone={owner => {
            announce(t('agents.handOver.done', { agent: agent.name, name: owner.name }));
            navigate(AGENTS_PATH);
          }}
        />
      )}

      {sharing && (
        <AgentShareDialog
          agent={agent}
          onClose={() => setSharing(false)}
          onSaved={saved => {
            setSharing(false);
            setLoaded(prev => ({
              ...prev,
              agent: { ...prev.agent, shares: saved?.shares || [] }
            }));
          }}
        />
      )}

      <ConfirmDialog
        isOpen={confirming}
        title={t('agents.delete.title', { name: agent.name })}
        message={t('agents.delete.message')}
        consequences={consequences}
        irreversible
        typedConfirmation={{ token: agent.name, label: t('agents.delete.typeName') }}
        confirmLabel={t('agents.delete.confirm')}
        busy={deleting}
        error={deleteError}
        danger
        onConfirm={remove}
        onDeny={() => {
          setConfirming(false);
          setDeleteError(null);
        }}
      />
    </div>
  );
}
