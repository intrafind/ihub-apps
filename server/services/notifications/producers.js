// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * What the parts of iHub tell a person through the notification center: one
 * function per producer, each building the fields `notify()` takes. The
 * producers call these and never write a notification themselves, so the
 * texts, links and dedupe keys of one kind live in one place.
 *
 * Every function here returns what `notify()` returned and never throws.
 *
 * @module services/notifications/producers
 */
import { notify, MAX_PARAM_LENGTH } from './notify.js';

/** The end states of a scheduled run that become a notification. */
const TASK_RUN_KINDS = { succeeded: 'run.finished', failed: 'run.failed' };

function short(value) {
  const text = typeof value === 'string' ? value.trim() : '';
  return text.length > MAX_PARAM_LENGTH ? `${text.slice(0, MAX_PARAM_LENGTH - 1)}…` : text;
}

/** A name that may be localized (`{ en, de }`): English first, else any language. */
function nameOf(value) {
  if (typeof value === 'string') return value;
  if (!value || typeof value !== 'object') return '';
  const text = value.en || Object.values(value).find(entry => typeof entry === 'string');
  return typeof text === 'string' ? text : '';
}

function chatLink(appId, chatId) {
  return appId && chatId
    ? `/apps/${encodeURIComponent(appId)}/c/${encodeURIComponent(chatId)}`
    : null;
}

const agentChatLink = (agentId, chatId) =>
  `/agents/${encodeURIComponent(agentId)}/chats/${encodeURIComponent(chatId)}`;

/**
 * The runs a task write added to its unseen runs (the task's own rule, its
 * `notify` setting, already decided that the owner should hear of them).
 *
 * @param {Object|null} before - the task as it was
 * @param {Object|null} after - the task as stored
 * @returns {Object[]}
 */
export function newUnseenRuns(before, after) {
  const listOf = task => (Array.isArray(task?.unseenRuns) ? task.unseenRuns : []);
  const keyOf = entry => `${entry?.id}:${entry?.status}`;
  const known = new Set(listOf(before).map(keyOf));
  return listOf(after).filter(entry => entry?.id && !known.has(keyOf(entry)));
}

/**
 * A scheduled run ended that its owner did not watch. A run that waits for an
 * approval is not one: the bell shows it live as waiting, from the runs.
 *
 * @param {Object} task
 * @param {{id: string, status: string, chatId?: string|null}} run
 * @param {Object} [deps] - `notify()`'s deps (tests)
 */
export async function notifyTaskRunEnded(task, run, deps) {
  const kind = TASK_RUN_KINDS[run?.status];
  // The person, by their user id: `ownerId` is the principal their chats are
  // owned by, which is a pseudonym in a pseudonymized installation.
  const personId = task?.owner?.userId || task?.ownerId;
  if (!kind || !personId) return { created: false, reason: 'ignored' };
  const taskName = short(task.name) || task.id;
  const failed = kind === 'run.failed';
  return notify(
    {
      ownerId: String(personId),
      kind,
      textKey: failed ? 'notifications.taskRun.failed' : 'notifications.taskRun.finished',
      // The run's chat, when it has one: opening it reads this run's notification only.
      params: { taskName, taskId: task.id, ...(run.chatId ? { chatId: String(run.chatId) } : {}) },
      fallback: failed ? `"${taskName}" failed` : `"${taskName}" finished`,
      link:
        (run.agentId && run.chatId
          ? agentChatLink(run.agentId, run.chatId)
          : chatLink(task.appId, run.chatId)) || `/scheduled/${encodeURIComponent(task.id)}`,
      source: { type: 'task', id: task.id },
      groupKey: `task:${task.id}`,
      dedupeKey: `task-run:${run.id}:${run.status}`
    },
    deps
  );
}

/**
 * Tell the owner of a task about the runs a write of the task added to its
 * unseen runs. Fire and forget: the write is already stored.
 *
 * @param {Object|null} before
 * @param {Object|null} after
 * @param {Object} [deps]
 * @returns {Promise<Object[]>}
 */
export function notifyNewTaskRuns(before, after, deps) {
  const runs = newUnseenRuns(before, after);
  return Promise.all(runs.map(run => notifyTaskRunEnded(after, run, deps)));
}

