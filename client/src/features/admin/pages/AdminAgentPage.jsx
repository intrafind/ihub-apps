// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { fetchAgentOverview, resumeAgent, withdrawAgentConsent } from '../../../api';
import { useAnnounce } from '../../../shared/announce/AnnouncerProvider';
import Badge from '../../../shared/components/Badge';
import ConfirmDialog from '../../../shared/components/ConfirmDialog';
import AdminBreadcrumb from '../components/AdminBreadcrumb';
import AdminLoadError from '../components/AdminLoadError';
import PauseAgentDialog from '../components/PauseAgentDialog';
import AgentActivityRows from '../components/agents/AgentActivityRows';
import AgentChangesPanel from '../components/agents/AgentChangesPanel';
import OwnerlessAgentCard from '../components/agents/OwnerlessAgentCard';
import { isOwnerless, kindLabel, ownerLabel } from '../components/agents/agentOverviewFormat';
import { causeText, problemTone, solverText } from '../components/agents/agentProblemFormat';
import { SECONDARY_BUTTON_CLASS } from '../components/formStyles';
import { useConfirmAction } from '../hooks/useConfirmAction';
import { errorMessage, formatDateTime } from '../../tasks/utils/taskFormat';
import { ADMIN_AGENTS_PATH, providedAgentEditPath } from '../../agents/utils/agentRoutes';

/** A titled card of the page. */
function Card({ title, children, testId }) {
  return (
    <section className="rounded-lg border border-line bg-surface p-5" data-testid={testId}>
      <h2 className="text-lg font-semibold text-fg">{title}</h2>
      {children}
    </section>
  );
}

/** One line of a card: what, how it is, and an optional badge or button. */
function Row({ label, children, aside }) {
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-1 py-3">
      <dt className="w-full text-sm font-medium text-fg sm:w-40 sm:flex-none">{label}</dt>
      <dd className="min-w-0 flex-1 text-sm text-fg-secondary">{children}</dd>
      {aside && <dd className="flex flex-wrap gap-2">{aside}</dd>}
    </div>
  );
}

const ROWS = 'mt-2 divide-y divide-line';

/** How the agent starts: by a person, and by the scheduled tasks and webhooks that use it. */
function startsText(t, starts, language) {
  const parts = [t('admin.agents.page.byPerson')];
  if (starts.activeTasks > 0) {
    parts.push(t('admin.agents.page.tasks', { count: starts.activeTasks }));
  }
  if (starts.webhooks > 0) parts.push(t('admin.agents.page.webhooks', { count: starts.webhooks }));
  if (starts.pausedTasks > 0) {
    parts.push(t('admin.agents.page.pausedTasks', { count: starts.pausedTasks }));
  }
  if (starts.nextRunAt) {
    parts.push(
      t('admin.agents.page.nextRun', { when: formatDateTime(starts.nextRunAt, language) })
    );
  }
  return parts.join(' · ');
}

/**
 * Admin → Agents → one agent (`/admin/agents/:agentId`): its state, what it can
 * reach, what it changed and its versions, with **Pause** and the withdrawal of
 * "act without asking". It opens for every agent, a private one included, and
 * never shows its instructions, memory or chats.
 */
export default function AdminAgentPage() {
  const { agentId } = useParams();
  // Another agent starts afresh: nothing of the one before stays on screen.
  return <AgentPage key={agentId} agentId={agentId} />;
}

