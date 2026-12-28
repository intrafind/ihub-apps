// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The signed-in user's own running and waiting work (#3782): the list behind
 * `GET /api/runs` and the Notifications page.
 *
 * What is listed, and from where:
 *
 * - **Runs on the run service** that have not ended: the entries of the
 *   user's admission record (`run/jobs/admission.js`, one record per user,
 *   filed under the user's id) with their job. A chat answer is one with
 *   `platform.runs.chatJobs` on, a scheduled run always.
 * - **Runs of the run record** of the user that run, wait for the user, or
 *   ended as needs attention: the run summaries filed under the user's ledger
 *   id (`RunSummaryRepository.listByOwner`), in each identity mode the
 *   installation can record. A chat answer with `chatJobs` off and a workflow
 *   run are found here.
 * - **Interactions** that wait for the user (an approval, a question): pending
 *   interactions recorded for the user's ledger id that name no approver group.
 *
 * Nothing is looked up by a value the caller sends: every source is read by
 * the caller's own id, and every record is checked again against it before it
 * becomes a row, so no query parameter can widen the list to another user.
 *
 * A row is one run. The server decides everything the page shows: the kind
 * and its label, the section ('needs_you' or 'running'), the reason and the
 * action expected from the person (each as a key, parameters and an English
 * fallback the client translates), and the actions offered. The page never
 * answers an approval: a row that needs the person links to the card in its
 * chat or task.
 *
 * Out of this list until later pull requests: sub-agent rows (a run with a
 * parent is counted under its parent as `childCount`) and scheduled work that
 * has not started.
 *
 * @module services/run/myActivity
 */
import logger from '../../utils/logger.js';
import { LEDGER_IDENTITY_MODES } from '../../../shared/runEvents.js';
import { resolvePrincipal } from '../loop/runIdentity.js';
import runLog from '../loop/RunLog.js';
import interactionService from '../loop/InteractionService.js';
import { getRunSummaryRepository } from '../runtime/RunSummaryRepository.js';
import { getChatRepository } from '../chat/ChatRepository.js';
import { getScheduledTaskRepository } from '../scheduler/tasks/ScheduledTaskRepository.js';
import { getJobStore, isJobRunId } from './jobs/JobStore.js';
import { getAdmission } from './jobs/admission.js';
import { getRunExecutor } from './jobs/RunExecutor.js';
import { SCHEDULED_TASK_KIND } from './jobs/recipes.js';
import { NEEDS_ATTENTION, runStateOf } from './runState.js';
import { attentionCardsOf, continuesRunOf } from './needsAttention.js';
import { runningSubAgentsOf } from '../delegation/childOutcomes.js';
import { getLocalizedContent } from '../../../shared/localize.js';

const COMPONENT = 'MyActivity';

/** The sections of the list, in the order the page shows them. */
export const ACTIVITY_SECTIONS = Object.freeze(['needs_you', 'running']);

/** The run kinds of the run record that are listed (a sub-agent is counted under its parent). */
const LISTED_SUMMARY_KINDS = new Set(['chat', 'workflow']);

/** The states of a run that is listed under 'Running'. */
const OPEN_STATES = new Set(['queued', 'running']);

/** The label of each kind a row can have. */
const KIND_LABELS = Object.freeze({
  chat: { labelKey: 'activity.kinds.chat', text: 'Chat answer' },
  scheduled: { labelKey: 'activity.kinds.scheduled', text: 'Scheduled task' },
  workflow: { labelKey: 'activity.kinds.workflow', text: 'Workflow' }
});

/**
 * Whom a row runs as: every row of this list runs as the caller (`self`). A
 * run with an identity of its own is a later kind of row.
 */
const RUNS_AS_YOU = Object.freeze({ type: 'user', self: true });

