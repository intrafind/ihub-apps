// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import Icon from '../../../shared/components/Icon';
import RunStateBadge, { runStateLabel } from '../../../shared/components/RunStateBadge';
import { useAnnounce } from '../../../shared/announce/AnnouncerProvider';
import { createStreamState, rebuildRunFromLedger } from '../../../../../shared/run/runReducer.js';
import { buildToolActivity } from '../../../../../shared/run/toolActivity.js';
import { activeLabel, subAgentSegment } from '../activityHeadline.js';
import { subAgentStateOf } from '../subAgentState.js';
import { useArtifactViewer } from '../contexts/ArtifactViewerContext';
import { tokenPair } from '../context/chatTokens.js';
import { useNow } from './ActivityProgress';

/** Test ids of the parts, for unit and end-to-end tests. */
export const SUB_AGENT_GROUP_TESTID = 'subagent-group';
export const SUB_AGENT_ROW_TESTID = 'subagent-row';

/** Ledger pages read for one sub-agent's steps, at most. */
const MAX_STEP_PAGES = 20;

/** Errors that say the sub-agent's steps are no longer kept. */
const STEPS_GONE_CODES = new Set(['JOURNAL_NOT_KEPT', 'NOT_FOUND']);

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
    // The events route asks callers to follow the cursor, never the items: a
    // page can be empty while later ones are not.
    cursor = body?.nextCursor || null;
    if (!cursor) break;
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

/** From this many sub-agents on, the rows that are done fold behind one line. */
export const FOLD_DONE_FROM = 6;

/** Rows that need the reader come first; the others keep the order they started in. */
const NEEDS_READER = new Set(['waiting', 'failed']);

/**
 * How long the sub-agents of an answer took together and what they used, once
 * none of them works any more. They work side by side, so the time is from
 * the first start to the last end, not the sum.
 *
 * @param {Object[]} items - the `delegate` rows
 * @returns {{elapsedMs: number|null, tokens: number|null}|null} null while one works
 */
export function subAgentTotals(items) {
  let first = Infinity;
  let last = -Infinity;
  let longest = null;
  let tokens = null;
  for (const item of items) {
    const state = subAgentStateOf(item.child);
    if (state === 'running' || state === 'waiting') return null;
    const pair = tokenPair(item.child?.tokens);
    if (pair) tokens = (tokens || 0) + pair.inputTokens + pair.outputTokens;
    if (!Number.isFinite(item.durationMs)) continue;
    longest = Math.max(longest || 0, item.durationMs);
    const startedAt = Date.parse(item.child?.startedAt);
    if (Number.isFinite(startedAt)) {
      first = Math.min(first, startedAt);
      last = Math.max(last, startedAt + item.durationMs);
    }
  }
  const span = last > first ? last - first : null;
  return { elapsedMs: span !== null ? Math.max(span, longest || 0) : longest, tokens };
}

/**
 * Says to a screen reader when the sub-agents of an answer start working and
 * when the last one ended, with the group's headline. An answer that is only
 * read again says nothing. Called where the answer's activity is always
 * mounted, so a closed list still says the end and an opened one says no
 * second start.
 *
 * @param {Object[]} items - the `delegate` rows of the answer (may be empty)
 */
export function useSubAgentAnnouncements(items) {
  const { t } = useTranslation();
  const announce = useAnnounce();
  const working = items.filter(item =>
    ['running', 'waiting'].includes(subAgentStateOf(item.child))
  ).length;
  const beforeRef = useRef(null);
  const segment = items.length > 0 ? subAgentSegment(t, items) : null;
  const summary = segment ? [segment.noun, ...segment.facts.map(fact => fact.text)].join(', ') : '';
  useEffect(() => {
    const before = beforeRef.current;
    beforeRef.current = working;
    const started = working > 0 && !before;
    const ended = working === 0 && before > 0;
    if (summary && (started || ended)) announce(summary);
  }, [working, summary, announce]);
}

/**
 * The sub-agents of an answer under one headline ("3 sub-agents · 2 done ·
 * 1 running"), one row each. Rows that wait or failed come first. With many sub-agents the done ones fold behind "Show N done".
 * When none works any more, the headline also says how long they took
 * together and what they used.
 *
 * @param {Object} props
 * @param {Object[]} props.items - the `delegate` rows
 * @param {boolean} [props.counted] - the line above the list already counts the
 *   sub-agents and their states, so the group says only what that line lacks
 */