/**
 * A run a follow-up woke told the chat's owner something (`notify_user`).
 * The model's text goes into `modelText` only.
 *
 * @param {Object} params
 * @param {string} params.ownerId
 * @param {string} params.chatId
 * @param {string|null} [params.appId]
 * @param {string} params.runId
 * @param {string} params.text - plain text, already checked by `notify_user`
 * @param {Object} [deps]
 */
export function notifyNotice(
  { ownerId, queueOwnerId, chatId, appId, agentId, runId, text, noticeId },
  deps
) {
  const params = typeof noticeId === 'string' && noticeId ? { noticeId } : {};
  // The queue event is filed under the chat's owner; when that is a pseudonym
  // of the person, releasing it needs that owner (never shown to the client).
  if (params.noticeId && queueOwnerId && String(queueOwnerId) !== String(ownerId)) {
    params.queueOwnerId = String(queueOwnerId);
  }
  return notify(
    {
      ownerId,
      kind: 'notice',
      textKey: 'notifications.notice',
      // The queue event: reading the notification claims it (`noticeRelease.js`).
      params,
      fallback: 'A task sent you a message',
      modelText: text,
      // An agent's chat opens on the agent's page.
      link: agentId && chatId ? agentChatLink(agentId, chatId) : chatLink(appId, chatId),
      source: { type: 'chat', id: chatId },
      groupKey: `chat:${chatId}`,
      dedupeKey: `notice:${runId}`
    },
    deps
  );
}

/**
 * Whether a stream of a workflow run is open anywhere (never throws): the run's
 * own stream registers as a watcher of the run, a chat's as a chat stream.
 */
async function executionWatched(executionId) {
  try {
    const [{ hasChatClient }, { actionTracker }] = await Promise.all([
      import('../../sse.js'),
      import('../../actionTracker.js')
    ]);
    return hasChatClient(executionId) === true || actionTracker.isRunWatched(executionId);
  } catch {
    return false;
  }
}

/** A person's chat turn shorter than this was waited for: no notification. */
export const AWAY_TURN_MS = 30_000;

/** The kind a chat turn's end becomes, by what started the turn. */
const CHAT_TURN_KINDS = { person: 'chat.answered', followup: 'followup.woke' };

/**
 * A chat turn ended while nobody had the chat open: a person's question that
 * took 30 s or more ("answered while you were away"), or a turn a follow-up
 * woke. A stopped or paused turn is not one (the person stopped it, or the
 * bell shows what it waits for).
 *
 * @param {Object} params
 * @param {string} params.ownerId
 * @param {string} params.chatId
 * @param {string|null} [params.appId]
 * @param {string} params.runId
 * @param {'person'|'followup'} params.origin
 * @param {string} params.status - the turn's end status (`completed`, `error`, …)
 * @param {number} params.durationMs
 * @param {boolean} params.watched - a stream of the chat was open at the end
 * @param {string|null} [params.chatTitle]
 * @param {Object} [deps]
 */
export function notifyChatTurnEnded(params, deps) {
  const { ownerId, chatId, appId, runId, origin, status, durationMs, watched } = params;
  const kind = CHAT_TURN_KINDS[origin];
  const ended = status === 'completed' || status === 'error';
  if (!kind || !ended || watched || !ownerId || !chatId || !runId) {
    return Promise.resolve({ created: false, reason: 'ignored' });
  }
  if (origin === 'person' && !(durationMs >= AWAY_TURN_MS)) {
    return Promise.resolve({ created: false, reason: 'ignored' });
  }
  const chatTitle = short(params.chatTitle);
  const followUp = origin === 'followup';
  let fallback = followUp ? 'A follow-up answered in your chat' : 'Your chat has an answer';
  if (chatTitle) {
    fallback = followUp ? `A follow-up answered in "${chatTitle}"` : `"${chatTitle}" has an answer`;
  }
  return notify(
    {
      ownerId,
      kind,
      textKey: `notifications.${followUp ? 'followUp' : 'chat'}.${chatTitle ? 'answered' : 'answeredUntitled'}`,
      params: chatTitle ? { chatTitle } : {},
      fallback,
      link: chatLink(appId, chatId),
      source: { type: 'chat', id: chatId },
      groupKey: `chat:${chatId}`,
      dedupeKey: `chat-turn:${runId}`
    },
    deps
  );
}