/** The reason and the expected action of a pending interaction, per interaction kind. */
const INTERACTION_REASONS = Object.freeze({
  approval: {
    reason: {
      code: 'APPROVAL',
      labelKey: 'activity.reasons.approval',
      text: 'Waits for your approval before it runs an action.'
    },
    expectedAction: {
      labelKey: 'activity.expected.approval',
      text: 'Open it to approve or decline the action.'
    },
    action: { labelKey: 'activity.actions.openApproval', text: 'Open the approval' }
  },
  question: {
    reason: {
      code: 'QUESTION',
      labelKey: 'activity.reasons.question',
      text: 'Has a question for you and waits for your answer.'
    },
    expectedAction: {
      labelKey: 'activity.expected.question',
      text: 'Open it to answer the question.'
    },
    action: { labelKey: 'activity.actions.openQuestion', text: 'Open the question' }
  },
  review: {
    reason: {
      code: 'REVIEW',
      labelKey: 'activity.reasons.review',
      text: 'Waits for your review before it goes on.'
    },
    expectedAction: {
      labelKey: 'activity.expected.review',
      text: 'Open it to review the result.'
    },
    action: { labelKey: 'activity.actions.openReview', text: 'Open the review' }
  },
  notify: {
    reason: {
      code: 'MESSAGE',
      labelKey: 'activity.reasons.message',
      text: 'Has a message for you.'
    },
    expectedAction: {
      labelKey: 'activity.expected.message',
      text: 'Open it to read the message.'
    },
    action: { labelKey: 'activity.actions.openMessage', text: 'Open the message' }
  }
});

/** The action of a row that needs attention: open the card to choose there. */
const OPEN_ATTENTION = Object.freeze({
  labelKey: 'activity.actions.openAttention',
  text: 'Open to choose'
});

const STOP_ACTION = Object.freeze({
  id: 'stop',
  labelKey: 'activity.actions.stop',
  text: 'Stop'
});

/**
 * The Stop of a row, and where it is sent (`via`): the owner's stop of the run
 * (`POST /api/runs/{runId}/human-events`, `kind: 'stop'`), or for a scheduled
 * run the owner's cancel of the task run
 * (`POST /api/schedules/{taskId}/runs/{taskRunId}/_cancel`): a scheduled
 * row's id is its job's, which the run stop does not know.
 *
 * @param {{type: 'run', runId: string}|{type: 'task_run', taskId: string, taskRunId: string}} via
 * @returns {Object}
 */
function stopAction(via) {
  return { ...STOP_ACTION, via: { ...via } };
}

const RETRY_ACTION = Object.freeze({
  id: 'retry',
  labelKey: 'activity.actions.retry',
  text: 'Check again'
});

/**
 * What a run that waits for the person says when the page has nowhere to send
 * them: its chat is not stored (chat history off) or is gone. The only thing
 * left to do is to stop it.
 */
const NO_TARGET_EXPECTED = Object.freeze({
  labelKey: 'activity.expected.noTarget',
  text: 'Its chat is no longer available, so it cannot be answered here. Stop it if it should not go on.'
});

/** A run that shows no progress: what the person reads and can do. */
const STALLED_REASON = Object.freeze({
  code: 'STALLED',
  labelKey: 'activity.reasons.stalled',
  text: 'The server process that runs it shows no progress. Another one takes it over by itself, or you can stop it.'
});

function warn(message, fields) {
  logger.warn(message, { component: COMPONENT, ...fields });
}

/** The time of an ISO value, or NaN. */
function timeOf(value) {
  return Date.parse(typeof value === 'string' ? value : '');
}

function isoOrNull(value) {
  const time = timeOf(value);
  return Number.isFinite(time) ? new Date(time).toISOString() : null;
}

/** The latest of several ISO times, or null. */
function latestOf(...values) {
  const times = values.map(timeOf).filter(Number.isFinite);
  return times.length > 0 ? new Date(Math.max(...times)).toISOString() : null;
}

/**
 * The caller's ledger id in each identity mode the run record can hold: a run
 * is filed under the id of the mode it was recorded in.
 *
 * @param {Object} user
 * @returns {Promise<Map<string, string>>} mode -> id
 */
async function ledgerIdsOf(user) {
  const ids = new Map();
  for (const mode of LEDGER_IDENTITY_MODES) {
    ids.set(mode, (await resolvePrincipal(user, { mode })).id);
  }
  return ids;
}

/**
 * The default sources, read lazily so a test can replace each of them.
 *
 * @param {Object} deps
 * @returns {Object}
 */