function AgentPage({ agentId }) {
  const { t, i18n } = useTranslation();
  const language = i18n.language;
  const announce = useAnnounce();
  const headingRef = useRef(null);
  const [agent, setAgent] = useState(null);
  const [error, setError] = useState(null);
  const [pausing, setPausing] = useState(false);
  const { requestConfirm, dialogProps } = useConfirmAction();

  const load = useCallback(async () => {
    try {
      setAgent(await fetchAgentOverview(agentId, language));
      setError(null);
    } catch (err) {
      setError(errorMessage(err, t('admin.agents.page.loadError')));
    }
  }, [agentId, language, t]);

  useEffect(() => {
    void load();
  }, [load]);

  if (error && !agent) {
    return (
      <AdminLoadError title={t('admin.agents.page.loadError')} message={error} framed={false} />
    );
  }
  if (!agent) {
    return <p className="p-8 text-sm text-fg-muted">{t('admin.agents.loading')}</p>;
  }

  const { reach, consent, starts, paused } = agent;

  function confirmResume() {
    requestConfirm({
      title: t('admin.agents.resume.title', { name: agent.name }),
      message: t('admin.agents.resume.text'),
      confirmLabel: t('admin.agents.resume.confirm'),
      focusAfterSuccess: headingRef,
      action: async () => {
        await resumeAgent(agent.id);
        await load();
      }
    });
  }

  function confirmWithdraw() {
    requestConfirm({
      title: t('admin.agents.page.withdraw.title', { name: agent.name }),
      message: t('admin.agents.page.withdraw.text'),
      consequences: [
        t(
          agent.kind === 'provided'
            ? 'admin.agents.page.withdraw.againAdmin'
            : 'admin.agents.page.withdraw.againOwner'
        )
      ],
      confirmLabel: t('admin.agents.page.withdraw.confirm'),
      danger: true,
      focusAfterSuccess: headingRef,
      action: async () => {
        await withdrawAgentConsent(agent.id);
        await load();
        announce(t('admin.agents.page.withdraw.done'));
      }
    });
  }

  return (
    <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-8" data-testid="admin-agent-page">
      <AdminBreadcrumb
        crumbs={[
          { label: t('admin.agents.title'), href: ADMIN_AGENTS_PATH },
          { label: agent.name }
        ]}
      />
      <div className="mb-6 sm:flex sm:items-start sm:gap-4">
        <div className="min-w-0 sm:flex-auto">
          <h1
            ref={headingRef}
            tabIndex={-1}
            className="flex flex-wrap items-center gap-2 text-2xl font-semibold text-fg focus:outline-hidden focus-visible:ring-2 focus-visible:ring-focus rounded-sm"
          >
            {agent.name}
            {isOwnerless(agent) && (
              <Badge tone="danger">{t(`admin.agents.overview.owner.${agent.owner.state}`)}</Badge>
            )}
            {paused && <Badge tone="warning">{t('admin.agents.paused')}</Badge>}
          </h1>
          <p className="mt-2 text-sm text-fg-secondary">
            {[
              kindLabel(t, agent),
              ownerLabel(t, agent) && t('admin.agents.page.owner', { name: ownerLabel(t, agent) }),
              reach.ownIdentity && t('admin.agents.page.ownIdentity')
            ]
              .filter(Boolean)
              .join(' · ')}
          </p>
        </div>
        <div className="mt-4 flex flex-wrap gap-2 sm:mt-0 sm:flex-none">
          {agent.kind === 'provided' && (
            <Link to={providedAgentEditPath(agent.id)} className={SECONDARY_BUTTON_CLASS}>
              {t('admin.agents.edit')}
            </Link>
          )}
          {/* An agent without an owner starts again once it has one. */}
          {!paused?.noOwner && (
            <button
              type="button"
              onClick={() => (paused ? confirmResume() : setPausing(true))}
              className={SECONDARY_BUTTON_CLASS}
            >
              {t(paused ? 'admin.agents.resume.confirm' : 'admin.agents.pause.confirm')}
            </button>
          )}
        </div>
      </div>

      {error && (
        <div className="mb-6">
          <AdminLoadError
            title={t('admin.agents.page.reloadError')}
            message={error}
            onRetry={() => void load()}
            framed={false}
          />
        </div>
      )}

      {agent.canGetNewOwner && (
        <OwnerlessAgentCard agent={agent} focusAfter={headingRef} onChanged={load} />
      )}

      {paused && !paused.noOwner && (
        <p className="mb-6 rounded-lg border border-line bg-surface p-4 text-sm text-fg">
          {t(paused.pausedBy ? 'admin.agents.pausedBy' : 'admin.agents.pausedOn', {
            name: paused.pausedBy,
            when: formatDateTime(paused.pausedAt, language),
            reason: paused.reason
          })}
        </p>
      )}

      {agent.problems.length > 0 && (
        <ul
          className="mb-6 divide-y divide-line rounded-lg border border-l-4 border-line border-l-danger bg-surface"
          aria-label={t('admin.agents.attention.title')}
          data-testid="agent-problems"
        >
          {agent.problems.map(problem => (
            <li key={problem.kind} className="p-4 text-sm">
              <p className="flex flex-wrap items-center gap-2 text-fg">
                <Badge tone={problemTone(problem)}>
                  {t(`admin.agents.attention.kinds.${problem.kind}`)}
                </Badge>
                {causeText(t, problem)}
              </p>
              <p className="mt-1 text-fg-secondary">
                {t('admin.agents.attention.sinceAndSolver', {
                  when: formatDateTime(problem.since, language),
                  who: solverText(t, problem)
                })}
              </p>
            </li>
          ))}
        </ul>
      )}

      {agent.kind !== 'private' && (
        <div className="mb-6">
          <Card title={t('admin.agents.activity.last30')} testId="agent-activity">
            <dl className={ROWS}>
              <AgentActivityRows agentId={agent.id} Row={Row} />
            </dl>
          </Card>
        </div>
      )}

      <div className="grid items-start gap-6 lg:grid-cols-2">
        <Card title={t('admin.agents.page.reach')} testId="agent-reach">
          <dl className={ROWS}>
            {reach.systems.map(system => (
              <Row
                key={system.id}
                label={system.name}
                aside={
                  system.outside && (
                    <Badge tone="warning">{t('admin.agents.page.outsideContent')}</Badge>
                  )
                }
              >
                {system.available
                  ? t(`admin.agents.overview.effects.${system.effect}`)
                  : t('admin.agents.page.unavailable')}
              </Row>
            ))}
            {reach.systems.length === 0 && (
              <Row label={t('admin.agents.page.systems')}>
                {t('admin.agents.overview.noSystems')}
              </Row>
            )}
            <Row
              label={t('admin.agents.page.webSearch')}
              aside={
                reach.webSearch && (
                  <Badge tone="warning">{t('admin.agents.page.outsideContent')}</Badge>
                )
              }
            >
              {t(reach.webSearch ? 'admin.agents.page.on' : 'admin.agents.page.off')}
            </Row>
            {reach.projects > 0 && (
              <Row label={t('admin.agents.page.projects')}>{reach.projects}</Row>
            )}
            <Row label={t('admin.agents.page.subAgents')}>
              {t(reach.subAgents ? 'admin.agents.page.on' : 'admin.agents.page.off')}
            </Row>
            <Row label={t('admin.agents.page.starts')}>{startsText(t, starts, language)}</Row>
            <Row
              label={t('admin.agents.page.asking')}
              aside={
                consent?.current && (
                  <button
                    type="button"
                    onClick={confirmWithdraw}
                    className={SECONDARY_BUTTON_CLASS}
                    data-testid="withdraw-consent"
                  >
                    {t('admin.agents.page.withdraw.action')}
                  </button>
                )
              }
            >
              {consent?.current
                ? t(
                    consent.givenBy
                      ? 'admin.agents.page.withoutAskingBy'
                      : 'admin.agents.page.withoutAsking',
                    { name: consent.givenBy, when: formatDateTime(consent.givenAt, language) }
                  )
                : t('admin.agents.page.asks')}
            </Row>
          </dl>
        </Card>

        <Card title={t('admin.agents.page.about')} testId="agent-about">
          <dl className={ROWS}>
            <Row
              label={t('admin.agents.overview.columns.model')}
              aside={
                agent.model &&
                !agent.model.available && (
                  <Badge tone="danger">{t('admin.agents.page.modelMissing')}</Badge>
                )
              }
            >
              {agent.model?.name || t('admin.agents.overview.defaultModel')}
            </Row>
            <Row label={t('admin.agents.page.created')}>
              {formatDateTime(agent.createdAt, language)}
            </Row>
            <Row label={t('admin.agents.page.use')}>
              {agent.kind === 'private' ? (
                t('admin.agents.page.usePrivate')
              ) : (
                <Link
                  to={`/admin/runs?${new URLSearchParams({ agentId: agent.id })}`}
                  className="font-medium text-link underline hover:text-link-hover"
                >
                  {t('admin.agentChanges.runs')}
                </Link>
              )}
            </Row>
          </dl>
          <h3 className="mt-4 text-sm font-semibold text-fg">{t('admin.agents.page.versions')}</h3>
          <ul className="mt-2 divide-y divide-line">
            {agent.versions.map(version => (
              <li key={version.version} className="flex flex-wrap gap-x-4 py-2 text-sm">
                <span className="font-medium text-fg">
                  {t('admin.agents.page.version', { number: version.version })}
                </span>
                <span className="text-fg-secondary">
                  {[
                    formatDateTime(version.savedAt, language),
                    version.savedBy,
                    version.restoredFrom &&
                      t('admin.agents.page.restored', { number: version.restoredFrom })
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                </span>
              </li>
            ))}
          </ul>
        </Card>
      </div>

      <section className="mt-8">
        <h2 className="text-lg font-semibold text-fg">{t('admin.agentChanges.open')}</h2>
        <p className="mb-4 mt-1 max-w-3xl text-sm text-fg-secondary">
          {t('admin.agentChanges.intro')}
        </p>
        <AgentChangesPanel agentId={agent.id} />
      </section>

      {pausing && (
        <PauseAgentDialog
          agent={agent}
          canStopRuns
          onClose={() => setPausing(false)}
          onPaused={() => {
            setPausing(false);
            void load();
          }}
        />
      )}
      <ConfirmDialog {...dialogProps} />
    </div>
  );
}