/**
 * A person's workflow run ended while nobody had its page open. A run started
 * from a chat is told by the chat's own answer, and one that needs its owner
 * (an unknown outcome) is shown live as waiting.
 *
 * @param {Object} params
 * @param {string|null} params.ownerId
 * @param {string} params.executionId
 * @param {string|Object|null} [params.workflowName] - may be localized
 * @param {boolean} params.failed
 * @param {string|null} [params.completedAt] - tells a restarted run's next end from the first
 * @param {boolean} [params.watched] - read from the open streams when left out
 * @param {boolean} [params.fromChat]
 * @param {Object} [deps]
 */
export async function notifyWorkflowEnded(params, deps) {
  const { ownerId, executionId, failed, fromChat, completedAt } = params;
  if (!ownerId || !executionId || fromChat) return { created: false, reason: 'ignored' };
  // A run's page follows it on a stream keyed by the execution id.
  const watched =
    typeof params.watched === 'boolean' ? params.watched : await executionWatched(executionId);
  if (watched) return { created: false, reason: 'ignored' };
  const workflowName = short(nameOf(params.workflowName)) || 'Your workflow';
  // A restarted run keeps its execution id: each end gets its own notification.
  const end = `${failed ? 'failed' : 'finished'}:${completedAt || ''}`;
  return notify(
    {
      ownerId,
      kind: failed ? 'workflow.failed' : 'workflow.finished',
      textKey: failed ? 'notifications.workflow.failed' : 'notifications.workflow.finished',
      params: { workflowName },
      fallback: failed ? `"${workflowName}" failed` : `"${workflowName}" finished`,
      link: `/workflows/runs/${encodeURIComponent(executionId)}`,
      source: { type: 'workflow-run', id: executionId },
      dedupeKey: `workflow-run:${executionId}:${end}`
    },
    deps
  );
}

/**
 * Someone shared a chat or a file of it with named people. Each recipient but
 * the sharer gets one notification; the sharer's name only when the share
 * shows it.
 *
 * @param {Object} share - as `createShare` stored it
 * @param {Object} [deps]
 * @param {Object} [options]
 * @param {string} [options.actorId] - The sharer's user id: `share.ownerId` is the chat's
 *   owner, a pseudonym in a pseudonymized installation
 * @returns {Promise<Object[]>}
 */
export function notifyShareReceived(share, deps, { actorId } = {}) {
  if (share?.mode !== 'users' || !share.id) return Promise.resolve([]);
  const sharers = new Set([String(share.ownerId), ...(actorId ? [String(actorId)] : [])]);
  const recipients = [...new Set((share.recipients || []).map(String))].filter(
    id => id && !sharers.has(id)
  );
  const title = short(share.title) || 'a chat';
  const sharer = share.showOwnerName ? short(share.ownerName) : '';
  const fallback = sharer
    ? `${sharer} shared "${title}" with you`
    : `"${title}" was shared with you`;
  return Promise.all(
    recipients.map(ownerId =>
      notify(
        {
          ownerId,
          kind: 'share.received',
          textKey: sharer ? 'notifications.share.receivedFrom' : 'notifications.share.received',
          params: sharer ? { title, sharer } : { title },
          fallback,
          link: `/share/${encodeURIComponent(share.id)}`,
          source: { type: 'share', id: share.id },
          dedupeKey: `share:${share.id}:${ownerId}`
        },
        deps
      )
    )
  );
}

/** The day of a time, for one notification per project and day. */
function dayOf(now = Date.now()) {
  return new Date(now).toISOString().slice(0, 10);
}

/**
 * The people of a user project who hear of its changes: its owner and the
 * members named one by one, without the one who made the change. Members by
 * group or "everyone" are not resolved here: the server cannot list who is in
 * a group of the identity provider.
 *
 * @param {Object} project
 * @param {string|null} actorId
 * @returns {string[]}
 */