function sourcesOf(deps) {
  let store = deps.jobs ?? null;
  const jobStore = () => {
    store ??= getRunExecutor()?.store ?? getJobStore();
    return store;
  };
  return {
    admission: () => deps.admission ?? getRunExecutor()?.admission ?? getAdmission(),
    jobs: jobStore,
    summaries: () => deps.summaries ?? getRunSummaryRepository(),
    interactions: () => deps.interactions ?? interactionService,
    chats: () => deps.chats ?? getChatRepository(),
    tasks: () => deps.tasks ?? getScheduledTaskRepository(),
    readEvents: deps.readEvents ?? (runId => runLog.readEvents(runId)),
    runState: deps.runState ?? runStateOf
  };
}

/**
 * The open runs of the caller on the run service, with their jobs, and how
 * many runs each of them started that have not ended.
 *
 * @returns {Promise<{jobs: Map<string, Object>, children: Map<string, number>}>}
 */
async function openJobsOf(userId, sources) {
  const jobs = new Map();
  const children = new Map();
  let entries = [];
  try {
    entries = (await sources.admission().quotaOf(userId))?.entries || [];
  } catch (error) {
    warn('The admission record of a user could not be read for the activity list', {
      error: error.message
    });
    return { jobs, children };
  }
  for (const entry of entries) {
    if (typeof entry?.parentRunId === 'string' && entry.parentRunId) {
      children.set(entry.parentRunId, (children.get(entry.parentRunId) || 0) + 1);
    }
  }
  for (const entry of entries) {
    const runId = entry?.runId;
    if (typeof runId !== 'string' || !isJobRunId(runId) || entry.parentRunId) continue;
    let job = null;
    try {
      job = await sources.jobs().read(runId);
    } catch (error) {
      warn('A job could not be read for the activity list', { runId, error: error.message });
    }
    // The record is filed under the caller; the job must say so too.
    if (!job?.head || job.ownerId !== userId || job.head.parentRunId) continue;
    jobs.set(runId, job);
  }
  return { jobs, children };
}

/** Whether a run summary is one the list may show: open, waiting, or waiting for a choice. */
function summaryListed(record) {
  if (!record || record.anonymous || record.parentRunId) return false;
  if (!LISTED_SUMMARY_KINDS.has(record.kind)) return false;
  if (record.attention && !record.attention.resolution) return true;
  return record.status === 'running' || record.status === 'paused';
}

/**
 * The caller's runs of the run record the list may show, each checked against
 * the caller's id in the mode it was recorded in.
 *
 * @returns {Promise<Map<string, Object>>} runId -> summary
 */
async function summariesOf(ledgerIds, sources) {
  const found = new Map();
  for (const ownerId of new Set(ledgerIds.values())) {
    let page;
    try {
      page = await sources.summaries().listByOwner(ownerId, {
        archived: 'all',
        match: summaryListed
      });
    } catch (error) {
      warn('The runs of a user could not be read for the activity list', {
        error: error.message
      });
      continue;
    }
    for (const record of page?.items || []) {
      const mode = record.identityMode || 'default';
      if (record.ownerId !== (ledgerIds.get(mode) ?? ledgerIds.get('default'))) continue;
      if (summaryListed(record)) found.set(record.runId, record);
    }
  }
  return found;
}

/**
 * The pending interactions the caller answers: recorded for the caller's
 * ledger id and naming no approver group, by run.
 *
 * @returns {Promise<Map<string, Object[]>>}
 */
async function waitingInteractionsOf(ledgerIds, sources) {
  const byRun = new Map();
  const pending = [];
  try {
    // Scoped to the caller's ledger ids: an unscoped call pages every user's
    // interactions on each badge poll.
    for (const principalId of new Set(ledgerIds.values())) {
      pending.push(...(await sources.interactions().listPending({ principalId })));
    }
  } catch (error) {
    warn('The pending interactions could not be read for the activity list', {
      error: error.message
    });
    return byRun;
  }
  for (const interaction of pending) {
    const source = interaction?.source || {};
    if (source.anonymous === true || !source.principalId) continue;
    const groups = interaction.policy?.approverGroups;
    if (Array.isArray(groups) && groups.length > 0) continue;
    const mode = source.identityMode || 'default';
    if (source.principalId !== (ledgerIds.get(mode) ?? ledgerIds.get('default'))) continue;
    const list = byRun.get(interaction.runId) || [];
    list.push(interaction);
    byRun.set(interaction.runId, list);
  }
  return byRun;
}

