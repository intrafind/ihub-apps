// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * A blocking sub-agent (#3196): the `delegate` tool's call, from the checks
 * that may refuse it to the report its parent reads.
 *
 * A call is refused, as a result the parent's model can read (the turn goes
 * on), when:
 *
 * - the run is itself a sub-agent (`DELEGATION_DEPTH_EXCEEDED`);
 * - the task is shorter than {@link MIN_TASK_CHARS} characters, or the same
 *   (case and white space aside) as an earlier task of the run
 *   (`DELEGATION_BRIEF_REJECTED`);
 * - the app's delegation level offers no sub-agent, the run started as many
 *   as the level allows, or the user has `subAgents.maxConcurrentPerUser`
 *   working (`DELEGATION_LIMIT_REACHED`); nothing is queued;
 * - a named file is not one of the parent chat's files the user can read
 *   (`DELEGATION_FILE_NOT_ALLOWED`).
 *
 * A started child works in a hidden chat of the parent chat
 * (`ChatRepository.ensureDelegateChat`), with its own run id derived from the
 * parent's run and call ({@link childRunIdOf}): a second call of the same
 * call while the first one runs, or after it ended in this process, gets the
 * same child and its result, and starts no second one. It runs under the
 * sub-agent limits (`platform.runs.subAgents`, `services/run/limits.js`):
 * tool rounds, minutes and tokens; stopping the parent's call stops it.
 *
 * Whatever way it ends, its report (`report.js`) is stored as a Markdown
 * artifact of the parent chat and the hidden chat holds the task and the
 * report. The parent's model reads the summary.
 *
 * **Background.** A call with `background: true` returns at once, and its
 * child goes on after the parent's answer ({@link startBackground}). It is
 * refused (`DELEGATION_LIMIT_REACHED`) unless `platform.runs.subAgents.background`
 * is on, chat turns run as jobs on the run service, the user may have work
 * continue without them (`canUseScheduledTasks`: never a guest), the parent
 * chat is saved and the user's, the run is not tainted, and the chain of runs
 * no person started stays within the wake limits. The child cannot ask
 * anybody, so it only gets tools that read (`assemble/fromBrief.js`) and never a
 * write tool. When it ends, its report is written as a
 * `delegate.report` event of origin `child_report` to the parent chat's queue,
 * which wakes the chat (`reportWake.js`). A child that was stopped (its Stop,
 * `cancel_sub_agent`, the chat's deletion) brings no report back.
 *
 * @module services/delegation/childRun
 */

import { pauseRefusalOf } from '../agents/agentPause.js';
import configCache from '../../configCache.js';
import logger from '../../utils/logger.js';
import { isFeatureEnabled } from '../../featureRegistry.js';
import { resolve as resolveLimits, minutesToMs, wrapUpAfterMs } from '../run/limits.js';
import { MAX_RUN_DEPTH, isRunContext } from '../run/RunContext.js';
import { boundCarriedBasis } from '../chat/answerBasis.js';
import { reportedBasis } from './childBasis.js';
import { HeadlessHost } from '../run/hosts/HeadlessHost.js';
import { POOL_REFUSALS, getSubAgentPool, getWorkingStore, ttlOf } from './workingStore.js';
import { currentRunScope } from '../../utils/runScope.js';
import { delegationAllowanceOfApp } from './delegationLevel.js';
import {
  buildReport,
  endReasonOf,
  openQuestionsOf,
  reportPayload,
  reportResult
} from './report.js';
import {
  BACKGROUND_STOP_CODES,
  cancelBackgroundForShutdown,
  registerBackground
} from './background.js';
import { getBackgroundRegistry } from './backgroundRegistry.js';
import { logAudit } from '../AuditLogService.js';
import {
  recordSubAgentEnded,
  recordSubAgentRefused,
  recordSubAgentStarted
} from '../../telemetry/metrics.js';
import { fallbackText } from '../../utils/errorResponse.js';
import {
  _resetChildOutcomes,
  childOutcomeOf,
  markRunning,
  recordOutcome,
  runningSubAgentsOf
} from './childOutcomes.js';
import {
  childApprovalSeam,
  childQuestionSeam,
  childSurfaceOf,
  endChildInParentChat
} from './childInteractions.js';
import { tallyRun } from '../chat/chatTokenUsage.js';
import { childChatIdOf, childRunIdOf, normalizedTask, titleOfTask } from './childRunIds.js';
import { DEFAULT_MAX_FILE_CHARS, fileCharsInAll, readUpTo, shareOfFiles } from './fileExcerpts.js';
import { CHILD_REFUSAL_REASONS } from '../../../shared/runEvents.js';

export { childChatIdOf, childRunIdOf, normalizedTask, titleOfTask };
export { childOutcomeOf, runningSubAgentsOf };

/** The time a sub-agent keeps for writing its report: a fifth of its limit, a minute at most. */
const COMPONENT = 'Delegation';

/** Characters a task has at least. */
export const MIN_TASK_CHARS = 40;

/** Characters of a task, and of the context handed over, at most. */
export const MAX_TASK_CHARS = 8000;
export const MAX_CONTEXT_CHARS = 20000;

/** Files one call may hand over. */
export const MAX_FILES = 5;

/** Runs whose sub-agents are counted at once; the oldest is forgotten first. */
const MAX_TRACKED_RUNS = 5000;

/** No sub-agent starts with fewer tokens left for it than this. */
const MIN_SUB_AGENT_TOKENS = 10000;

/** Ended children whose result a repeated call gets. */
const MAX_SETTLED = 500;

/** Codes of a refused call. */
export const DELEGATION_CODES = Object.freeze({
  DEPTH_EXCEEDED: 'DELEGATION_DEPTH_EXCEEDED',
  LIMIT_REACHED: 'DELEGATION_LIMIT_REACHED',
  FILE_NOT_ALLOWED: 'DELEGATION_FILE_NOT_ALLOWED',
  BRIEF_REJECTED: 'DELEGATION_BRIEF_REJECTED'
});

/** Per parent run: the sub-agents started and the tasks given. */
const runs = new Map();
/** Children in progress, by run id: a repeated call waits for the same one. */
const inflight = new Map();
/** Results of ended children, by run id. */
const settled = new Map();

/** Forget everything counted. Tests only. */
export function _resetDelegationState() {
  runs.clear();
  getWorkingStore()._reset();
  getSubAgentPool()._reset();
  inflight.clear();
  settled.clear();
  _resetChildOutcomes();
}

/**
 * The sub-agents a principal has working in this process. The limit counts
 * the ones of every process (`workingStore.js`).
 */
export function workingCount(principalId) {
  return getWorkingStore().localCount(String(principalId));
}

/**
 * The model the calling run uses, as its config: its setting **Sub-agents** can
 * lower the app's level. Null when it cannot be told; the app's level then counts.
 */
function modelOfRun(app) {
  const modelId = currentRunScope()?.modelId || app?.preferredModel;
  if (!modelId) return null;
  const models = configCache.getModels?.()?.data;
  return (Array.isArray(models) ? models : []).find(model => model?.id === modelId) || null;
}

/**
 * What a call that starts no sub-agent returns. `reason` says why, from a
 * closed set (`SUB_AGENT_REFUSALS`, telemetry/metrics.js): the model reads it,
 * and the refusal is counted and audited by it.
 */
function refusal(code, message, reason) {
  return { error: message, code, ...(reason ? { reason } : {}) };
}

/**
 * An audit entry for a sub-agent (#4662): who delegated, in which run and
 * app. Ids only: never the task, the title or a file name.
 */
function auditSubAgent({ principal, childRunId, action = 'execute', result, summary, details }) {
  logAudit({
    action,
    resource: 'subAgent',
    resourceId: childRunId,
    actor: {
      id: String(principal?.id ?? 'unknown'),
      name: String(principal?.id ?? 'unknown'),
      groups: [],
      authenticated: principal?.anonymous !== true
    },
    source: 'web',
    ...(result ? { result } : {}),
    summary,
    details
  });
}

function runEntry(runId) {
  let entry = runs.get(runId);
  if (!entry) {
    if (runs.size >= MAX_TRACKED_RUNS) runs.delete(runs.keys().next().value);
    entry = { started: 0, tasks: new Set(), tokens: 0 };
    runs.set(runId, entry);
  }
  return entry;
}

function remember(childRunId, result) {
  if (settled.size >= MAX_SETTLED) settled.delete(settled.keys().next().value);
  settled.set(childRunId, result);
}

/**
 * The run id and call id of the current call: the tool runner's
 * idempotency key is `<runId>:<callId>`, with `#<n>` behind an id the model
 * used before (`AgentLoop`).
 */
function callOf(run, idempotencyKey) {
  const key = typeof idempotencyKey === 'string' ? idempotencyKey : '';
  const prefix = `${run.runId}:`;
  return key.startsWith(prefix) ? key.slice(prefix.length).replace(/#\d+$/, '') : key || null;
}

/**
 * The host of a child. It keeps how the loop ended. With a surface (the
 * parent's chat, while the parent's answer streams there) its approvals and
 * questions go to the person in that chat (`childInteractions.js`); without
 * one nobody can answer it, as a headless run.
 */
export class ChildHost extends HeadlessHost {
  /**
   * @param {Object} [options]
   * @param {Object|null} [options.surface] - from `childSurfaceOf`
   */
  constructor({ surface = null, ...rest } = {}) {
    super(rest);
    this.surface = surface;
    if (surface) this.interactions = 'parent';
  }

  /** The approval and question seams of a child that asks in its parent's chat. */
  gates({ app, platform }) {
    if (!this.surface) return {};
    return {
      approvalGate: childApprovalSeam({ surface: this.surface, app, platform }),
      questionGate: childQuestionSeam({ surface: this.surface })
    };
  }

  completed(params) {
    return {
      ...super.completed(params),
      loopStatus: params.result?.status || null,
      budgetReason: params.result?.budgetReason || null,
      // What the sub-agent's work rests on: the answer names it as its own basis.
      basis: boundCarriedBasis({
        knowledgeSources: params.result?.knowledgeSources,
        integrations: params.result?.integrations
      })
    };
  }

  failed({ runId, error }) {
    return {
      ...super.failed({ runId, error }),
      error: {
        message: error?.message || 'The sub-agent failed',
        code: error?.code,
        ...(error?.providerCode ? { providerCode: error.providerCode } : {})
      }
    };
  }
}

/**
 * The text of the parent chat's files a call names, or the id of one the
 * user cannot read there.
 *
 * @returns {Promise<{files: Array<{id: string, name: string, text: string, totalChars?: number,
 *   note?: string}>}|{denied: string}>}
 */
async function readFiles(fileIds, { user, chatId, perFile, inAll }) {
  const ids = [...new Set(fileIds.map(id => String(id).trim()).filter(Boolean))];
  if (ids.length === 0) return { files: [] };
  const { read } = await import('../../tools/chatFiles.js');
  const most = Math.min(perFile, inAll);
  const found = [];
  for (const fileId of ids.slice(0, MAX_FILES)) {
    const file = await readUpTo(offset => read({ fileId, offset, user, chatId }), most);
    if (!file) return { denied: fileId };
    found.push({ ...file, id: fileId, name: String(file.name || fileId) });
  }
  const shares = shareOfFiles(
    found.map(file => file.text.length),
    { perFile, inAll }
  );
  return {
    files: found.map((file, index) => ({
      ...file,
      text: file.text.slice(0, shares[index])
    }))
  };
}

/**
 * The hidden chat of a child, or null when the parent chat is not stored.
 */
async function hiddenChatOf({ parentChatId, childChatId, principal, app, modelId, title }) {
  try {
    const [{ getChatRepository, isPersistableChatId }, { resolveChatOwner }] = await Promise.all([
      import('../chat/ChatRepository.js'),
      import('../chat/chatOwner.js')
    ]);
    if (!isPersistableChatId(parentChatId)) return null;
    const repository = getChatRepository();
    const parent = await repository.getChat(parentChatId);
    if (!parent) return null;
    const owner = await resolveChatOwner(principal, { mode: parent.identityMode });
    if (!owner?.id) return null;
    const chat = await repository.ensureDelegateChat({
      parentChatId,
      chatId: childChatId,
      ownerId: owner.id,
      appId: app.id,
      modelId,
      title,
      origin: { kind: 'sub-agent' }
    });
    return chat ? { repository, chat } : null;
  } catch (error) {
    logger.warn('Could not create the chat of a sub-agent', {
      component: COMPONENT,
      error: error.message
    });
    return null;
  }
}

/** Store the task and the report in the hidden chat. Best effort. */
async function recordInHiddenChat(hidden, { childRunId, task, report }) {
  if (!hidden) return;
  try {
    const { briefChatMessage } = await import('../run/assemble/fromBrief.js');
    await hidden.repository.appendMessage(hidden.chat.id, briefChatMessage(task));
    await hidden.repository.appendMessage(hidden.chat.id, {
      role: 'assistant',
      content: report,
      runId: childRunId
    });
  } catch (error) {
    logger.warn('Could not store the report in the chat of a sub-agent', {
      component: COMPONENT,
      error: error.message
    });
  }
}

/**
 * Record where the child stands on its hidden chat (`ChatRepository.recordDelegate`):
 * what `GET /api/chats/{chatId}/delegates` lists. Best effort.
 *
 * @returns {Promise<boolean>} whether the record was written
 */
async function recordInParentList(hidden, delegate) {
  if (!hidden) return false;
  try {
    await hidden.repository.recordDelegate(hidden.chat.id, delegate);
    return true;
  } catch (error) {
    logger.warn('Could not record the state of a sub-agent', {
      component: COMPONENT,
      error: error.message
    });
    return false;
  }
}

/** Store the report as a Markdown artifact of the parent chat. */
export async function storeReport({ parentChatId, childRunId, title, report }) {
  try {
    const [{ getArtifactRepository }, { isPersistableChatId }] = await Promise.all([
      import('../artifacts/ArtifactRepository.js'),
      import('../chat/ChatRepository.js')
    ]);
    if (!isPersistableChatId(parentChatId)) return null;
    return await getArtifactRepository().put(
      { type: 'chat', id: parentChatId },
      {
        kind: 'document',
        mimeType: 'text/markdown',
        data: Buffer.from(report, 'utf8').toString('base64'),
        name: `Sub-agent report: ${title}`.slice(0, 200),
        runId: childRunId
      }
    );
  } catch (error) {
    logger.warn('Could not store the report of a sub-agent', {
      component: COMPONENT,
      error: error.message
    });
    return null;
  }
}

/**
 * Run one `delegate` call.
 *
 * @param {Object} params - the tool's params: `task`, `context`, `files`, and
 *   iHub's own `user`, `chatId`, `appConfig`, `language`, `integrationScopes`,
 *   `integrationSearches`
 * @param {Object} options - the tool runner's: `run` (the parent's run
 *   context), `signal`, `idempotencyKey`
 * @param {Object} [deps] - collaborators, for tests
 * @param {{spawnChild: Function}} [deps.runService]
 * @returns {Promise<string|Object>} the framed report, or a refusal `{ error, code }`
 */
export async function delegate(params = {}, options = {}, deps = {}) {
  const run = options.run;
  const app = params.appConfig;
  const principal = run?.principal;
  if (!isRunContext(run) || !run.runId || !app?.id || !principal) {
    return refusal(
      DELEGATION_CODES.LIMIT_REACHED,
      'Sub-agents are not available in this conversation. Do the task yourself.',
      'unavailable'
    );
  }
  if (run.depth >= MAX_RUN_DEPTH) {
    return refusal(
      DELEGATION_CODES.DEPTH_EXCEEDED,
      'You are a sub-agent and cannot start a sub-agent of your own. Do the task yourself.',
      'depth'
    );
  }
  const callId = callOf(run, options.idempotencyKey);
  const childRunId = childRunIdOf(run.runId, callId || `${Date.now()}`);
  if (settled.has(childRunId)) return settled.get(childRunId);
  if (inflight.has(childRunId)) return inflight.get(childRunId);
  // Registered before the first await: a second attempt of the call waits for
  // this one, whatever it comes to.
  const attempt = admitAndRun({ run, app, principal, params, options, deps, childRunId }).finally(
    () => inflight.delete(childRunId)
  );
  inflight.set(childRunId, attempt);
  const result = await attempt;
  if (typeof result === 'string') remember(childRunId, result);
  else if (result?.code) {
    recordOutcome(childRunId, {
      state: 'refused',
      refusal: {
        code: result.code,
        title: fallbackText(result.code),
        // Why, as one of a closed set: the row words it for the person.
        ...(CHILD_REFUSAL_REASONS.includes(result.reason) ? { reason: result.reason } : {})
      }
    });
    const reason = result.reason || 'other';
    recordSubAgentRefused(reason);
    auditSubAgent({
      principal,
      childRunId,
      result: 'failure',
      summary: `A sub-agent was not started (${reason})`,
      details: { parentRunId: run.runId, appId: app.id, reason }
    });
    logger.info('Sub-agent refused', {
      component: COMPONENT,
      parentRunId: run.runId,
      code: result.code,
      reason
    });
  }
  return result;
}

/** The checks of a call, then its child. */
async function admitAndRun({ run, app, principal, params, options, deps, childRunId }) {
  const task = typeof params.task === 'string' ? params.task.trim().slice(0, MAX_TASK_CHARS) : '';
  const context =
    typeof params.context === 'string' ? params.context.trim().slice(0, MAX_CONTEXT_CHARS) : '';
  const entry = runEntry(run.runId);
  if (task.length < MIN_TASK_CHARS) {
    return refusal(
      DELEGATION_CODES.BRIEF_REJECTED,
      `The task is too short. Describe in at least ${MIN_TASK_CHARS} characters what the sub-agent should find out and what it should report.`,
      'task_rejected'
    );
  }
  // The run goes on without a sub-agent once its agent is paused.
  const paused = await pauseRefusalOf(run.agentId);
  if (paused) {
    return refusal(paused.code, `${paused.message}. Do the task yourself.`, 'agent_paused');
  }
  const normalized = normalizedTask(task);
  if (entry.tasks.has(normalized)) {
    return refusal(
      DELEGATION_CODES.BRIEF_REJECTED,
      'A sub-agent already got this task in this answer. Use its report, or give a different task.',
      'duplicate_task'
    );
  }

  const features = configCache.getFeatures?.();
  const limits = resolveLimits('subAgent', principal);
  const background = params.background === true;
  const allowance = isFeatureEnabled('subAgents', features)
    ? delegationAllowanceOfApp(app, limits, modelOfRun(app))
    : { offered: false, maxPerRun: 0 };
  if (!allowance.offered) {
    return refusal(
      DELEGATION_CODES.LIMIT_REACHED,
      'This app may not start sub-agents. Do the task yourself.',
      'level_off'
    );
  }
  const principalId = String(principal.id ?? '');
  const maxWorking = Number.isFinite(limits.maxConcurrentPerUser)
    ? limits.maxConcurrentPerUser
    : Infinity;
  const perUserRefusal = () =>
    refusal(
      DELEGATION_CODES.LIMIT_REACHED,
      'As many sub-agents are working for this user as allowed. Do the task yourself, or try again later.',
      'per_user'
    );
  // The tokens of all sub-agents of this answer together: a sub-agent gets what is left, and
  // none starts with less than a sub-agent needs to do anything.
  const tokenCeiling = Number.isFinite(limits.maxTokensPerAnswer)
    ? limits.maxTokensPerAnswer
    : Infinity;
  const ownTokens = allowance.maxTokens || Infinity;
  const tokenFloor = Math.min(MIN_SUB_AGENT_TOKENS, ownTokens, tokenCeiling);
  // Checked again after anything awaited: calls of one step run side by side.
  const limitRefusal = () => {
    if (entry.started >= allowance.maxPerRun) {
      return refusal(
        DELEGATION_CODES.LIMIT_REACHED,
        `This answer already started ${entry.started} sub-agents, as many as it may. Do the rest yourself.`,
        'per_answer'
      );
    }
    if (workingCount(principalId) >= maxWorking) return perUserRefusal();
    if (tokenCeiling - entry.tokens < tokenFloor) {
      return refusal(
        DELEGATION_CODES.LIMIT_REACHED,
        'The sub-agents of this answer have used the tokens they may use together. Do the rest yourself.',
        'per_answer_tokens'
      );
    }
    return null;
  };
  const overLimit = limitRefusal();
  if (overLimit) return overLimit;

  let parentChat = null;
  if (background) {
    const checked = await backgroundCheck({
      run,
      user: params.user || principal,
      limits,
      chatId: params.chatId,
      deps: deps.background || {}
    });
    if (checked.refusal) return checked.refusal;
    parentChat = checked.chat;
    // A second call of the same task while the checks were awaited.
    if (entry.tasks.has(normalized)) {
      return refusal(
        DELEGATION_CODES.BRIEF_REJECTED,
        'A sub-agent already got this task in this answer. Use its report, or give a different task.',
        'duplicate_task'
      );
    }
    // Calls of the same step that started while the checks were awaited.
    const overLimitNow = limitRefusal();
    if (overLimitNow) return overLimitNow;
  }

  // Counted before anything is awaited: a call that runs side by side sees it.
  entry.started += 1;
  entry.tasks.add(normalized);
  // Held for this sub-agent until it ends; what it did not use goes back to the answer.
  const tokenBudget = Math.min(ownTokens, tokenCeiling - entry.tokens);
  const heldTokens = Number.isFinite(tokenBudget) ? tokenBudget : 0;
  entry.tokens += heldTokens;
  const unreserve = () => {
    entry.started -= 1;
    entry.tasks.delete(normalized);
    entry.tokens -= heldTokens;
  };
  // The place of this user, among the sub-agents of every server process: this process counts
  // it at once, the shared record decides.
  const store = getWorkingStore();
  const place = { cap: maxWorking, ttlMs: ttlOf(limits.maxWallClockMinutes) };
  const taken = await store.take(principalId, childRunId, place);
  if (!taken.ok) {
    unreserve();
    return perUserRefusal();
  }
  // The places of the installation and of the model, when an admin set them.
  const pool = getSubAgentPool();
  const poolPlace = {
    modelId: currentRunScope()?.modelId || app?.preferredModel || null,
    cap: Number.isFinite(limits.maxConcurrent) ? limits.maxConcurrent : Infinity,
    capPerModel: Number.isFinite(limits.maxConcurrentPerModel)
      ? limits.maxConcurrentPerModel
      : Infinity,
    ttlMs: place.ttlMs
  };
  const pooled = await pool.take(childRunId, poolPlace);
  if (!pooled.ok) {
    store.release(principalId, childRunId).catch(() => {});
    unreserve();
    return pooled.reason === POOL_REFUSALS.MODEL
      ? refusal(
          DELEGATION_CODES.LIMIT_REACHED,
          'As many sub-agents are working with this model as allowed. Do the task yourself, or try again later.',
          'per_model'
        )
      : refusal(
          DELEGATION_CODES.LIMIT_REACHED,
          'As many sub-agents are working as this installation allows. Do the task yourself, or try again later.',
          'installation'
        );
  }
  let released = false;
  const release = () => {
    if (released) return;
    released = true;
    // Not awaited: an entry that stays ends by itself.
    store.release(principalId, childRunId).catch(() => {});
    pool.release(childRunId).catch(() => {});
  };

  const fileIds = Array.isArray(params.files) ? params.files : [];
  if (fileIds.length > MAX_FILES) {
    release();
    unreserve();
    return refusal(
      DELEGATION_CODES.FILE_NOT_ALLOWED,
      `A sub-agent can be given at most ${MAX_FILES} files.`,
      'file_not_allowed'
    );
  }
  let read;
  try {
    read = await readFiles(fileIds, {
      user: principal,
      chatId: params.chatId,
      perFile: Number.isFinite(limits.maxFileChars) ? limits.maxFileChars : DEFAULT_MAX_FILE_CHARS,
      inAll: fileCharsInAll({
        contextWindow: Number(modelOfRun(app)?.contextWindow),
        tokenBudget
      })
    });
  } catch {
    read = { denied: String(fileIds[0] ?? '') };
  }
  if (read.denied) {
    release();
    unreserve();
    return refusal(
      DELEGATION_CODES.FILE_NOT_ALLOWED,
      `The file "${String(read.denied).slice(0, 100)}" is not a file of this chat that can be read. Give only ids from chat_files_list.`,
      'file_not_allowed'
    );
  }

  // While it waits for the person, the child does not count as working.
  const slot = {
    release() {
      store.release(principalId, childRunId).catch(() => {});
      pool.release(childRunId).catch(() => {});
    },
    // Taken back without a check: the sub-agent goes on with the person's answer.
    take() {
      if (released) return;
      store.take(principalId, childRunId, { ttlMs: place.ttlMs }).catch(() => {});
      if (poolPlace.cap !== Infinity || poolPlace.capPerModel !== Infinity) {
        pool
          .take(childRunId, { modelId: poolPlace.modelId, ttlMs: place.ttlMs, hold: true })
          .catch(() => {});
      }
    }
  };
  const child = {
    run,
    app,
    params,
    task,
    context,
    files: read.files,
    childRunId,
    limits,
    allowance,
    tokens: {
      budget: tokenBudget,
      // What the sub-agent used counts from here on, not what was held for it.
      settle(used) {
        entry.tokens += used - heldTokens;
      }
    },
    runService: deps.runService
  };
  if (background) {
    return startBackground({
      child,
      parentChat,
      user: params.user || principal,
      release,
      deps: deps.background || {}
    });
  }
  return runChild({ ...child, slot, signal: options.signal }).finally(release);
}

/** The message of a call that cannot start its child in the background. */
const BACKGROUND_UNAVAILABLE =
  'A sub-agent cannot work in the background here. Call delegate without background and wait for its report.';

/** The generation of the run a report wakes: one more than the parent's (a person's run is 0). */
function nextGenerationOf(run) {
  const own = Number.isInteger(run?.generation) && run.generation > 0 ? run.generation : 0;
  return own + 1;
}

/**
 * Whether a call may start its child in the background, and the parent chat
 * the report goes to.
 *
 * @param {Object} params
 * @param {Readonly<Object>} params.run - the parent's run context
 * @param {Object} params.user - the expanded principal of the run
 * @param {Object} params.limits - `resolve('subAgent')`
 * @param {string} params.chatId - the parent chat
 * @param {Object} [params.deps] - `platform`, `canUse`, `repository`, for tests
 * @returns {Promise<{chat: Object}|{refusal: Object}>}
 */
async function backgroundCheck({ run, user, limits, chatId, deps = {} }) {
  const refuse = message => ({
    refusal: refusal(DELEGATION_CODES.LIMIT_REACHED, message, 'background_not_allowed')
  });
  if (limits.background !== true) return refuse(BACKGROUND_UNAVAILABLE);
  const platform = deps.platform || configCache.getPlatform?.() || {};
  const [{ chatJobs, chatOnRunService }, { wakeLimitsOf }] = await Promise.all([
    import('../run/RunService.js'),
    import('../run/events/wakeLimits.js')
  ]);
  if (!chatJobs(platform) || !chatOnRunService(platform)) return refuse(BACKGROUND_UNAVAILABLE);
  if (run.taint === true) {
    return {
      refusal: refusal(
        DELEGATION_CODES.LIMIT_REACHED,
        'This answer read content from outside, so a sub-agent cannot continue in the background from it. Call delegate without background and wait for its report.',
        'background_outside_content'
      )
    };
  }
  const canUse =
    deps.canUse || (await import('../scheduler/tasks/taskPolicy.js')).canUseScheduledTasks;
  if (!canUse(user)) {
    return refuse(
      'Work cannot continue in the background for this user. Call delegate without background and wait for its report.'
    );
  }
  if (nextGenerationOf(run) > wakeLimitsOf(platform).maxGenerations) {
    return refuse(
      'This chat has continued by itself as often as allowed without a message from the user. Call delegate without background and wait for its report.'
    );
  }
  const notSaved = () =>
    refuse(
      'A sub-agent can only continue in the background in a saved chat. Call delegate without background and wait for its report.'
    );
  try {
    const [{ getChatRepository, isPersistableChatId }, { resolveChatOwner }] = await Promise.all([
      import('../chat/ChatRepository.js'),
      import('../chat/chatOwner.js')
    ]);
    if (!isPersistableChatId(chatId)) return notSaved();
    const repository = deps.repository || getChatRepository();
    const chat = await repository.getChat(chatId);
    if (!chat || chat.temporary === true) return notSaved();
    const owner = await resolveChatOwner(run.principal, { mode: chat.identityMode });
    if (!owner?.id || String(owner.id) !== String(chat.ownerId)) return notSaved();
    return { chat };
  } catch (error) {
    logger.warn('Whether a sub-agent can work in the background could not be read', {
      component: COMPONENT,
      error: error.message
    });
    return notSaved();
  }
}

/** Background children in progress, by run id: the shutdown and tests wait for them. */
const backgroundDone = new Map();

/** How long a shutdown waits for its background sub-agents to write their reports. */
export const SHUTDOWN_REPORT_GRACE_MS = 2000;

/**
 * The server shuts down: every background sub-agent of this process is told
 * to end, and gets a short time to store what it found and to report to its
 * chat (reason `restart`). One that does not make it stays in the registry,
 * and the next start reports it as lost (`lostSubAgents.js`).
 *
 * @param {Object} [options]
 * @param {number} [options.graceMs]
 * @returns {Promise<{stopped: number, reported: number}>} `reported`: ended within the time
 */
export async function endBackgroundAtShutdown({ graceMs = SHUTDOWN_REPORT_GRACE_MS } = {}) {
  const stopped = cancelBackgroundForShutdown();
  if (stopped.length === 0) return { stopped: 0, reported: 0 };
  let reported = 0;
  const ended = stopped.map(runId =>
    Promise.resolve(backgroundDone.get(runId)).then(() => {
      reported += 1;
    })
  );
  let timer;
  await Promise.race([
    Promise.all(ended),
    new Promise(resolve => {
      timer = setTimeout(resolve, graceMs);
      timer.unref?.();
    })
  ]);
  clearTimeout(timer);
  logger.info('Background sub-agents were ended at the shutdown', {
    component: COMPONENT,
    stopped: stopped.length,
    reported
  });
  return { stopped: stopped.length, reported };
}

/**
 * Keep a background sub-agent in the registry while it works, so that a start
 * after a restart can tell its chat that it was lost.
 *
 * @returns {Promise<boolean>} whether it was written
 */
async function keepInRegistry({ child, parentChat, user, startedAt, registry }) {
  const { run, params, app, childRunId, limits } = child;
  try {
    const [{ personPrincipalRef }, { workerIdOf }] = await Promise.all([
      import('../chat/chatTurnJob.js'),
      import('../run/jobs/JobStore.js')
    ]);
    return await registry.add(String(parentChat.ownerId), {
      runId: childRunId,
      chatId: params.chatId,
      parentRunId: run.runId,
      generation: nextGenerationOf(run),
      by: String(run.principal?.id ?? ''),
      app: String(app.id),
      owner: personPrincipalRef(user),
      workerId: workerIdOf(),
      startedAt,
      until: Date.now() + ttlOf(limits.maxWallClockMinutes),
      ...(typeof params.language === 'string' ? { language: params.language } : {}),
      ...(Number.isFinite(limits.maxOutputChars) ? { maxChars: limits.maxOutputChars } : {})
    });
  } catch (error) {
    logger.warn('A background sub-agent could not be kept for a restart', {
      component: COMPONENT,
      runId: childRunId,
      error: error.message
    });
    return false;
  }
}

/** Wait for a background child of this process to end. Tests only. */
export async function _backgroundEnded(childRunId) {
  await backgroundDone.get(childRunId);
}

/**
 * Start a child in the background: it runs on after the call returned, and
 * its report wakes the parent chat when it ends. It does not follow the
 * parent's signal, which ends with the parent's answer; its own Stop, the
 * parent chat's tools and the chat's deletion stop it (`background.js`).
 *
 * @returns {string} what the parent's model reads now
 */
function startBackground({ child, parentChat, user, release, deps }) {
  const { run, params, task, childRunId } = child;
  const title = titleOfTask(task);
  const controller = new AbortController();
  const startedAt = new Date().toISOString();
  const forget = registerBackground(childRunId, {
    controller,
    chatId: params.chatId,
    ownerId: String(parentChat.ownerId),
    parentRunId: run.runId,
    title,
    startedAt
  });
  const registry = deps.registry || getBackgroundRegistry();
  const kept = keepInRegistry({ child, parentChat, user, startedAt, registry });
  recordOutcome(childRunId, { state: 'background' });
  const done = runChild({
    ...child,
    signal: controller.signal,
    background: { chat: parentChat, user, queue: deps.queue || null }
  })
    .catch(error => {
      logger.warn('A background sub-agent failed', {
        component: COMPONENT,
        runId: childRunId,
        error: error.message
      });
    })
    .finally(async () => {
      forget();
      release();
      // After its own write: an entry written late would stay for good.
      if (await kept) await registry.remove(String(parentChat.ownerId), childRunId);
      backgroundDone.delete(childRunId);
    });
  backgroundDone.set(childRunId, done);
  logger.info('Sub-agent continues in the background', {
    component: COMPONENT,
    runId: childRunId,
    parentRunId: run.runId
  });
  return [
    `The sub-agent works in the background on: ${title}`,
    'Its report does not come in this answer. When the sub-agent ends, its report comes back to this chat and you continue then.',
    'Tell the user that it continues in the background. Do not wait for it, and do not do its task yourself.'
  ].join('\n');
}

/**
 * Write a background child's report to its parent chat's queue: it wakes the
 * chat (`reportWake.js`). Best effort: the report is stored in the chat either way.
 */
async function postReport({
  run,
  params,
  app,
  childRunId,
  title,
  state,
  report,
  limits,
  artifact,
  background
}) {
  try {
    const [
      { getEventQueue },
      { personPrincipalRef },
      { noteReportWritten, REPORT_EVENT_TYPE, REPORT_ORIGIN }
    ] = await Promise.all([
      import('../run/events/EventQueue.js'),
      import('../chat/chatTurnJob.js'),
      import('./reportWake.js')
    ]);
    const queue = background.queue || getEventQueue();
    if (!queue.available) return null;
    const payload = reportPayload({
      childRunId,
      state,
      report,
      maxChars: limits.maxOutputChars,
      artifact,
      extra: { title, app: String(app.id), depth: '1' }
    });
    const event = await queue.create({
      chatId: params.chatId,
      ownerId: String(background.chat.ownerId),
      type: REPORT_EVENT_TYPE,
      origin: REPORT_ORIGIN,
      by: String(run.principal?.id ?? ''),
      generation: nextGenerationOf(run),
      taint: true,
      runId: run.runId,
      payload: { ...payload, owner: personPrincipalRef(background.user) }
    });
    noteReportWritten(event);
    return event;
  } catch (error) {
    logger.warn('The report of a background sub-agent could not reach its chat', {
      component: COMPONENT,
      runId: childRunId,
      error: error.code || error.message
    });
    return null;
  }
}

/** Start the child, wait for it, store its report and frame the summary. */
async function runChild({
  run,
  app,
  params,
  task,
  context,
  files,
  childRunId,
  limits,
  tokens: answerTokens = { budget: Infinity, settle() {} },
  slot = null,
  signal,
  runService,
  background = null
}) {
  const title = titleOfTask(task);
  const modelId = currentRunScope()?.modelId || app.preferredModel || undefined;
  const hidden = await hiddenChatOf({
    parentChatId: params.chatId,
    childChatId: childChatIdOf(childRunId),
    principal: run.principal,
    app,
    modelId,
    title
  });
  const service = runService || (await import('../run/RunService.js')).runService;
  const startedAt = Date.now();
  const unmark = markRunning(run.runId, {
    runId: childRunId,
    title,
    startedAt: new Date(startedAt).toISOString()
  });
  await recordInParentList(hidden, {
    runId: childRunId,
    parentRunId: run.runId,
    state: 'running',
    startedAt: new Date(startedAt).toISOString(),
    ...(background ? { background: true } : {})
  });
  const mode = background ? 'background' : 'wait';
  recordSubAgentStarted(mode);
  auditSubAgent({
    principal: run.principal,
    childRunId,
    summary: `A sub-agent was started (${mode})`,
    details: { parentRunId: run.runId, appId: app.id, mode }
  });
  logger.info('Sub-agent started', {
    component: COMPONENT,
    runId: childRunId,
    parentRunId: run.runId,
    files: files.length
  });
  // The child's cards go to the parent chat while the parent's answer streams
  // there. A background child outlives that answer: nobody can answer it.
  const surface = background
    ? null
    : childSurfaceOf({
        parent: run,
        chatId: params.chatId,
        childRunId,
        title,
        app,
        language: params.language,
        signal,
        onWaitStart: slot?.release,
        onWaitEnd: slot?.take
      });
  let outcome;
  // Counted per model call, so a sub-agent that failed or was stopped has its tokens too.
  const endTally = tallyRun(childRunId, {
    chatId: hidden?.chat?.id,
    parentChatId: hidden ? params.chatId : null
  });
  try {
    outcome = await service.spawnChild(
      run,
      {
        runId: childRunId,
        app,
        modelId,
        brief: { task, context, files },
        handedFiles:
          files.length > 0 ? { chatId: params.chatId, fileIds: files.map(file => file.id) } : null,
        chatId: hidden?.chat?.id || `agent:${run.runId}:${childRunId.slice(-8)}`,
        language: params.language,
        // What the person switched on in the chat counts for its sub-agents too.
        enabledTools: params.chatToolSelection?.enabledTools ?? undefined,
        websearchEnabled: params.chatToolSelection?.websearchEnabled ?? undefined,
        integrationScopes: params.integrationScopes || {},
        integrationSearches: params.integrationSearches || {},
        budget: {
          ...(limits.maxToolRounds ? { maxToolRounds: limits.maxToolRounds } : {}),
          ...(minutesToMs(limits.maxWallClockMinutes)
            ? {
                maxWallClockMs: minutesToMs(limits.maxWallClockMinutes),
                wrapUpAfterMs: wrapUpAfterMs(minutesToMs(limits.maxWallClockMinutes))
              }
            : {}),
          ...(Number.isFinite(answerTokens.budget) ? { maxTokensPerRun: answerTokens.budget } : {})
        },
        signal
      },
      new ChildHost({ surface })
    );
  } catch (error) {
    outcome = { status: 'error', error: { message: error.message } };
  } finally {
    unmark();
  }
  const tokens = endTally();
  answerTokens.settle(tokens.inputTokens + tokens.outputTokens);
  if (tokens.inputTokens + tokens.outputTokens > 0) outcome = { ...outcome, tokens };
  if (signal?.aborted && outcome?.status !== 'ok') {
    outcome = { ...outcome, aborted: true, stopCode: signal.reason?.code || null };
  }
  // The hidden chat's record ends whatever happens below: a `running` left
  // behind would list the sub-agent as running for good.
  let recordedEnd = false;
  try {
    return await finishChild({
      run,
      app,
      background,
      params,
      task,
      title,
      hidden,
      childRunId,
      limits,
      startedAt,
      surface,
      outcome,
      onRecordedEnd: () => {
        recordedEnd = true;
      }
    });
  } finally {
    if (!recordedEnd) {
      await recordInParentList(hidden, {
        runId: childRunId,
        parentRunId: run.runId,
        state: 'failed',
        reason: 'error',
        startedAt: new Date(startedAt).toISOString(),
        endedAt: new Date().toISOString(),
        ...(background ? { background: true } : {})
      });
    }
  }
}

/**
 * What follows a sub-agent's run: the end of its run in the parent chat, its
 * report, and where it stands in the hidden chat's record.
 *
 * @returns {Promise<Object>} the `delegate` call's result
 */
async function finishChild({
  run,
  app,
  background = null,
  params,
  task,
  title,
  hidden,
  childRunId,
  limits,
  startedAt,
  surface,
  outcome,
  onRecordedEnd
}) {
  endChildInParentChat(surface, {
    status: outcome?.aborted ? 'aborted' : outcome?.status === 'ok' ? 'completed' : 'error',
    finishReason: outcome?.finishReason || (outcome?.status === 'ok' ? 'stop' : 'error')
  });
  if (outcome?.error?.code === DELEGATION_CODES.DEPTH_EXCEEDED) {
    return refusal(
      DELEGATION_CODES.DEPTH_EXCEEDED,
      'You are a sub-agent and cannot start a sub-agent of your own. Do the task yourself.',
      'depth'
    );
  }
  // The server shuts down: the sub-agent ends with what it has, and says why.
  const atShutdown = Boolean(background) && outcome?.stopCode === BACKGROUND_STOP_CODES.SHUTDOWN;
  const { state, text } = buildReport({
    task,
    outcome,
    language: params.language,
    restart: atShutdown
  });
  const reason = endReasonOf(
    outcome,
    BACKGROUND_STOP_CODES.CANCELLED,
    BACKGROUND_STOP_CODES.ADMIN,
    BACKGROUND_STOP_CODES.SHUTDOWN
  );
  if (background && outcome?.stopCode === BACKGROUND_STOP_CODES.CHAT_DELETED) {
    // The parent chat is gone, and its sub-agent chats go with it: a report
    // stored now would outlive the chat that was deleted.
    recordOutcome(childRunId, { state, ...(reason ? { reason } : {}), openQuestions: 0 });
    onRecordedEnd();
    recordSubAgentEnded(state, 'background', (Date.now() - startedAt) / 1000);
    logger.info('Sub-agent ended with its chat', {
      component: COMPONENT,
      runId: childRunId,
      parentRunId: run.runId,
      state,
      durationMs: Date.now() - startedAt
    });
    return null;
  }
  const artifact = await storeReport({
    parentChatId: params.chatId,
    childRunId,
    title,
    report: text
  });
  await recordInHiddenChat(hidden, { childRunId, task, report: text });
  const openQuestions = openQuestionsOf(text);
  const report = artifact?.id
    ? { id: artifact.id, name: artifact.name || title, mimeType: 'text/markdown' }
    : null;
  recordOutcome(childRunId, {
    state,
    ...(reason ? { reason } : {}),
    ...(report ? { report } : {}),
    openQuestions,
    ...(surface?.unanswered > 0 ? { unanswered: surface.unanswered } : {}),
    ...(outcome?.tokens ? { tokens: outcome.tokens } : {}),
    // Only a sub-agent that reported informs the answer.
    ...(outcome?.status === 'ok' ? { basis: reportedBasis(outcome.basis) } : {})
  });
  const recorded = await recordInParentList(hidden, {
    runId: childRunId,
    parentRunId: run.runId,
    state,
    ...(reason ? { reason } : {}),
    startedAt: new Date(startedAt).toISOString(),
    endedAt: new Date().toISOString(),
    ...(report ? { reportId: report.id, reportName: report.name } : {}),
    openQuestions,
    ...(background ? { background: true } : {})
  });
  if (recorded) onRecordedEnd();
  recordSubAgentEnded(state, background ? 'background' : 'wait', (Date.now() - startedAt) / 1000);
  if (reason === 'stopped_by_user') {
    auditSubAgent({
      principal: run.principal,
      childRunId,
      action: 'update',
      summary: 'A background sub-agent was stopped',
      details: { parentRunId: run.runId, appId: app.id }
    });
  }
  logger.info('Sub-agent ended', {
    component: COMPONENT,
    runId: childRunId,
    parentRunId: run.runId,
    state,
    durationMs: Date.now() - startedAt
  });
  if (background) {
    // A stopped child brings nothing back: whoever stopped it knows. Nobody
    // stopped one that the shutdown ended, so that one reports.
    if (!outcome?.aborted || atShutdown) {
      await postReport({
        run,
        params,
        app,
        childRunId,
        title,
        state,
        report: text,
        limits,
        artifact,
        background
      });
    }
    return null;
  }
  return reportResult({
    run,
    chatId: params.chatId,
    childRunId,
    state,
    report: text,
    maxChars: limits.maxOutputChars,
    artifact
  });
}

export default delegate;