export function projectAudience(project, actorId) {
  const ids = new Set();
  if (project?.owner?.id) ids.add(String(project.owner.id));
  for (const member of Array.isArray(project?.members) ? project.members : []) {
    if (member?.type === 'user' && member.id) ids.add(String(member.id));
  }
  if (actorId) ids.delete(String(actorId));
  return [...ids];
}

function projectFields(project, kind, textKey, fallback) {
  const projectName = short(project.name) || 'A project';
  return {
    kind,
    textKey,
    params: { projectName, projectId: project.id },
    fallback: fallback(projectName),
    link: `/projects/${encodeURIComponent(project.id)}`,
    source: { type: 'project', id: project.id },
    groupKey: `project:${project.id}`
  };
}

/**
 * Documents were added to or removed from a user project: one notification per
 * person and project a day, however many changes the day brings.
 *
 * @param {Object} project - as stored after the change
 * @param {Object|null} actor - who made the change
 * @param {Object} [options]
 * @param {number} [options.now]
 * @param {Object} [deps]
 */
export function notifyProjectDocumentsChanged(project, actor, { now } = {}, deps) {
  if (!project?.id) return Promise.resolve([]);
  const day = dayOf(now);
  const fields = projectFields(
    project,
    'project.documents_changed',
    'notifications.project.documentsChanged',
    name => `Documents in "${name}" changed`
  );
  return Promise.all(
    projectAudience(project, actor?.id).map(ownerId =>
      notify({ ...fields, ownerId, dedupeKey: `project-docs:${project.id}:${day}` }, deps)
    )
  );
}

/**
 * The default app of a user project changed.
 *
 * @param {Object} project - as stored after the change
 * @param {Object|null} actor
 * @param {Object} [deps]
 */
export function notifyProjectDefaultAppChanged(project, actor, deps) {
  if (!project?.id) return Promise.resolve([]);
  const fields = projectFields(
    project,
    'project.default_app_changed',
    'notifications.project.defaultAppChanged',
    name => `The default app of "${name}" changed`
  );
  const version = project.updatedAt || String(Date.now());
  return Promise.all(
    projectAudience(project, actor?.id).map(ownerId =>
      notify(
        { ...fields, ownerId, dedupeKey: `project-default-app:${project.id}:${version}` },
        deps
      )
    )
  );
}

/**
 * People were added to a user project, or their role changed: each of them
 * hears of it, never the one who made the change.
 *
 * @param {Object} project - as stored after the change
 * @param {string[]} memberKeys - `user:<id>` keys of added members
 * @param {Object|null} actor
 * @param {Object} [options]
 * @param {number} [options.now]
 * @param {string[]} [options.changedKeys] - `user:<id>` keys of members whose role changed
 * @param {Object} [deps]
 */
export function notifyProjectMembersAdded(
  project,
  memberKeys,
  actor,
  { now, changedKeys = [] } = {},
  deps
) {
  if (!project?.id) return Promise.resolve([]);
  // One notification per stored members write: a retry of the same write keeps the key.
  const version = project.updatedAt || dayOf(now);
  const idsOf = keys =>
    [
      ...new Set(
        (keys || [])
          .filter(key => typeof key === 'string' && key.startsWith('user:'))
          .map(key => key.slice('user:'.length))
      )
    ].filter(id => id && id !== String(actor?.id ?? ''));
  const added = idsOf(memberKeys);
  const changed = idsOf(changedKeys).filter(id => !added.includes(id));
  const addedFields = projectFields(
    project,
    'project.added',
    'notifications.project.added',
    name => `You can now use "${name}"`
  );
  const changedFields = projectFields(
    project,
    'project.added',
    'notifications.project.roleChanged',
    name => `Your access to "${name}" changed`
  );
  const send = (ownerId, fields) =>
    notify(
      { ...fields, ownerId, dedupeKey: `project-member:${project.id}:${ownerId}:${version}` },
      deps
    );
  return Promise.all([
    ...added.map(ownerId => send(ownerId, addedFields)),
    ...changed.map(ownerId => send(ownerId, changedFields))
  ]);
}

