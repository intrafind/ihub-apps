// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import {
  approveAgentLesson,
  approveProvidedAgentLesson,
  checkAgentLesson,
  checkProvidedAgentLesson,
  collectAgentLessons,
  collectProvidedAgentLessons,
  fetchAgent,
  fetchAgentLessons,
  fetchProvidedAgent,
  fetchProvidedAgentLessons,
  rejectAgentLesson,
  rejectProvidedAgentLesson,
  updateAgent,
  updateProvidedAgent
} from '../../../api';
import { useAnnounce } from '../../../shared/announce/AnnouncerProvider';
import { errorMessage, formatDateTime, responseData } from '../../tasks/utils/taskFormat';
import { storedChatPath } from '../utils/chatPath';
import {
  AGENT_LEARNING_LIMITS,
  DEFAULT_AGENT_LEARNING
} from '../../../../../shared/agentLearning.js';

const buttonPrimary =
  'inline-flex items-center px-3 py-1.5 rounded-lg text-sm font-medium text-white bg-primary hover:bg-primary-hover disabled:opacity-60 focus:outline-hidden focus:ring-2 focus:ring-focus';
const buttonSecondary =
  'inline-flex items-center px-3 py-1.5 rounded-lg text-sm font-medium border border-button-secondary-border bg-button-secondary text-button-secondary-fg hover:bg-button-secondary-hover disabled:opacity-60 focus:outline-hidden focus:ring-2 focus:ring-focus';
/** The calls of the panel: an owner's own agent, or a provided agent under Admin → Agents. */
const OWN_API = Object.freeze({
  fetch: fetchAgentLessons,
  collect: collectAgentLessons,
  approve: approveAgentLesson,
  reject: rejectAgentLesson,
  check: checkAgentLesson,
  update: updateAgent,
  fetchAgent
});
const PROVIDED_API = Object.freeze({
  fetch: fetchProvidedAgentLessons,
  collect: collectProvidedAgentLessons,
  approve: approveProvidedAgentLesson,
  reject: rejectProvidedAgentLesson,
  check: checkProvidedAgentLesson,
  update: updateProvidedAgent,
  fetchAgent: fetchProvidedAgent
});

const inputClass =
  'mt-1 block w-24 rounded-lg border border-line-control bg-control text-fg px-2 py-1 text-sm focus:outline-hidden focus:border-focus focus:ring-2 focus:ring-focus';

/** How the colour of a check's verdict reads. */
const VERDICT_CLASS = {
  better: 'text-success',
  same: 'text-fg-secondary',
  worse: 'text-warning'
};

/**
 * How the panel looks for checks that run on the server: first every 5 s, then
 * less often, for as long as up to three checks of three runs and three check
 * tasks can take: they go one after the other, and each takes two answers side
 * by side and a grading, each with two minutes (3 x 6 x 4 min = 72 min), plus
 * some slack.
 */
const CHECK_WATCH_FIRST_MS = 5000;
const CHECK_WATCH_MAX_MS = 30_000;
const CHECK_WATCH_FOR_MS = 80 * 60 * 1000;

const textareaClass =
  'mt-1 block w-full rounded-lg border border-line-control bg-control text-fg px-2 py-1 text-sm focus:outline-hidden focus:border-focus focus:ring-2 focus:ring-focus';

/**
 * The owner's check tasks: requests the agent must handle well, which every
 * check of a lesson answers too. Saved with the learning settings.
 */