/**
 * The chat of a run: `chat` when it is stored and one of the caller's,
 * `foreign` when it is stored and somebody else's. A chat that is not stored
 * (chat history off, or deleted) is neither.
 */
async function chatOf(chatId, myIds, sources) {
  if (typeof chatId !== 'string' || !chatId) return { chat: null, foreign: false };
  try {
    const chat = await sources.chats().getChat(chatId);
    if (!chat) return { chat: null, foreign: false };
    return myIds.has(String(chat.ownerId))
      ? { chat, foreign: false }
      : { chat: null, foreign: true };
  } catch (error) {
    warn('A chat could not be read for the activity list', { chatId, error: error.message });
    return { chat: null, foreign: false };
  }
}

/** A scheduled task, when it is one of the caller's. */
async function ownTask(taskId, userId, sources) {
  if (typeof taskId !== 'string' || !taskId) return null;
  try {
    const task = await sources.tasks().getTask(taskId);
    return task && String(task.ownerId) === userId ? task : null;
  } catch (error) {
    warn('A task could not be read for the activity list', { taskId, error: error.message });
    return null;
  }
}

/** One run of a scheduled task, as its task's store holds it. */
async function taskRun(taskId, taskRunId, sources) {
  if (!taskId || !taskRunId) return null;
  try {
    return await sources.tasks().getRun(taskId, taskRunId);
  } catch (error) {
    warn('A task run could not be read for the activity list', { taskId, error: error.message });
    return null;
  }
}