/**
 * Someone asked for a model to be approved for a chat, and the request lies
 * in the scope of these reviewers (#4515). It leads to the request in the
 * admin area and names only the model: who asked and why is read there,
 * where each read is audited.
 *
 * @param {Object} review - as `RoutingReviewService#create` stored it
 * @param {string[]} reviewerIds - from `reviewerAudience`
 * @param {Object} [options]
 * @param {string|Object} [options.modelName] - The model's name (may be localized)
 * @param {Object} [deps]
 * @returns {Promise<Object[]>}
 */
export function notifyRoutingReviewRequested(review, reviewerIds, { modelName } = {}, deps) {
  if (review?.status !== 'open' || !review.id) return Promise.resolve([]);
  const english = typeof modelName === 'string' ? modelName : modelName?.en;
  const model = short(english) || short(review.modelId);
  const requester = String(review.requester?.id || '');
  const recipients = [...new Set((reviewerIds || []).map(String))].filter(
    id => id && id !== requester
  );
  return Promise.all(
    recipients.map(ownerId =>
      notify(
        {
          ownerId,
          kind: 'review.requested',
          textKey: 'notifications.review.requested',
          params: { modelName: model },
          fallback: `Someone asked for ${model} to be approved for a chat`,
          link: `/admin/routing-reviews/${encodeURIComponent(review.id)}`,
          source: { type: 'routing-review', id: String(review.id) },
          dedupeKey: `routing-review-requested:${review.id}:${review.createdAt || ''}:${ownerId}`
        },
        deps
      )
    )
  );
}

/** The English text of each kind of problem (`services/agents/agentProblems.js`). */
const AGENT_PROBLEM_TEXTS = {
  not_moving: name => `${name} shows no sign of life`,
  blocked: name => `${name} could not finish and needs help`,
  failing: name => `${name} failed several times in a row`,
  circling: name => `${name} repeats the same steps`,
  waiting: name => `${name} has been waiting for an answer`,
  silent: name => `${name} did not run as planned`
};

/**
 * An agent has a problem: to the people who can solve it. The kind and the
 * agent's name only, nothing of what the agent did or was asked.
 *
 * @param {Object} params
 * @param {{id: string, name: string}} params.agent
 * @param {{kind: string, cause: string, since: string}} params.problem
 * @param {string} params.link - Where the reader solves it.
 * @param {string[]} params.recipients
 * @param {Object} [deps]
 */
export function notifyAgentProblem({ agent, problem, link, recipients }, deps) {
  const textOf = AGENT_PROBLEM_TEXTS[problem?.kind];
  if (!textOf || !agent?.id) return Promise.resolve([]);
  const agentName = short(agent.name) || agent.id;
  return Promise.all(
    [...new Set((recipients || []).filter(Boolean).map(String))].map(ownerId =>
      notify(
        {
          ownerId,
          kind: 'agent.problem',
          textKey: `notifications.agentProblem.${problem.kind}`,
          params: { agentName },
          fallback: textOf(agentName),
          link,
          source: { type: 'agent', id: agent.id },
          groupKey: `agent:${agent.id}`,
          dedupeKey: `agent-problem:${agent.id}:${problem.kind}:${problem.cause}:${problem.since}:${ownerId}`
        },
        deps
      )
    )
  );
}

/**
 * Somebody became the owner of an agent.
 *
 * @param {Object} params
 * @param {{id: string, name: string}} params.agent
 * @param {string} params.ownerId
 * @param {number} params.version - Tells one change of the owner from the next.
 * @param {Object} [deps]
 */
export function notifyAgentHandedOver({ agent, ownerId, version }, deps) {
  const agentName = short(agent.name) || agent.id;
  return notify(
    {
      ownerId,
      kind: 'agent.handed_over',
      textKey: 'notifications.agentHandedOver',
      params: { agentName },
      fallback: `${agentName} is your agent now`,
      link: `/agents/${agent.id}`,
      source: { type: 'agent', id: agent.id },
      groupKey: `agent:${agent.id}`,
      dedupeKey: `agent-handed-over:${agent.id}:${version}:${ownerId}`
    },
    deps
  );
}

/**
 * The account of an agent's owner was deleted, and others use the agent: to the
 * administrators, who find it a new owner.
 *
 * @param {Object} params
 * @param {{id: string, name: string}} params.agent
 * @param {string} params.at - Since when.
 * @param {string[]} params.recipients
 * @param {Object} [deps]
 */