export function SubAgentGroup({ items, counted = false }) {
  const { t, i18n } = useTranslation();
  const listId = useId();
  const [showDone, setShowDone] = useState(false);
  const segment = subAgentSegment(t, items);
  const totals = subAgentTotals(items);
  const first = [];
  const rest = [];
  const done = [];
  const folds = items.length >= FOLD_DONE_FROM;
  for (const item of items) {
    const state = subAgentStateOf(item.child);
    if (NEEDS_READER.has(state)) first.push(item);
    else if (folds && state === 'done') done.push(item);
    else rest.push(item);
  }
  const shown = [...first, ...rest];
  // The line above the list counts the sub-agents once the answer ended; the
  // group then says only what that line lacks: the time and the tokens.
  const parts = counted ? [] : [{ key: 'noun', text: segment.noun }, ...segment.facts];
  if (totals?.elapsedMs >= 1000) {
    parts.push({
      key: 'time',
      testId: 'subagent-total-time',
      text: elapsedText(t, totals.elapsedMs)
    });
  }
  if (totals?.tokens != null) {
    parts.push({
      key: 'tokens',
      testId: 'subagent-total-tokens',
      text: t('chat.subAgent.tokens', {
        tokens: totals.tokens.toLocaleString(i18n?.language),
        defaultValue: '{{tokens}} tokens'
      })
    });
  }
  return (
    <li data-testid={SUB_AGENT_GROUP_TESTID}>
      {parts.length > 0 && (
        <div className="flex min-w-0 flex-wrap items-center gap-x-1.5 py-0.5">
          <Icon name="user-group" size="sm" className="shrink-0 text-fg-muted" />
          {parts.map((part, index) => (
            <span
              key={part.key}
              data-testid={part.testId}
              className={
                index === 0 && !counted ? 'font-medium text-fg' : 'whitespace-nowrap text-fg-muted'
              }
            >
              {index > 0 && (
                <>
                  <span aria-hidden="true">· </span>
                  <span className="sr-only">, </span>
                </>
              )}
              {part.text}
            </span>
          ))}
        </div>
      )}
      <ul id={listId} className="mt-1 space-y-1">
        {shown.map(item => (
          <SubAgentRow key={item.id} item={item} />
        ))}
        {showDone && done.map(item => <SubAgentRow key={item.id} item={item} />)}
      </ul>
      {done.length > 0 && (
        <button
          type="button"
          data-testid="subagent-done-toggle"
          onClick={() => setShowDone(value => !value)}
          aria-expanded={showDone}
          aria-controls={listId}
          className="mt-1 inline-flex min-h-6 items-center gap-1.5 rounded-sm py-0.5 font-medium text-action hover:underline focus:outline-hidden focus-visible:ring-2 focus-visible:ring-action-ring"
        >
          <Icon
            name="chevron-right"
            size="sm"
            className={`shrink-0 transition-transform motion-reduce:transition-none ${showDone ? 'rotate-90' : ''}`}
          />
          {showDone
            ? t('chat.subAgent.hideDone', 'Hide the done ones')
            : t('chat.subAgent.showDone', 'Show {{count}} done', { count: done.length })}
        </button>
      )}
    </li>
  );
}

/**
 * One sub-agent: a disclosure named by its task and state, with its state
 * badge and how long it ran; opened, it loads its steps. A finished one links
 * its report (opened in the workspace pane) and says how many points its
 * report lists as open; one that ended early says why, and a call that
 * started none says why, in the server's words.
 *
 * @param {{item: Object}} props - a `delegate` row of `buildToolActivity`
 */
