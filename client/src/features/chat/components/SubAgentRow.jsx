// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useCallback, useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import Icon from '../../../shared/components/Icon';
import RunStateBadge from '../../../shared/components/RunStateBadge';
import { createStreamState, rebuildRunFromLedger } from '../../../../../shared/run/runReducer.js';
import { buildToolActivity } from '../../../../../shared/run/toolActivity.js';
import { activeLabel, subAgentSegment } from '../activityHeadline.js';
import { subAgentStateOf } from '../subAgentState.js';
import { useArtifactViewer } from '../contexts/ArtifactViewerContext';
import { useNow } from './ActivityProgress';

/** Test ids of the parts, for unit and end-to-end tests. */
export const SUB_AGENT_GROUP_TESTID = 'subagent-group';
export const SUB_AGENT_ROW_TESTID = 'subagent-row';

/** Ledger pages read for one sub-agent's steps, at most. */
const MAX_STEP_PAGES = 5;

/**
 * The steps of a sub-agent, read from its run's events when its row is opened
 * and folded with the chat's own reducer, so they read as the chat's rows do.
 *
 * @param {string} runId
 * @returns {Promise<Object[]>} the rows of its activity
 */
export async function loadSubAgentSteps(runId) {
  // Loaded when a row is opened: the chat's rows do not pull in the API client.
  const { fetchRunEvents } = await import('../../../api');
  const envelopes = [];
  let cursor = null;
  for (let page = 0; page < MAX_STEP_PAGES; page += 1) {
    const body = await fetchRunEvents(runId, { view: 'sse', ...(cursor ? { cursor } : {}) });
    const items = Array.isArray(body?.items) ? body.items : [];
    envelopes.push(...items);
    cursor = body?.nextCursor || null;
    if (!cursor || items.length === 0) break;
  }
  const state = rebuildRunFromLedger(createStreamState(runId), runId, envelopes);
  return buildToolActivity(state.runs[runId] || null)?.items || [];
}

/** Elapsed time as "1 min 5 s" / "12 s", in the reader's language. */
function elapsedText(t, ms) {
  const seconds = Math.max(0, Math.round(ms / 1000));
  if (seconds < 60) return t('chat.subAgent.elapsedSeconds', { count: seconds });
  return t('chat.subAgent.elapsedMinutes', {
    minutes: Math.floor(seconds / 60),
    seconds: seconds % 60
  });
}

/**
 * The sub-agents of an answer under one headline ("3 sub-agents · 2 done ·
 * 1 running"), one row each.
 *
 * @param {{items: Object[]}} props - the `delegate` rows
 */
export function SubAgentGroup({ items }) {
  const { t } = useTranslation();
  const segment = subAgentSegment(t, items);
  return (
    <li data-testid={SUB_AGENT_GROUP_TESTID}>
      <div className="flex min-w-0 flex-wrap items-center gap-x-1.5 py-0.5">
        <Icon name="user-group" size="sm" className="shrink-0 text-fg-muted" />
        <span className="font-medium text-fg">{segment.noun}</span>
        {segment.facts.map(fact => (
          <span key={fact.key} className="whitespace-nowrap text-fg-muted">
            <span aria-hidden="true">· </span>
            <span className="sr-only">, </span>
            {fact.text}
          </span>
        ))}
      </div>
      <ul className="mt-1 space-y-1">
        {items.map(item => (
          <SubAgentRow key={item.id} item={item} />
        ))}
      </ul>
    </li>
  );
}

/**
 * One sub-agent: a disclosure named by its task and state, with its state
 * badge and how long it ran; opened, it loads its steps. A finished one links
 * its report (opened in the workspace pane) and says how many questions it
 * left open; a call that started none says why, in the server's words.
 *
 * @param {{item: Object}} props - a `delegate` row of `buildToolActivity`
 */