export function notifyAgentWithoutOwner({ agent, at, recipients }, deps) {
  const agentName = short(agent.name) || agent.id;
  return Promise.all(
    recipients.map(ownerId =>
      notify(
        {
          ownerId,
          kind: 'agent.no_owner',
          textKey: 'notifications.agentNoOwner',
          params: { agentName },
          fallback: `${agentName} has no owner any more`,
          link: `/admin/agents/${agent.id}`,
          source: { type: 'agent', id: agent.id },
          groupKey: `agent:${agent.id}`,
          dedupeKey: `agent-no-owner:${agent.id}:${at}:${ownerId}`
        },
        deps
      )
    )
  );
}

/**
 * An admin decided the approval request a person sent for a chat whose model
 * was blocked by automatic model routing. It is about the chat, like the
 * chat's other notifications: opening the chat reads it.
 *
 * @param {Object} review - as `RoutingReviewService#decide` stored it
 * @param {Object} [options]
 * @param {string|Object} [options.modelName] - The model's name (may be localized)
 *   A review without an app (never written by a chat turn) gets no link.
 * @param {Object} [deps]
 */
export function notifyRoutingReviewDecided(review, { modelName } = {}, deps) {
  const status = review?.status;
  if ((status !== 'approved' && status !== 'rejected') || !review.requester?.id) {
    return Promise.resolve({ created: false, reason: 'ignored' });
  }
  const approved = status === 'approved';
  // English, like the fallback text; a name without an English entry falls back to the id.
  const english = typeof modelName === 'string' ? modelName : modelName?.en;
  const model = short(english) || short(review.modelId);
  return notify(
    {
      ownerId: String(review.requester.id),
      kind: approved ? 'review.approved' : 'review.rejected',
      textKey: approved ? 'notifications.review.approved' : 'notifications.review.rejected',
      params: { modelName: model },
      fallback: approved
        ? `${model} was approved for your chat`
        : `${model} was not approved for your chat`,
      link: chatLink(review.appId, review.chatId),
      source: { type: 'chat', id: String(review.chatId) },
      groupKey: `chat:${review.chatId}`,
      dedupeKey: `routing-review:${review.id}:${review.decidedAt || status}`
    },
    deps
  );
}

/** Where the exports of chats are listed: those of Governance, and a person's own. */
const CHAT_EXPORTS_LINK = '/admin/governance';
const OWN_CHAT_EXPORT_LINK = '/chats?export=1';

/**
 * A member of Governance started an export of all chats: the other members hear of it.
 *
 * @param {Object} params
 * @param {Object} params.record - The export
 * @param {string[]} params.recipients
 * @param {Object} [deps]
 */
export function notifyChatExportStarted({ record, recipients }, deps) {
  const personName = short(record.ownerName);
  return Promise.all(
    recipients.map(ownerId =>
      notify(
        {
          ownerId,
          kind: 'export.started',
          textKey: 'notifications.chatExport.started',
          params: { personName },
          fallback: `${personName} started an export of all chats`,
          link: CHAT_EXPORTS_LINK,
          source: { type: 'chat-export', id: record.id },
          dedupeKey: `chat-export-started:${record.id}:${ownerId}`
        },
        deps
      )
    )
  );
}

/**
 * An export of chats ended: the person who started it hears of it.
 *
 * @param {Object} record - The export, `done` or `failed`
 * @param {Object} [deps]
 */
export function notifyChatExportEnded(record, deps) {
  const failed = record.status === 'failed';
  return notify(
    {
      ownerId: record.ownerId,
      kind: failed ? 'export.failed' : 'export.finished',
      textKey: failed ? 'notifications.chatExport.failed' : 'notifications.chatExport.finished',
      fallback: failed
        ? 'Your export of chats failed'
        : 'Your export of chats is ready. You can download it for 24 hours.',
      link: record.scope === 'own' ? OWN_CHAT_EXPORT_LINK : CHAT_EXPORTS_LINK,
      source: { type: 'chat-export', id: record.id },
      dedupeKey: `chat-export-ended:${record.id}`
    },
    deps
  );
}