/** A string field, or null. */
function text(value) {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

/**
 * The approval of a call the taint gate parked (`seams/taintGate.js`): the
 * run read content from outside, nobody was present, and the call would send
 * data out or destroy something.
 */
const PARKED_WRITE_NEED = Object.freeze({
  reason: {
    code: 'PARKED_WRITE',
    labelKey: 'activity.reasons.parkedWrite',
    text: 'This run read content from outside and nobody was present.'
  },
  expectedAction: {
    labelKey: 'activity.expected.parkedWrite',
    text: 'Open it to check the action before it sends anything, and approve or decline it.'
  },
  action: INTERACTION_REASONS.approval.action
});

/** Whether a pending interaction is the approval of a parked call. */
const isParkedWrite = interaction =>
  interaction?.kind === 'approval' &&
  interaction?.prompt?.displayData?.reason?.code === 'parked_write';

/**
 * The reason, the expected action and the open action of a run that waits for
 * the person's answer: from its first pending interaction.
 */
function interactionNeed(interactions) {
  const first = interactions[0];
  const worded = isParkedWrite(first)
    ? PARKED_WRITE_NEED
    : INTERACTION_REASONS[first?.kind] || INTERACTION_REASONS.question;
  return {
    reason: { ...worded.reason, params: { count: interactions.length } },
    expectedAction: { ...worded.expectedAction, params: {} },
    actions: [{ id: 'open', ...worded.action }]
  };
}

/** The reason, the expected action and the open action of a run that needs attention. */
async function attentionNeed(runId, summary, sources) {
  let events = [];
  try {
    events = (await sources.readEvents(runId)) || [];
  } catch {
    events = [];
  }
  const [card] = attentionCardsOf({
    attention: summary?.attention || null,
    events,
    owner: true,
    continuesRun: continuesRunOf(summary)
  });
  if (!card) {
    return {
      reason: {
        code: 'NEEDS_ATTENTION',
        labelKey: 'activity.reasons.needsAttention',
        params: {},
        text: 'It stopped and waits for you to decide what happens next.'
      },
      expectedAction: {
        labelKey: 'activity.expected.needsAttention',
        params: {},
        text: 'Open it to see what happened and choose.'
      },
      actions: [{ id: 'open', ...OPEN_ATTENTION }]
    };
  }
  return {
    reason: {
      code: card.code,
      labelKey: card.labelKey,
      params: card.params || {},
      text: card.text
    },
    expectedAction: card.expectedAction,
    actions: [{ id: 'open', ...OPEN_ATTENTION }]
  };
}

/**
 * Collect the caller's rows, unsorted.
 *
 * @param {Object} user - req.user, signed in
 * @param {Object} sources - {@link sourcesOf}
 * @returns {Promise<Object[]>}
 */
async function collectRows(user, sources) {
  const userId = String(user.id);
  const ledgerIds = await ledgerIdsOf(user);
  const myIds = new Set([userId, ...ledgerIds.values()]);
  const [{ jobs, children }, summaries, waiting] = await Promise.all([
    openJobsOf(userId, sources),
    summariesOf(ledgerIds, sources),
    waitingInteractionsOf(ledgerIds, sources)
  ]);

  // A scheduled run is one row, its job's: its chat answer has a run of its
  // own in the run record, which is folded into it.
  const folded = new Map();
  const runIds = new Set([...jobs.keys(), ...summaries.keys(), ...waiting.keys()]);
  const scheduled = new Map();
  for (const [runId, job] of jobs) {
    if (job.head.kind !== SCHEDULED_TASK_KIND) continue;
    const recipe = job.head.recipe || {};
    const run = await taskRun(recipe.taskId, recipe.taskRunId, sources);
    scheduled.set(runId, { taskId: recipe.taskId || null, run });
    const inner = text(run?.activeLedgerRunId);
    if (inner && inner !== runId) {
      folded.set(inner, runId);
      runIds.delete(inner);
    }
  }

  const rows = [];
  for (const runId of runIds) {
    const job = jobs.get(runId) || null;
    const summary = summaries.get(runId) || null;
    const innerId = [...folded.entries()].find(([, outer]) => outer === runId)?.[0] || null;
    const interactions = [
      ...(waiting.get(runId) || []),
      ...(innerId ? waiting.get(innerId) || [] : [])
    ];

    let state;
    try {
      state = await sources.runState(runId, {
        jobs: job ? { isJobRunId, read: async () => job } : undefined
      });
    } catch (error) {
      warn('The state of a run could not be read for the activity list', {
        runId,
        error: error.message
      });
      continue;
    }

    const needsAttention = state.state === NEEDS_ATTENTION;
    const waitsForMe = interactions.length > 0;
    // A run that waits for somebody else, or ended, is not the caller's activity.
    if (!needsAttention && !waitsForMe && !OPEN_STATES.has(state.state)) continue;

    // What kind of run, and where it is opened.
    const interactionSource = interactions[0]?.source || {};
    let kind = 'chat';
    let taskId = null;
    let chatId = text(job?.head?.recipe?.chatId) || text(summary?.refs?.chatId);
    if (job?.head?.kind === SCHEDULED_TASK_KIND) {
      kind = 'scheduled';
      taskId = scheduled.get(runId)?.taskId || null;
      chatId = text(scheduled.get(runId)?.run?.chatId) || chatId;
    } else if (text(interactionSource.scheduledTaskId)) {
      kind = 'scheduled';
      taskId = text(interactionSource.scheduledTaskId);
    } else if (summary?.kind === 'workflow') {
      kind = 'workflow';
    }
    chatId = chatId || text(interactionSource.chatId);

    let title = null;
    let titles = null;
    let target = null;
    let stopVia = { type: 'run', runId };
    if (kind === 'scheduled') {
      const task = await ownTask(taskId, userId, sources);
      // A run of a task that is not the caller's (or is gone) is not shown.
      if (!task) continue;
      title = text(task.name);
      target = { type: 'task', taskId };
      // Its job's id is not a run the run stop knows: the task run is cancelled instead.
      if (job) {
        const taskRunId = text(job.head?.recipe?.taskRunId);
        stopVia = taskRunId ? { type: 'task_run', taskId, taskRunId } : null;
      }
    } else if (kind === 'workflow') {
      // A workflow's name is localized ({en, de}): the row carries it whole
      // (`titles`) and in the default language (`title`).
      const name = summary?.workflowName;
      if (name && typeof name === 'object') {
        titles = Object.fromEntries(
          Object.entries(name).filter(([, value]) => typeof value === 'string' && value)
        );
        title = text(getLocalizedContent(name)) || null;
      }
      title = title || text(name) || text(summary?.workflowId);
      target = { type: 'workflow', executionId: runId };
    } else {
      const { chat, foreign } = await chatOf(chatId, myIds, sources);
      // The run is the caller's; a chat of somebody else's is never named here.
      if (foreign) continue;
      title = text(chat?.title);
      const appId = text(chat?.appId) || text(summary?.refs?.appId);
      target = chat && appId ? { type: 'chat', appId, chatId, runId } : null;
    }

    const need = needsAttention
      ? await attentionNeed(runId, summary, sources)
      : waitsForMe
        ? interactionNeed(interactions)
        : null;
    const stalled = state.stalled === true;
    const stopping = state.cancelRequested === true;
    // A run that ended needing a choice whose chat is gone: nothing is left to
    // open or to choose, so it does not ask the person for anything.
    if (needsAttention && !target) continue;
    const stops = stopVia ? [stopAction(stopVia)] : [];
    let actions;
    let reason = need?.reason ?? null;
    let expectedAction = need?.expectedAction ?? null;
    if (need && target) {
      actions = need.actions;
    } else if (need) {
      // It waits for an answer the page cannot send anyone to give: say so,
      // and offer the one thing left, to stop it.
      expectedAction = { ...NO_TARGET_EXPECTED, params: {} };
      actions = stopping ? [] : stops;
    } else if (stopping) {
      actions = [];
    } else if (state.state === 'queued') {
      // Not started: nothing of it runs yet that a stop could reach.
      actions = [];
    } else if (stalled) {
      actions = [RETRY_ACTION, ...stops];
      reason = { ...STALLED_REASON, params: {} };
    } else {
      actions = stops;
    }

    const head = job?.head || null;
    const latest = job?.latest || null;
    rows.push({
      runId,
      section: need ? 'needs_you' : 'running',
      kind,
      kindLabelKey: KIND_LABELS[kind].labelKey,
      kindLabel: KIND_LABELS[kind].text,
      title,
      ...(titles ? { titles } : {}),
      chatId: chatId || null,
      taskId,
      target,
      state: state.state,
      stalled,
      stopping,
      runsAs: { ...RUNS_AS_YOU },
      startedAt: isoOrNull(summary?.startedAt) || isoOrNull(latest?.createdAt),
      createdAt: isoOrNull(head?.createdAt) || isoOrNull(summary?.startedAt),
      lastActivityAt: latestOf(
        latest?.heartbeatAt,
        latest?.createdAt,
        head?.createdAt,
        summary?.updatedAt,
        summary?.startedAt,
        ...interactions.map(i => i.createdAt)
      ),
      reason,
      expectedAction,
      actions: actions.map(action => ({
        ...action,
        ...(action.via ? { via: { ...action.via } } : {})
      })),
      childCount: children.get(runId) || 0,
      // The sub-agents of a chat answer that work now (`delegate`), listed under it.
      subAgents: runningSubAgentsOf(runId).map(child => ({
        runId: child.runId,
        title: child.title,
        state: 'running',
        startedAt: child.startedAt
      }))
    });
  }
  return rows;
}

/** Newest activity first within a section, 'Needs you' before 'Running'. */
function compareRows(a, b) {
  const section = ACTIVITY_SECTIONS.indexOf(a.section) - ACTIVITY_SECTIONS.indexOf(b.section);
  if (section !== 0) return section;
  const at = (timeOf(b.lastActivityAt) || 0) - (timeOf(a.lastActivityAt) || 0);
  if (at !== 0) return at;
  return a.runId < b.runId ? -1 : a.runId > b.runId ? 1 : 0;
}

/**
 * The caller's own running and waiting runs, sorted ('Needs you' first, then
 * 'Running', newest activity first in each), and how many each section holds.
 *
 * @param {Object} user - req.user, signed in (not anonymous)
 * @param {Object} [deps] - Test seams: `admission`, `jobs`, `summaries`, `interactions`,
 *   `chats`, `tasks`, `readEvents`, `runState`
 * @returns {Promise<{rows: Object[], counts: {needsYou: number, running: number}}>}
 */
export async function listMyActivity(user, deps = {}) {
  if (!user || user.id === undefined || user.id === null) {
    return { rows: [], counts: { needsYou: 0, running: 0 } };
  }
  const rows = (await collectRows(user, sourcesOf(deps))).sort(compareRows);
  return {
    rows,
    counts: {
      needsYou: rows.filter(row => row.section === 'needs_you').length,
      running: rows.filter(row => row.section === 'running').length
    }
  };
}

export default listMyActivity;