export function SubAgentRow({ item }) {
  const { t, i18n } = useTranslation();
  const viewer = useArtifactViewer();
  const panelId = useId();
  const child = item.child || {};
  const state = subAgentStateOf(child);
  const running = state === 'running' || state === 'waiting';
  useNow(running);
  const [open, setOpen] = useState(false);
  const [steps, setSteps] = useState({ status: 'idle', items: [], loadedIn: null });

  const refused = child.state === 'refused';
  // It goes on after the answer: the strip above the composer follows it.
  const inBackground = child.state === 'background';
  // A shared chat keeps only the title and state of a sub-agent: its steps
  // are not shared, so its row does not open.
  const opens = !refused && Boolean(child.runId);
  const title = child.title || item.name || t('chat.subAgent.untitled', 'Sub-agent');
  // Why none started, in the server's word; without one, the text of its error code.
  const refusalText = refused
    ? (child.refusal?.reason &&
        t(`chat.subAgent.refusal.${child.refusal.reason}`, { defaultValue: '' })) ||
      t(`apiErrors.${child.refusal?.code}`, child.refusal?.title || '')
    : null;
  const startedAt = child.startedAt ? Date.parse(child.startedAt) : NaN;
  const elapsedMs = running
    ? Number.isFinite(startedAt)
      ? Date.now() - startedAt
      : null
    : Number.isFinite(item.durationMs)
      ? item.durationMs
      : null;
  const tokens = tokenPair(child.tokens);
  const report = child.report || null;
  const openQuestions = Number.isInteger(child.openQuestions) ? child.openQuestions : 0;
  // Why it ended without finishing, in the server's word; an unknown one shows no text.
  const reasonText = child.reason
    ? t(`chat.subAgent.reason.${child.reason}`, { defaultValue: '' })
    : '';

  // The row's name for a screen reader carries its state, which sighted
  // readers see beside it.
  const stateText = inBackground
    ? t('chat.subAgent.background', 'Continues in the background')
    : runStateLabel(t, state);

  const load = useCallback(async () => {
    setSteps({ status: 'loading', items: [], loadedIn: null });
    try {
      const items = await loadSubAgentSteps(child.runId);
      setSteps({ status: 'loaded', items, loadedIn: state });
    } catch (error) {
      setSteps({
        status: STEPS_GONE_CODES.has(error?.code) ? 'gone' : 'error',
        items: [],
        loadedIn: null
      });
    }
  }, [child.runId, state]);

  // Steps read while the sub-agent ran are read again when the row opens:
  // it may have taken more since, or ended.
  const fresh = steps.status === 'loaded' && !running && steps.loadedIn === state;
  // An open row whose sub-agent ended, or started waiting, reads its steps
  // again, so a finished one never shows what it had at the start.
  const stale = open && opens && steps.status === 'loaded' && steps.loadedIn !== state;
  useEffect(() => {
    if (stale) void load();
  }, [stale, load]);

  const toggle = () => {
    const next = !open;
    setOpen(next);
    if (next && opens && !fresh) void load();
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
        ) : !opens ? (
          <span className="min-w-0 break-words py-0.5 text-fg">{title}</span>
        ) : (
          <button
            type="button"
            onClick={toggle}
            aria-expanded={open}
            aria-controls={panelId}
            aria-label={stateText ? `${title}, ${stateText}` : undefined}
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
        {inBackground ? (
          <span
            data-testid="subagent-background"
            className="inline-flex items-center gap-1 whitespace-nowrap text-fg-muted"
          >
            <Icon name="clock" size="sm" className="shrink-0" aria-hidden="true" />
            {t('chat.subAgent.background', 'Continues in the background')}
          </span>
        ) : (
          <RunStateBadge state={state} />
        )}
        {reasonText && (
          <span data-testid="subagent-reason" className="min-w-0 break-words text-fg-secondary">
            {reasonText}
          </span>
        )}
        {elapsedMs !== null && !inBackground && !refused && (
          <span className="whitespace-nowrap text-fg-muted">{elapsedText(t, elapsedMs)}</span>
        )}
        {tokens && (
          <span data-testid="subagent-tokens" className="whitespace-nowrap text-fg-muted">
            {t('chat.subAgent.tokens', {
              tokens: (tokens.inputTokens + tokens.outputTokens).toLocaleString(i18n?.language),
              defaultValue: '{{tokens}} tokens'
            })}
          </span>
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
        {item?.approvedBy === 'review' && (
          <span data-testid="subagent-reviewed" className="whitespace-nowrap text-fg-muted">
            {t('toolActivity.approvedByReview', 'approved by the automatic review')}
          </span>
        )}
        {child.unanswered > 0 && (
          <span data-testid="subagent-unanswered" className="whitespace-nowrap text-fg-muted">
            {t('chat.subAgent.unanswered', '{{count}} questions not answered in time', {
              count: child.unanswered
            })}
          </span>
        )}
        {openQuestions > 0 && (
          <span className="whitespace-nowrap text-fg-muted">
            {t('chat.subAgent.openQuestions', { count: openQuestions })}
          </span>
        )}
      </div>
      {open && opens && (
        <div id={panelId} className="ms-5 mt-1">
          <SubAgentSteps steps={steps} onRetry={load} />
        </div>
      )}
    </li>
  );
}

/** The steps of an opened sub-agent: loading, failed (with Try again), none, or the list. */
function SubAgentSteps({ steps, onRetry }) {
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
        {steps.loadedIn === 'running' || steps.loadedIn === 'waiting'
          ? t('chat.subAgent.steps.empty')
          : t('chat.subAgent.steps.none')}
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
          {step.status === 'error' && (
            <span data-testid="subagent-step-failed" className="whitespace-nowrap text-danger">
              {t('chat.subAgent.steps.failed', 'Failed')}
            </span>
          )}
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