function CheckTasks({ tasks, saving, onSave }) {
  const { t } = useTranslation();
  const id = useId();
  const [request, setRequest] = useState('');
  const [expect, setExpect] = useState('');
  const max = AGENT_LEARNING_LIMITS.checkTasksMax;
  const full = tasks.length >= max;
  // The same request twice checks nothing more.
  const known = tasks.some(task => task.request === request.trim());

  async function add(event) {
    event.preventDefault();
    if (!request.trim() || full || known) return;
    const sentRequest = request;
    const sentExpect = expect;
    const saved = await onSave([...tasks, { request: request.trim(), expect: expect.trim() }]);
    if (saved) {
      // A next task typed while the save ran stays in the fields.
      setRequest(current => (current === sentRequest ? '' : current));
      setExpect(current => (current === sentExpect ? '' : current));
    }
  }

  return (
    <div className="mt-4 border-t border-line pt-4" data-testid="check-tasks">
      <h3 id={`${id}-title`} className="text-sm font-semibold text-fg">
        {t('agents.lessons.tasks.title')}
      </h3>
      <p className="mt-1 text-sm text-fg-secondary">{t('agents.lessons.tasks.intro', { max })}</p>
      {tasks.length === 0 ? (
        <p className="mt-2 text-sm text-fg-muted">{t('agents.lessons.tasks.none')}</p>
      ) : (
        <ol className="mt-2 space-y-2" aria-labelledby={`${id}-title`}>
          {tasks.map((task, index) => (
            <li
              key={task.request}
              className="flex items-start justify-between gap-3 rounded-lg border border-line px-3 py-2"
            >
              <div className="min-w-0 text-sm">
                <p className="text-xs font-medium text-fg-tertiary">
                  {t('agents.lessons.tasks.item', { number: index + 1 })}
                </p>
                <p className="whitespace-pre-wrap break-words text-fg">{task.request}</p>
                {task.expect && (
                  <p className="mt-0.5 break-words text-xs text-fg-secondary">
                    {t('agents.lessons.tasks.goodAnswer', { expect: task.expect })}
                  </p>
                )}
              </div>
              <button
                type="button"
                className={buttonSecondary}
                disabled={saving}
                aria-label={t('agents.lessons.tasks.removeLabel', { number: index + 1 })}
                onClick={() => onSave(tasks.filter((_, other) => other !== index))}
              >
                {t('agents.lessons.tasks.remove')}
              </button>
            </li>
          ))}
        </ol>
      )}
      {full ? (
        <p className="mt-2 text-xs text-fg-tertiary">{t('agents.lessons.tasks.full', { max })}</p>
      ) : (
        <form className="mt-3 space-y-2" onSubmit={add}>
          <div>
            <label
              htmlFor={`${id}-request`}
              className="block text-xs font-medium text-fg-secondary"
            >
              {t('agents.lessons.tasks.request')}
            </label>
            <textarea
              id={`${id}-request`}
              rows={2}
              maxLength={AGENT_LEARNING_LIMITS.checkTaskChars}
              value={request}
              aria-describedby={`${id}-request-hint`}
              onChange={event => setRequest(event.target.value)}
              className={textareaClass}
            />
            <p id={`${id}-request-hint`} className="mt-0.5 text-xs text-fg-tertiary">
              {t('agents.lessons.tasks.requestHint')}
            </p>
          </div>
          <div>
            <label htmlFor={`${id}-expect`} className="block text-xs font-medium text-fg-secondary">
              {t('agents.lessons.tasks.expect')}
            </label>
            <input
              id={`${id}-expect`}
              type="text"
              maxLength={AGENT_LEARNING_LIMITS.checkExpectChars}
              value={expect}
              aria-describedby={`${id}-expect-hint`}
              onChange={event => setExpect(event.target.value)}
              className={textareaClass}
            />
            <p id={`${id}-expect-hint`} className="mt-0.5 text-xs text-fg-tertiary">
              {t('agents.lessons.tasks.expectHint')}
            </p>
          </div>
          <button
            type="submit"
            className={buttonSecondary}
            disabled={saving || !request.trim() || known}
          >
            {t('agents.lessons.tasks.add')}
          </button>
        </form>
      )}
    </div>
  );
}

/**
 * The check of a proposal: whether the agent answered its earlier runs better
 * with the lesson, run by run, and a button to check it (again). `draft` is the
 * text being edited: a check is always of the proposed text, so it is not
 * shown as a check of an edit.
 */