export function SubAgentRow({ item }) {
  const { t } = useTranslation();
  const viewer = useArtifactViewer();
  const panelId = useId();
  const child = item.child || {};
  const state = subAgentStateOf(child);
  const running = state === 'running' || state === 'waiting';
  useNow(running);
  const [open, setOpen] = useState(false);
  const [steps, setSteps] = useState({ status: 'idle', items: [] });

  const refused = child.state === 'refused';
  const title = child.title || item.name || t('chat.subAgent.untitled', 'Sub-agent');
  const refusalText = refused
    ? t(`apiErrors.${child.refusal?.code}`, child.refusal?.title || '')
    : null;
  const startedAt = child.startedAt ? Date.parse(child.startedAt) : NaN;
  const elapsedMs = running
    ? Number.isFinite(startedAt)
      ? Date.now() - startedAt
      : null
    : Number.isFinite(item.durationMs)
      ? item.durationMs
      : null;
  const report = child.report || null;
  const openQuestions = Number.isInteger(child.openQuestions) ? child.openQuestions : 0;

  const load = useCallback(async () => {
    setSteps({ status: 'loading', items: [] });
    try {
      const items = await loadSubAgentSteps(child.runId);
      setSteps({ status: 'loaded', items });
    } catch (error) {
      setSteps({
        status: error?.code === 'JOURNAL_NOT_KEPT' ? 'gone' : 'error',
        items: []
      });
    }
  }, [child.runId]);

  const toggle = () => {
    const next = !open;
    setOpen(next);
    if (next && !refused && child.runId && steps.status !== 'loaded') void load();
  };

  const openReport = () => {
    if (!report || !viewer?.openArtifact) return;
    viewer.openArtifact({
      id: report.id,
      name: report.name,
      kind: 'document',
      mimeType: report.mimeType || 'text/markdown',
      stored: true
    });
  };

  return (
    <li data-testid={SUB_AGENT_ROW_TESTID} data-state={state} className="min-w-0">
      <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
        {refused ? (
          <span className="inline-flex min-w-0 items-start gap-1.5">
            <Icon name="minus-circle" size="sm" className="mt-px shrink-0 text-fg-muted" />
            <span className="min-w-0 break-words text-fg">{refusalText || title}</span>
          </span>
        ) : (
          <button
            type="button"
            onClick={toggle}
            aria-expanded={open}
            aria-controls={panelId}
            className="inline-flex min-w-0 items-start gap-1.5 rounded-sm py-0.5 text-start text-fg hover:underline focus:outline-hidden focus-visible:ring-2 focus-visible:ring-action-ring"
          >
            <Icon
              name="chevron-right"
              size="sm"
              className={`mt-px shrink-0 transition-transform motion-reduce:transition-none ${open ? 'rotate-90' : ''}`}
            />
            <span className="min-w-0 break-words">{title}</span>
          </button>
        )}
        <RunStateBadge state={state} />
        {elapsedMs !== null && (
          <span className="whitespace-nowrap text-fg-muted">{elapsedText(t, elapsedMs)}</span>
        )}
        {report && viewer?.openArtifact && (
          <button
            type="button"
            onClick={openReport}
            aria-label={t('chat.subAgent.openReportOf', { title })}
            data-testid="subagent-report"
            className="inline-flex items-center gap-1 rounded-sm px-1 font-medium text-action hover:underline focus:outline-hidden focus-visible:ring-2 focus-visible:ring-action-ring"
          >
            <Icon name="document-text" size="sm" className="shrink-0" />
            {t('chat.subAgent.report', 'Report')}
          </button>
        )}
        {openQuestions > 0 && (
          <span className="whitespace-nowrap text-fg-muted">
            {t('chat.subAgent.openQuestions', { count: openQuestions })}
          </span>
        )}
      </div>
      {open && !refused && (
        <div id={panelId} className="ms-5 mt-1">
          <SubAgentSteps steps={steps} running={running} onRetry={load} />
        </div>
      )}
    </li>
  );
}

/** The steps of an opened sub-agent: loading, failed (with Try again), none, or the list. */
function SubAgentSteps({ steps, running, onRetry }) {
  const { t } = useTranslation();
  if (steps.status === 'loading' || steps.status === 'idle') {
    return (
      <p className="text-fg-muted" aria-busy="true">
        {t('chat.subAgent.steps.loading', 'Loading steps…')}
      </p>
    );
  }
  if (steps.status === 'gone') {
    return <p className="text-fg-muted">{t('chat.subAgent.steps.gone')}</p>;
  }
  if (steps.status === 'error') {
    return (
      <p className="text-fg-muted">
        {t('chat.subAgent.steps.error', 'The steps could not be loaded.')}{' '}
        <button
          type="button"
          onClick={onRetry}
          className="rounded-sm font-medium text-action hover:underline focus:outline-hidden focus-visible:ring-2 focus-visible:ring-action-ring"
        >
          {t('chat.subAgent.steps.retry', 'Try again')}
        </button>
      </p>
    );
  }
  if (steps.items.length === 0) {
    return (
      <p className="text-fg-muted">
        {running ? t('chat.subAgent.steps.empty') : t('chat.subAgent.steps.none')}
      </p>
    );
  }
  return (
    <ol className="space-y-0.5 border-s border-line ps-3">
      {steps.items.map(step => (
        <li key={step.id} className="flex min-w-0 items-start gap-1.5">
          <Icon
            name={step.status === 'error' ? 'exclamation-circle' : 'check'}
            size="sm"
            className={`mt-px shrink-0 ${step.status === 'error' ? 'text-danger' : 'text-fg-muted'}`}
          />
          <span className="min-w-0 break-words text-fg-secondary">{stepLabel(t, step)}</span>
        </li>
      ))}
    </ol>
  );
}

/** What one step did, in the words of the chat's rows. */
function stepLabel(t, step) {
  if (step.kind === 'skill') return `${t('toolActivity.skillLabel')} ${step.name}`;
  if (step.kind === 'search' || step.kind === 'fetch') {
    return activeLabel(t, { ...step, status: 'running' }).replace(/…$/, '');
  }
  return step.name;
}

export default SubAgentRow;