function LessonCheck({ agentId, lesson, draft, api, provided, onChecked, onRunning }) {
  const { t, i18n } = useTranslation();
  const announce = useAnnounce();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const check = lesson.check;
  const checkedAt = check?.checkedAt ?? null;
  // "Being checked already": shown until a newer check than the one on screen comes in.
  const [runningSince, setRunningSince] = useState(undefined);
  const running = runningSince !== undefined && runningSince === checkedAt;
  const total = check ? (check.better || 0) + (check.same || 0) + (check.worse || 0) : 0;
  const edited = typeof draft === 'string' && draft.trim() !== lesson.text;

  async function run() {
    setBusy(true);
    setError(null);
    setRunningSince(undefined);
    try {
      const result = await api.check(agentId, lesson.id);
      announce(t('agents.lessons.check.done'));
      onChecked(result?.lesson);
    } catch (err) {
      const code = err?.code || responseData(err)?.code;
      if (code === 'LEARNING_BUSY') {
        // A check started with the proposal is still running: its result comes by itself.
        setRunningSince(checkedAt);
        onRunning?.({ id: lesson.id, checkedAt });
      } else {
        setError(errorMessage(err, t('agents.lessons.check.failedToStart')));
      }
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="mt-3 rounded-lg border border-line px-3 py-2" data-testid="lesson-check">
      <p className="text-xs font-semibold text-fg">{t('agents.lessons.check.title')}</p>
      {!check && <p className="mt-1 text-xs text-fg-secondary">{t('agents.lessons.check.none')}</p>}
      {check?.status === 'done' && (
        <>
          <p
            className={`mt-1 text-sm font-medium ${VERDICT_CLASS[check.verdict] || 'text-fg'}`}
            data-testid="lesson-check-verdict"
          >
            {t(`agents.lessons.check.verdict.${check.verdict}`, {
              better: check.better,
              worse: check.worse,
              total
            })}
          </p>
          <ul className="mt-1 space-y-0.5 text-xs text-fg-secondary">
            {check.cases.map((entry, index) => (
              <li key={`${entry.chatId || entry.task || 'run'}-${index}`}>
                {entry.task ? (
                  <span title={entry.taskText || undefined}>
                    {t('agents.lessons.check.taskLink', { number: entry.task })}
                  </span>
                ) : entry.chatId && !provided ? (
                  <Link
                    to={storedChatPath(agentId, entry.chatId)}
                    className="text-primary-fg hover:underline"
                  >
                    {t('agents.lessons.runLink', { number: index + 1 })}
                  </Link>
                ) : (
                  t('agents.lessons.runLink', { number: index + 1 })
                )}
                {': '}
                <span className={VERDICT_CLASS[entry.verdict]}>
                  {t(`agents.lessons.check.case.${entry.verdict}`)}
                </span>
                {entry.reason && <span> – {entry.reason}</span>}
                {entry.reason && entry.viaGovernance && (
                  <span className="text-fg-tertiary">
                    {' '}
                    ({t('agents.lessons.check.viaGovernance')})
                  </span>
                )}
              </li>
            ))}
          </ul>
          {check.tasksMissed > 0 && (
            <p className="mt-1 text-xs text-warning" data-testid="lesson-check-tasks-missed">
              {t('agents.lessons.check.tasksMissed', { count: check.tasksMissed })}
            </p>
          )}
        </>
      )}
      {check?.status === 'not_possible' && (
        <p className="mt-1 text-xs text-fg-secondary">
          {t(
            provided
              ? 'agents.lessons.check.notPossibleProvided'
              : 'agents.lessons.check.notPossible'
          )}
        </p>
      )}
      {check?.status === 'failed' && (
        <p className="mt-1 text-xs text-warning">{t('agents.lessons.check.failed')}</p>
      )}
      {check && (
        <p className="mt-1 text-xs text-fg-tertiary">
          {check.current
            ? t('agents.lessons.check.checkedAt', {
                when: formatDateTime(check.checkedAt, i18n.language)
              })
            : t('agents.lessons.check.outdated')}
        </p>
      )}
      {edited && (
        <p className="mt-1 text-xs text-warning">{t('agents.lessons.check.draftChanged')}</p>
      )}
      <p className="mt-1 text-xs text-fg-tertiary">{t('agents.lessons.check.hint')}</p>
      {running && (
        <p className="mt-1 text-xs text-fg-secondary">{t('agents.lessons.check.busy')}</p>
      )}
      {error && <p className="mt-1 text-xs text-danger-strong">{error}</p>}
      <button
        type="button"
        className={`mt-2 ${buttonSecondary}`}
        disabled={busy || edited}
        onClick={run}
      >
        {busy
          ? t('agents.lessons.check.running')
          : check
            ? t('agents.lessons.check.again')
            : t('agents.lessons.check.run')}
      </button>
    </div>
  );
}

/** One proposal: its text (editable before approving), why, and where it was seen. */
function Proposal({ agentId, lesson, onDecided, onChecked, onRunning, api, provided }) {
  const { t } = useTranslation();
  const announce = useAnnounce();
  const id = useId();
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState(lesson.text);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);

  async function decide(decision) {
    setBusy(true);
    setError(null);
    try {
      const result =
        decision === 'approve'
          ? await api.approve(agentId, lesson.id, editing ? text : undefined)
          : await api.reject(agentId, lesson.id);
      announce(t(decision === 'approve' ? 'agents.lessons.approved' : 'agents.lessons.rejected'));
      onDecided(result);
    } catch (err) {
      setError(errorMessage(err, t('agents.lessons.decideFailed')));
    } finally {
      setBusy(false);
    }
  }

  return (
    <li className="rounded-xl border border-line p-4" aria-labelledby={`${id}-text`}>
      <div className="flex flex-wrap items-center gap-2 text-xs">
        <span className="rounded-full bg-surface-muted px-2 py-0.5 font-medium text-fg-secondary">
          {t(`agents.lessons.kind.${lesson.kind}`)}
        </span>
        {lesson.critical && (
          <span className="rounded-full bg-danger-subtle px-2 py-0.5 font-medium text-danger-strong">
            {t('agents.lessons.critical')}
          </span>
        )}
      </div>
      {editing ? (
        <div className="mt-2">
          <label htmlFor={`${id}-edit`} className="sr-only">
            {t('agents.lessons.editLabel')}
          </label>
          <textarea
            id={`${id}-edit`}
            rows={3}
            value={text}
            maxLength={AGENT_LEARNING_LIMITS.lessonChars}
            onChange={event => setText(event.target.value)}
            className="block w-full rounded-lg border border-line-control bg-control text-fg px-3 py-2 text-sm focus:outline-hidden focus:border-focus focus:ring-2 focus:ring-focus"
          />
        </div>
      ) : (
        <p id={`${id}-text`} className="mt-2 text-sm font-medium text-fg">
          {lesson.text}
        </p>
      )}
      {lesson.why && <p className="mt-1 text-sm text-fg-secondary">{lesson.why}</p>}
      <p className="mt-2 text-xs text-fg-tertiary">
        {t('agents.lessons.seenIn', { count: lesson.seenInRuns })}
        {lesson.ownRuns.length > 0 && ': '}
        {lesson.ownRuns.map((run, index) => (
          <span key={`${run.chatId}-${run.endedAt}`}>
            {index > 0 && ', '}
            <Link
              to={storedChatPath(agentId, run.chatId)}
              className="text-primary-fg hover:underline"
            >
              {t('agents.lessons.runLink', { number: index + 1 })}
            </Link>
          </span>
        ))}
        {!provided && lesson.othersRuns > 0 && (
          <span> {t('agents.lessons.othersRuns', { count: lesson.othersRuns })}</span>
        )}
      </p>
      <p className="mt-1 text-xs text-fg-tertiary">
        {t(
          lesson.kind === 'instruction'
            ? 'agents.lessons.approveAddsInstruction'
            : 'agents.lessons.approveAddsMemory'
        )}
      </p>
      <LessonCheck
        agentId={agentId}
        lesson={lesson}
        draft={editing ? text : null}
        api={api}
        provided={provided}
        onChecked={onChecked}
        onRunning={onRunning}
      />
      {error && <p className="mt-2 text-sm text-danger-strong">{error}</p>}
      <div className="mt-3 flex flex-wrap gap-2">
        <button
          type="button"
          className={buttonPrimary}
          disabled={busy || (editing && !text.trim())}
          onClick={() => decide('approve')}
        >
          {t('agents.lessons.approve')}
        </button>
        {!editing && (
          <button
            type="button"
            className={buttonSecondary}
            disabled={busy}
            onClick={() => setEditing(true)}
          >
            {t('agents.lessons.edit')}
          </button>
        )}
        <button
          type="button"
          className={buttonSecondary}
          disabled={busy}
          onClick={() => decide('reject')}
        >
          {t('agents.lessons.reject')}
        </button>
      </div>
    </li>
  );
}

/**
 * The Lessons tab of an agent (feature `agentLearning`, owner only): whether
 * the agent learns from its runs, the lessons it proposes, and the ones it is
 * still counting. Nothing changes the agent until the owner approves.
 *
 * With `provided`, the same panel for a provided agent under Admin → Agents:
 * its publishers decide, the lessons are instructions only, and no run links
 * into the chats of the people who use it.
 *
 * @param {Object} props
 * @param {Object} props.agent - The agent as its owner sees it.
 * @param {(agent: Object) => void} props.onAgentChange - Called with the agent after a change.
 * @param {(result: Object) => void} [props.onApplied] - Called after an approval changed the
 *   agent (a new version), so a form on the same page can reload it.
 * @param {boolean} [props.provided]
 */
export default function AgentLessonsPanel({ agent, onAgentChange, onApplied, provided = false }) {
  const api = provided ? PROVIDED_API : OWN_API;
  const { t, i18n } = useTranslation();
  const announce = useAnnounce();
  const id = useId();
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  const [settings, setSettings] = useState(agent.learning || DEFAULT_AGENT_LEARNING);
  // The version the settings on screen belong to: a save names it, so it
  // never replaces settings (check tasks too) saved meanwhile in another tab.
  const [version, setVersion] = useState(agent.version);
  // The stored settings `version` belongs to: an edit is the difference to
  // them, and they stay its baseline across reloads until it is saved.
  const [base, setBase] = useState(agent.learning || DEFAULT_AGENT_LEARNING);
  // The agent as last taken in. When it changed outside the panel (an
  // approval, a reload), take its version, and its settings unless the
  // owner is editing them here.
  const [seen, setSeen] = useState(agent);
  if (seen.id !== agent.id || seen.version !== agent.version || seen.learning !== agent.learning) {
    const fresh = agent.learning || DEFAULT_AGENT_LEARNING;
    const editing = seen.id === agent.id && JSON.stringify(settings) !== JSON.stringify(base);
    setSeen(agent);
    if (!editing) {
      setSettings(fresh);
      setBase(fresh);
      setVersion(agent.version);
    } else if (JSON.stringify(fresh) === JSON.stringify(base)) {
      // Only something else changed (an approval): the edit still fits the new version.
      setVersion(agent.version);
    }
    // Otherwise the stored settings changed under the edit: the edit keeps
    // its version, so saving it meets the conflict instead of replacing them.
  }
  const [saving, setSaving] = useState(false);
  const [collecting, setCollecting] = useState(false);
  const [notice, setNotice] = useState(null);

  useEffect(() => {
    if (error) announce(error);
  }, [error, announce]);

  // Counts decisions: a look (a reload or a watch) that began before one is
  // not shown over it; the reload after the decision shows the list.
  const decisionsRef = useRef(0);
  const load = useCallback(async () => {
    const decisions = decisionsRef.current;
    try {
      const fresh = await api.fetch(agent.id);
      if (decisions !== decisionsRef.current) return;
      setData(fresh);
      setError(null);
    } catch (err) {
      if (decisions !== decisionsRef.current) return;
      setError(errorMessage(err, t('agents.lessons.loadFailed')));
    }
  }, [agent.id, api, t]);

  useEffect(() => {
    load();
  }, [load]);

  // A check runs on the server after a look for lessons, or after another
  // click: look again for a while until every proposal shows one.
  // Each watch has its own token: a look that comes back after the watch was
  // stopped (the tab closed, or a newer watch began) neither shows nor goes on.
  // A look for lessons that ends after the tab closed starts no watch.
  const watchRef = useRef({ timer: null, token: null });
  const mountedRef = useRef(true);
  const stopWatching = useCallback(() => {
    if (watchRef.current.timer) clearTimeout(watchRef.current.timer);
    watchRef.current = { timer: null, token: null };
  }, []);
  // Another agent in the same panel ends the watch of the last one too.
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      stopWatching();
    };
  }, [agent.id, stopWatching]);
  // `watched` ({id, checkedAt}): a check another tab started on that lesson;
  // the watch goes on until its check is newer than `checkedAt`.
  const watchChecks = useCallback(
    (watched = null) => {
      stopWatching();
      if (!mountedRef.current) return;
      const token = {};
      const until = Date.now() + CHECK_WATCH_FOR_MS;
      const active = () => watchRef.current.token === token;
      const next = delay => {
        watchRef.current = {
          token,
          timer: setTimeout(async () => {
            let fresh = null;
            const decisions = decisionsRef.current;
            try {
              fresh = await api.fetch(agent.id);
            } catch {
              // The next look may work; the list on screen stays.
            }
            if (!active()) return;
            if (decisions !== decisionsRef.current) fresh = null;
            if (fresh) setData(fresh);
            const items = fresh?.items || [];
            const watchedItem = watched ? items.find(item => item.id === watched.id) : null;
            const waiting =
              items.some(item => item.status === 'proposed' && !item.check) ||
              Boolean(
                watchedItem?.status === 'proposed' &&
                (watchedItem.check?.checkedAt ?? null) === (watched.checkedAt ?? null)
              );
            if ((waiting || !fresh) && Date.now() < until) {
              next(Math.min(delay * 2, CHECK_WATCH_MAX_MS));
            } else {
              watchRef.current = { timer: null, token: null };
            }
          }, delay)
        };
      };
      next(CHECK_WATCH_FIRST_MS);
    },
    [agent.id, api, stopWatching]
  );

  async function saveSettings(next, savedMessage = t('agents.lessons.settingsSaved')) {
    setSaving(true);
    setError(null);
    try {
      const saved = await api.update(agent.id, { learning: next }, version);
      setSettings(saved.learning || next);
      setBase(saved.learning || next);
      setVersion(saved.version);
      onAgentChange?.(saved);
      announce(savedMessage);
      return true;
    } catch (err) {
      if (err?.code === 'VERSION_CONFLICT') {
        // Saved meanwhile elsewhere: show what is stored now, to change again.
        setError(t('agents.lessons.settingsConflict'));
        try {
          const fresh = await api.fetchAgent(agent.id);
          setSettings(fresh.learning || DEFAULT_AGENT_LEARNING);
          setBase(fresh.learning || DEFAULT_AGENT_LEARNING);
          setVersion(fresh.version);
          onAgentChange?.(fresh);
        } catch {
          // The next save meets the conflict again and tries once more.
        }
        return false;
      }
      setError(errorMessage(err, t('agents.lessons.saveFailed')));
      return false;
    } finally {
      setSaving(false);
    }
  }

  async function collect() {
    setCollecting(true);
    setError(null);
    setNotice(null);
    try {
      const result = await api.collect(agent.id);
      const message = t(`agents.lessons.outcome.${result.outcome}`, {
        count: result.proposed
      });
      setNotice(message);
      announce(message);
      await load();
      if (result.proposed > 0) watchChecks(null);
    } catch (err) {
      setError(errorMessage(err, t('agents.lessons.collectFailed')));
      // The pass may have ended on the server after all.
      load();
    } finally {
      setCollecting(false);
    }
  }

  const items = data?.items || [];
  const proposals = items.filter(item => item.status === 'proposed');
  const candidates = items.filter(item => item.status === 'candidate');
  const decided = items.filter(item => item.status === 'approved' || item.status === 'rejected');
  const enabled = settings.enabled === true;

  return (
    <div className="space-y-6">
      <section aria-labelledby={`${id}-settings`} className="rounded-xl border border-line p-4">
        <h2 id={`${id}-settings`} className="text-sm font-semibold text-fg">
          {t('agents.lessons.title')}
        </h2>
        <p className="mt-1 text-sm text-fg-secondary">
          {t('agents.lessons.intro', {
            minRuns: settings.minRuns,
            windowDays: settings.windowDays
          })}
        </p>
        {provided && (
          <p className="mt-1 text-sm text-fg-secondary">{t('agents.lessons.providedHint')}</p>
        )}
        <form
          className="mt-3 space-y-3"
          onSubmit={event => {
            event.preventDefault();
            void saveSettings(settings);
          }}
        >
          <label className="flex items-center gap-2 text-sm text-fg">
            <input
              type="checkbox"
              checked={enabled}
              disabled={saving}
              onChange={event => saveSettings({ ...settings, enabled: event.target.checked })}
              className="h-4 w-4 rounded border-line-control text-primary focus:ring-focus"
            />
            {t('agents.lessons.enabled')}
          </label>
          <div className="flex flex-wrap items-end gap-4">
            <div>
              <label
                htmlFor={`${id}-min-runs`}
                className="block text-xs font-medium text-fg-secondary"
              >
                {t('agents.lessons.minRuns')}
              </label>
              <input
                id={`${id}-min-runs`}
                type="number"
                min={AGENT_LEARNING_LIMITS.minRunsMin}
                max={AGENT_LEARNING_LIMITS.minRunsMax}
                value={settings.minRuns}
                onChange={event =>
                  setSettings(prev => ({ ...prev, minRuns: Number(event.target.value) }))
                }
                className={inputClass}
              />
            </div>
            <div>
              <label
                htmlFor={`${id}-window-days`}
                className="block text-xs font-medium text-fg-secondary"
              >
                {t('agents.lessons.windowDays')}
              </label>
              <input
                id={`${id}-window-days`}
                type="number"
                min={AGENT_LEARNING_LIMITS.windowDaysMin}
                max={AGENT_LEARNING_LIMITS.windowDaysMax}
                value={settings.windowDays}
                onChange={event =>
                  setSettings(prev => ({ ...prev, windowDays: Number(event.target.value) }))
                }
                className={inputClass}
              />
            </div>
            <button type="submit" className={buttonSecondary} disabled={saving}>
              {saving ? t('common.saving') : t('agents.lessons.saveSettings')}
            </button>
          </div>
        </form>
        <div className="mt-4 flex flex-wrap items-center gap-3">
          <button
            type="button"
            className={buttonPrimary}
            disabled={!enabled || collecting}
            onClick={collect}
          >
            {collecting ? t('agents.lessons.collecting') : t('agents.lessons.collect')}
          </button>
          {data?.lastPassAt && (
            <span className="text-xs text-fg-tertiary">
              {t('agents.lessons.lastPass', {
                when: formatDateTime(data.lastPassAt, i18n.language)
              })}
            </span>
          )}
        </div>
        <CheckTasks
          tasks={settings.checkTasks || []}
          saving={saving}
          onSave={checkTasks =>
            saveSettings({ ...settings, checkTasks }, t('agents.lessons.tasks.saved'))
          }
        />
        {notice && <p className="mt-2 text-sm text-fg-secondary">{notice}</p>}
        {error && (
          <div className="mt-3 rounded-lg border border-danger/30 bg-danger-subtle px-4 py-3 text-sm text-danger-strong">
            {error}
          </div>
        )}
      </section>

      {!data && !error && <p className="text-sm text-fg-muted">{t('agents.list.loading')}</p>}

      {data && (
        <section aria-labelledby={`${id}-proposals`}>
          <h2 id={`${id}-proposals`} className="text-sm font-semibold text-fg">
            {proposals.length > 0
              ? t('agents.lessons.proposals', { count: proposals.length })
              : t('agents.lessons.proposalsNone')}
          </h2>
          {proposals.length === 0 ? (
            <p className="mt-1 text-sm text-fg-muted">{t('agents.lessons.noProposals')}</p>
          ) : (
            <ul className="mt-2 space-y-3">
              {proposals.map(lesson => (
                <Proposal
                  key={lesson.id}
                  agentId={agent.id}
                  lesson={lesson}
                  api={api}
                  provided={provided}
                  onRunning={watchChecks}
                  onChecked={checked => {
                    if (!checked) return;
                    // Only the check is taken over, and only while the lesson is
                    // still a proposal here: a decision made meanwhile stays.
                    setData(prev =>
                      prev
                        ? {
                            ...prev,
                            items: (prev.items || []).map(item =>
                              item.id === checked.id &&
                              item.status === 'proposed' &&
                              (item.proposedAt ?? null) === (checked.proposedAt ?? null)
                                ? { ...item, check: checked.check }
                                : item
                            )
                          }
                        : prev
                    );
                  }}
                  onDecided={result => {
                    setNotice(null);
                    decisionsRef.current += 1;
                    if (result?.agentVersion) onApplied?.(result);
                    // The decision is saved: show it now, whether or not the reload works.
                    const decided = result?.lesson;
                    if (decided) {
                      setData(prev =>
                        prev
                          ? {
                              ...prev,
                              items: (prev.items || []).map(item =>
                                item.id === decided.id ? decided : item
                              )
                            }
                          : prev
                      );
                    }
                    load();
                  }}
                />
              ))}
            </ul>
          )}
        </section>
      )}

      {candidates.length > 0 && (
        <section aria-labelledby={`${id}-candidates`}>
          <h2 id={`${id}-candidates`} className="text-sm font-semibold text-fg">
            {t('agents.lessons.candidates')}
          </h2>
          <p className="mt-1 text-xs text-fg-tertiary">{t('agents.lessons.candidatesHint')}</p>
          <ul className="mt-2 divide-y divide-line rounded-xl border border-line">
            {candidates.map(lesson => (
              <li key={lesson.id} className="px-4 py-2 text-sm">
                <span className="text-fg">{lesson.text}</span>
                <span className="ml-2 text-xs text-fg-tertiary">
                  {t('agents.lessons.counted', {
                    seen: lesson.seenInRuns,
                    needed: lesson.runsNeeded
                  })}
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}

      {decided.length > 0 && (
        <details>
          <summary className="cursor-pointer text-sm font-semibold text-fg">
            {t('agents.lessons.decided', { count: decided.length })}
          </summary>
          <ul className="mt-2 divide-y divide-line rounded-xl border border-line">
            {decided.map(lesson => (
              <li key={lesson.id} className="px-4 py-2 text-sm">
                <span className="text-fg">{lesson.text}</span>
                <span className="ml-2 text-xs text-fg-tertiary">
                  {t(`agents.lessons.status.${lesson.status}`)}
                </span>
              </li>
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}
