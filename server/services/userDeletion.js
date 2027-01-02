// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * What deleting a user takes with it.
 *
 * Removing the users.json record is what ends the user's access: every place that
 * accepts a session token asks the record (utils/tokenUser.js), and a personal API
 * key asks for its owner. That is not all there is to the user. Their OAuth
 * connections, API keys, the credentials they stored for other systems, their
 * scheduled tasks and the content they created are all filed under their id, and
 * nothing else would ever remove them. Left behind they are personal data with
 * nobody to answer for it, and for a user who signs in through an identity
 * provider the next sign-in creates a *new* account, so the old data is never
 * reached again.
 *
 * Everything the user owned goes. What stays is the record of what happened:
 * the audit log and the usage analytics, which are not the user's to take with
 * them and carry no content.
 *
 * The steps come in two kinds. `access` is what lets something act as the user or
 * on their behalf (API keys, connections, stored credentials, scheduled tasks):
 * it always goes. `content` is what the user made (chats, prompts, skills, short
 * links): it goes too for now, and is the part an admin should be able to keep
 * and hand to another user instead. That choice is not built yet; the kind is
 * what it will select on.
 *
 * The cleanup is not part of the delete request. The record is already gone when
 * it starts, which is what ended the access, so nothing here is time-critical
 * and a user with a lot of chats should not make the admin wait for them. Each
 * step is one store and is independent of the others: one failing is recorded
 * and the rest still run. Steps are idempotent.
 *
 * What is outstanding is stored before the first step runs (`user-cleanups`,
 * one document per user): every step at first, the steps that failed after
 * the run, nothing once all of them ran. The next start runs what a document
 * still names ({@link retryUserCleanups}), so a step that failed, or a cleanup
 * the process did not live to finish, is not forgotten.
 *
 * Which store is removed by which step is a reviewed table
 * (`server/tests/namespaceErasure.table.js`): every runtime namespace names its
 * step, or the reason it holds nothing of a user, and a test fails for a
 * namespace that does neither.
 *
 * @module services/userDeletion
 */
import { revokeConnectionsForUser } from './oauth/ConnectionService.js';
import { deletePersonalClientsByOwner } from '../utils/oauthClientManager.js';
import { tokenStorageIdFor } from './integrations/auth/tokenSecrets.js';
import tokenStorageService from './TokenStorageService.js';
import { oauthClientsFile, localUsersFile } from '../utils/contentsPath.js';
import { getStorage } from '../storage/bootstrap.js';
import { RUNTIME_NAMESPACES } from '../storage/namespaces.js';
import { walkDocuments } from '../storage/walk.js';
import { isValidId } from '../utils/pathSecurity.js';
import logger from '../utils/logger.js';
import { recordUserCleanup } from '../telemetry/metrics.js';

const COMPONENT = 'UserDeletion';

/**
 * Every id a user's runs, chats and tasks can be filed under. The ledger resolves
 * a principal in the installation's identity mode, and the mode can change, so a
 * user can own things under their id and under its pseudonym.
 *
 * @param {string} userId - The user's id
 * @returns {Promise<string[]>}
 */
async function ownerIdsOf(userId) {
  const { resolvePrincipal } = await import('./loop/runIdentity.js');
  const pseudonym = (await resolvePrincipal({ id: userId }, { mode: 'pseudonymized' })).id;
  return [...new Set([userId, pseudonym])];
}

/**
 * The keys of every document filed under one of `ownerIds` in a namespace.
 * Collected before anything is deleted, so the deletes do not disturb the walk.
 *
 * @param {string} ns - Runtime namespace
 * @param {string[]} ownerIds - Owner ids
 * @param {Object} [options]
 * @param {(doc: Object) => boolean} [options.where] - Keep only matching documents
 *   (the walk then reads the bodies)
 * @returns {Promise<string[]>}
 */
async function keysFiledUnder(ns, ownerIds, { where = null } = {}) {
  const documents = getStorage()?.documents;
  if (!documents) return [];
  const keys = new Set();
  for (const ownerId of ownerIds) {
    for await (const doc of walkDocuments(documents, ns, {
      ownerId,
      includeData: Boolean(where)
    })) {
      if (!where || where(doc)) keys.add(doc.key);
    }
  }
  return [...keys];
}

/**
 * Run `fn` for every item, all of them even when some fail, and throw what
 * failed at the end: a step reports the leftovers as a failure (and is run
 * again at the next start) instead of stopping at the first one.
 *
 * @template T
 * @param {T[]} items
 * @param {(item: T) => Promise<unknown>} fn
 * @param {string} what - What the items are, for the error message
 * @returns {Promise<number>} How many succeeded
 */
async function forEachSettled(items, fn, what) {
  const failures = [];
  let done = 0;
  for (const item of items) {
    try {
      await fn(item);
      done += 1;
    } catch (error) {
      failures.push(error);
    }
  }
  if (failures.length > 0) {
    throw new AggregateError(
      failures,
      `${failures.length} of ${items.length} ${what} failed; the first: ${failures[0]?.message}`
    );
  }
  return done;
}

/** Why a workflow of a deleted user is cancelled. */
const USER_DELETED_REASON = 'user_deleted';

/**
 * How long the cleanup waits for a workflow execution on another worker to
 * stop after its cancellation was relayed there.
 */
const RELAYED_CANCEL_WAIT_MS = 30_000;

/**
 * Split execution (or run) ids into those that can be removed now and those
 * another worker still runs: that worker would write their state back after
 * the delete.
 *
 * @param {string[]} ids
 * @returns {Promise<{due: string[], deferred: string[]}>}
 */
async function splitRunningElsewhere(ids) {
  if (ids.length === 0) return { due: [], deferred: [] };
  // An execution is a job: another process may hold it.
  const engine = await workflowEngine();
  const deferred = [];
  for (const id of ids) {
    if (await engine.runningElsewhere(id)) deferred.push(id);
  }
  return { due: ids.filter(id => !deferred.includes(id)), deferred };
}

/** The workflow engine, loaded when a cleanup needs it. */
async function workflowEngine() {
  const { getWorkflowEngineV2 } = await import('./workflow/v2/engine.js');
  return getWorkflowEngineV2();
}

/**
 * Fail a step that left records for later because another worker still runs
 * them: the step is then stored as failed and runs again at the next start.
 *
 * @param {string[]} deferred
 * @param {string} what
 */
function throwIfDeferred(deferred, what) {
  if (deferred.length > 0) {
    throw new Error(`${deferred.length} ${what} left: still running on another worker`);
  }
}

/** Delete one user-owned entity of a repository's `listOwned`/`delete` pair. */
async function deleteOwned(repository, userId) {
  let removed = 0;
  for (const entity of await repository.listOwned(userId)) {
    if (await repository.delete(entity.id)) removed += 1;
  }
  return removed;
}

/**
 * The steps, in the order they run. A step gets the user id and the platform
 * configuration and answers with what it removed.
 *
 * @type {Array<{name: string, kind: 'access'|'content', run: (userId: string, platform: Object) => Promise<Object>}>}
 */
export const USER_CLEANUP_STEPS = [
  {
    // A personal key is its client record, so the key dies with the record.
    name: 'personalApiKeys',
    kind: 'access',
    run: async (userId, platform) => {
      const removed = await deletePersonalClientsByOwner(
        oauthClientsFile(platform?.oauth),
        userId,
        'user-deletion'
      );
      return { removed: removed.length };
    }
  },
  {
    name: 'oauthConnections',
    kind: 'access',
    run: userId => revokeConnectionsForUser(userId)
  },
  {
    name: 'integrationTokens',
    kind: 'access',
    run: async userId => ({
      removed: await tokenStorageService.deleteAllTokensForStorageIds([
        userId,
        tokenStorageIdFor(userId)
      ])
    })
  },
  {
    // The connection index records who connected what; the tokens went above.
    name: 'integrationConnections',
    kind: 'access',
    run: async userId => {
      const { getIntegrationConnectionService } =
        await import('./integrations/auth/IntegrationConnectionService.js');
      return { removed: await getIntegrationConnectionService().forgetUser(userId) };
    }
  },
  {
    // The pool holds the user's tokens in memory; only this worker's is reached.
    name: 'mcpConnections',
    kind: 'access',
    run: async userId => {
      const { default: mcpClientManager } = await import('./mcp/McpClientManager.js');
      return { closed: await mcpClientManager.evictAllUserConnections(userId) };
    }
  },
  {
    // A sign-in to an integration the user started and has not finished: its
    // callback would otherwise still store a token for them.
    name: 'integrationSignIns',
    kind: 'access',
    run: async userId => {
      const { getOAuthFlowStore } = await import('./integrations/auth/oauthFlowStore.js');
      return { removed: await getOAuthFlowStore().forgetUser(userId) };
    }
  },
  {
    // Tasks of the A2A endpoint and of the MCP gateway run as their caller:
    // cancelled wherever they run, then removed with the A2A conversations.
    name: 'protocolTasks',
    kind: 'access',
    run: async userId => {
      const [{ getA2aTaskStore }, { getMcpTaskStore }] = await Promise.all([
        import('./mcp/a2aTaskStore.js'),
        import('./mcp/mcpTaskStore.js')
      ]);
      const result = { cancelled: 0, a2aTasks: 0, a2aContexts: 0, mcpTasks: 0 };
      for (const ownerId of await ownerIdsOf(userId)) {
        const a2a = await getA2aTaskStore().forgetOwner(ownerId);
        const mcp = await getMcpTaskStore().forgetOwner(ownerId);
        result.cancelled += a2a.cancelled + mcp.cancelled;
        result.a2aTasks += a2a.tasks;
        result.a2aContexts += a2a.contexts;
        result.mcpTasks += mcp.removed;
      }
      return result;
    }
  },
  {
    // A pending approval or question can be answered by someone else (an
    // approver group) and would then continue a run as the deleted user. It is
    // cancelled, which ends a run waiting on it, and removed with every
    // settled one: from a parked write on, an approval holds its content.
    name: 'interactions',
    kind: 'access',
    run: async userId => {
      const { default: interactionService } = await import('./loop/InteractionService.js');
      return interactionService.forgetPrincipals(await ownerIdsOf(userId));
    }
  },
  {
    // A workflow the user started that is still running or paused for a
    // person: cancelled wherever it runs (with the questions it waits on), so
    // it does not go on acting for them. Its state goes with the content below.
    name: 'workflowExecutions',
    kind: 'access',
    run: async userId => {
      const [{ WORKFLOW_STATE_NAMESPACE, isActiveStatus }, engine] = await Promise.all([
        import('./workflow/WorkflowStateRepository.js'),
        workflowEngine()
      ]);
      const unfinished = await keysFiledUnder(WORKFLOW_STATE_NAMESPACE, await ownerIdsOf(userId), {
        where: doc => isActiveStatus(doc.data?.status)
      });
      // Executions another process holds: that process stops at the requested
      // stop, after the writes its loop started.
      const heldElsewhere = [];
      const cancelled = await forEachSettled(
        unfinished,
        async executionId => {
          try {
            await engine.cancelAnywhere(executionId, USER_DELETED_REASON);
            if (await engine.runningElsewhere(executionId)) heldElsewhere.push(executionId);
          } catch (error) {
            if (error?.code !== 'EXECUTION_NOT_FOUND') throw error;
          }
        },
        'workflow cancellations'
      );
      // Their state and run summary are removed below only once they stopped,
      // or that process would write them back afterwards.
      const stopped = await Promise.all(
        heldElsewhere.map(executionId =>
          engine.waitUntilStoppedElsewhere(executionId, { timeoutMs: RELAYED_CANCEL_WAIT_MS })
        )
      );
      const stillRunning = stopped.filter(done => !done).length;
      if (stillRunning > 0) {
        throw new Error(`${stillRunning} workflow executions still run on another worker`);
      }
      return { cancelled, relayed: heldElsewhere.length };
    }
  },
  {
    // A run that waits to start or to continue (a job) acts as the user when
    // it is claimed. The deletion time is recorded first, so a claim anywhere
    // from now on refuses a job created before it; then every job is
    // cancelled (a running one is asked to stop) and goes, its head first
    // (nothing claims a job without one, and its holder stops and writes
    // nothing more) and then its claims, and the user's run quota record
    // with them.
    name: 'runJobs',
    kind: 'access',
    run: async userId => {
      const [
        { getJobStore, workerIdOf, RUN_JOBS_NAMESPACE, RUN_CLAIMS_NAMESPACE },
        { recordDeletedPrincipal }
      ] = await Promise.all([
        import('./run/jobs/JobStore.js'),
        import('./run/jobs/deletedPrincipals.js')
      ]);
      const documents = getStorage()?.documents;
      if (!documents) return { removed: 0 };
      const ownerIds = await ownerIdsOf(userId);
      const deletedAt = new Date().toISOString();
      for (const ownerId of ownerIds) await recordDeletedPrincipal(ownerId, { deletedAt });
      const store = getJobStore();
      const workerId = workerIdOf();
      const removed = await forEachSettled(
        await keysFiledUnder(RUN_JOBS_NAMESPACE, ownerIds),
        runId => store.cancelAndDelete(runId, { workerId, code: 'PRINCIPAL_DELETED' }),
        'job deletions'
      );
      // Claims left without their head (a delete that stopped half way).
      const claimsRemoved = await forEachSettled(
        await keysFiledUnder(RUN_CLAIMS_NAMESPACE, ownerIds),
        key => documents.delete(RUN_CLAIMS_NAMESPACE, key),
        'job claim deletions'
      );
      const admissionRemoved = await forEachSettled(
        await keysFiledUnder(RUNTIME_NAMESPACES.runAdmission, ownerIds),
        key => documents.delete(RUNTIME_NAMESPACES.runAdmission, key),
        'run quota record deletions'
      );
      return { removed, claimsRemoved, admissionRemoved };
    }
  },
  {
    // A task is a standing instruction to act as its owner: it goes before the
    // chats, so a run cannot start a chat after they were deleted.
    name: 'scheduledTasks',
    kind: 'access',
    run: async userId => {
      const { deleteTasksOfOwner } = await import('./scheduler/tasks/taskService.js');
      return deleteTasksOfOwner(await ownerIdsOf(userId));
    }
  },
  {
    // An event that waits for a chat (a message sent into an answer, later a
    // follow-up) is a standing instruction to act in the user's chat: each one
    // still pending is cancelled before the chats go, so none is applied or
    // fired while they are deleted.
    name: 'pendingEvents',
    kind: 'access',
    run: async userId => {
      const { getEventQueue, CHAT_EVENTS_NAMESPACE } = await import('./run/events/EventQueue.js');
      const queue = getEventQueue();
      if (!queue.available) return { cancelled: 0 };
      const chatIds = new Set();
      for (const key of await keysFiledUnder(CHAT_EVENTS_NAMESPACE, await ownerIdsOf(userId))) {
        const separator = key.indexOf('__');
        if (separator > 0) chatIds.add(key.slice(0, separator));
      }
      let cancelled = 0;
      await forEachSettled(
        [...chatIds],
        async chatId => {
          cancelled += await queue.cancelPending(chatId, { by: 'user-deletion' });
        },
        'chat event cancellations'
      );
      return { cancelled };
    }
  },
  {
    // The user's notifications, the markers that kept them to one per event,
    // and what they read, removed or muted.
    name: 'notifications',
    kind: 'content',
    run: async userId => {
      const { getNotificationStore } = await import('./notifications/NotificationStore.js');
      const store = getNotificationStore();
      if (!store.isAvailable()) return { removed: 0 };
      return store.forgetOwner(userId);
    }
  },
  {
    name: 'chats',
    kind: 'content',
    run: async userId => {
      const [{ getChatRepository }, { deleteChatsOfOwner }, { default: runLog }] =
        await Promise.all([
          import('./chat/ChatRepository.js'),
          import('./chat/chatDeletion.js'),
          import('./loop/RunLog.js')
        ]);
      const { getWorkflowStateRepository } = await import('./workflow/WorkflowStateRepository.js');
      const { abortChatRequest } = await import('../sse.js');
      const { abortCause } = await import('./chat/abortCause.js');
      const { cancelChatWorkflow } = await import('../tools/workflowRunner.js');

      const repository = getChatRepository();
      let removed = 0;
      for (const ownerId of await ownerIdsOf(userId)) {
        removed += await deleteChatsOfOwner(repository, ownerId, {
          deleteRun: runId => runLog.deleteRun(runId),
          removeWorkflowState: runId => getWorkflowStateRepository().remove(runId),
          stopChat: async chat => {
            abortChatRequest(
              chat.id,
              abortCause('user_deleted', {
                via: 'user deletion',
                actor: { type: 'admin' },
                related: chat.activeRunId ? { runId: chat.activeRunId } : undefined
              })
            );
            await cancelChatWorkflow(chat.id);
          },
          component: COMPONENT
        });
      }
      // The run claims of the user's chats went with each chat; a claim whose
      // chat was never stored (a post that stopped before its question) goes here.
      const { CHAT_RUN_CLAIMS_NAMESPACE } = await import('./chat/chatRunClaim.js');
      const documents = getStorage()?.documents;
      const claimsRemoved = documents
        ? await forEachSettled(
            await keysFiledUnder(CHAT_RUN_CLAIMS_NAMESPACE, await ownerIdsOf(userId)),
            key => documents.delete(CHAT_RUN_CLAIMS_NAMESPACE, key),
            'chat run claim deletions'
          )
        : 0;
      // The events of the user's chats went with each chat; one whose chat is
      // gone goes here, each event before its claim.
      const { CHAT_EVENTS_NAMESPACE, CHAT_EVENT_CLAIMS_NAMESPACE } =
        await import('./run/events/EventQueue.js');
      let eventsRemoved = 0;
      if (documents) {
        for (const ns of [CHAT_EVENTS_NAMESPACE, CHAT_EVENT_CLAIMS_NAMESPACE]) {
          eventsRemoved += await forEachSettled(
            await keysFiledUnder(ns, await ownerIdsOf(userId)),
            key => documents.delete(ns, key),
            'chat event deletions'
          );
        }
      }
      return { removed, claimsRemoved, eventsRemoved };
    }
  },
  {
    // Chats other people shared with the user: the share stays with its chat
    // and its owner, but no longer names the user (recipient, name and email,
    // views), and the marker that listed it for them goes.
    name: 'chatsSharedWithUser',
    kind: 'content',
    run: async userId => {
      const { getChatShareRepository } = await import('./chat/ChatShareRepository.js');
      return getChatShareRepository().forgetRecipient(userId, {
        viewerIds: await ownerIdsOf(userId)
      });
    }
  },
  {
    // Every run filed under the user that no chat took along: workflow, task,
    // API and agent runs, and what a failed chat delete left. The ledger
    // delete removes the journal, the spilled payloads, the summary and the
    // run's interactions; the summary is removed here as well when the ledger
    // is switched off and did not.
    name: 'runs',
    kind: 'content',
    run: async userId => {
      const [{ default: runLog }, { getRunSummaryRepository, RUNS_NAMESPACE }] = await Promise.all([
        import('./loop/RunLog.js'),
        import('./runtime/RunSummaryRepository.js')
      ]);
      const runIds = await keysFiledUnder(RUNS_NAMESPACE, await ownerIdsOf(userId));
      const summaries = getRunSummaryRepository();
      // A workflow run is its execution (runId === executionId): one another
      // worker still runs would write its summary back, so it waits for the
      // next run of this step.
      const { due, deferred } = await splitRunningElsewhere(runIds);
      // One cascade for all of them: the interactions cascade pages its whole
      // namespace, once per call.
      const { failed } = await runLog.deleteRuns(due);
      const failures = new Map(failed.map(({ runId, error }) => [runId, error]));
      const removed = await forEachSettled(
        due,
        async runId => {
          if (failures.has(runId)) throw failures.get(runId);
          await summaries.remove(runId);
        },
        'run deletions'
      );
      throwIfDeferred(deferred, 'runs');
      return { removed };
    }
  },
  {
    // The state of every workflow execution the user started (cancelled
    // above), with its entry in the index of unfinished executions and, for
    // the new engine, the definition it ran on, the revisions of its plan and
    // the state of its steps.
    name: 'workflowState',
    kind: 'content',
    run: async userId => {
      const [
        { getWorkflowStateRepository, WORKFLOW_STATE_NAMESPACE },
        {
          getDefinitionStore,
          WORKFLOW_DEFINITIONS_NAMESPACE,
          WORKFLOW_DEFINITION_REVISIONS_NAMESPACE,
          executionIdOfRevisionKey
        },
        { WORKFLOW_STEP_STATES_NAMESPACE, executionIdOfKey }
      ] = await Promise.all([
        import('./workflow/WorkflowStateRepository.js'),
        import('./workflow/v2/DefinitionStore.js'),
        import('./workflow/v2/stepState.js')
      ]);
      const owners = await ownerIdsOf(userId);
      const executionIds = await keysFiledUnder(WORKFLOW_STATE_NAMESPACE, owners);
      const repository = getWorkflowStateRepository();
      const { due, deferred } = await splitRunningElsewhere(executionIds);
      const removed = await forEachSettled(
        due,
        async executionId => repository.remove(executionId),
        'workflow state deletions'
      );
      // The definitions new-engine executions ran on, filed under the same owner.
      const definitionIds = await keysFiledUnder(WORKFLOW_DEFINITIONS_NAMESPACE, owners);
      const definitions = getDefinitionStore();
      await forEachSettled(
        definitionIds.filter(id => !deferred.includes(id)),
        async executionId => definitions.remove(executionId),
        'workflow definition deletions'
      );
      // The state of their steps, one document per holder of the execution.
      const stepStateKeys = await keysFiledUnder(WORKFLOW_STEP_STATES_NAMESPACE, owners);
      // The revisions of plans a run wrote itself; the definition took most of
      // them along, this finds any whose definition was gone already.
      const revisionKeys = await keysFiledUnder(WORKFLOW_DEFINITION_REVISIONS_NAMESPACE, owners);
      const documents = getStorage()?.documents;
      if (documents) {
        await forEachSettled(
          revisionKeys.filter(key => !deferred.includes(executionIdOfRevisionKey(key))),
          async key => documents.delete(WORKFLOW_DEFINITION_REVISIONS_NAMESPACE, key),
          'workflow plan revision deletions'
        );
        await forEachSettled(
          stepStateKeys.filter(key => !deferred.includes(executionIdOfKey(key))),
          async key => documents.delete(WORKFLOW_STEP_STATES_NAMESPACE, key),
          'workflow step state deletions'
        );
      }
      throwIfDeferred(deferred, 'workflow states');
      return { removed };
    }
  },
  {
    // Where a conversation with another system stands: the iFinder thread of a
    // chat and the context of a remote A2A agent, both filed under the user.
    name: 'conversationState',
    kind: 'content',
    run: async userId => {
      const [
        { default: conversations, INTEGRATION_CONVERSATIONS_NAMESPACE },
        { A2A_CLIENT_CONTEXTS_NAMESPACE }
      ] = await Promise.all([
        import('./integrations/ConversationStateManager.js'),
        import('./a2a/a2aClientContextStore.js')
      ]);
      const documents = getStorage()?.documents;
      if (!documents) return { removed: 0 };
      const ownerIds = await ownerIdsOf(userId);
      let removed = 0;
      for (const chatId of await keysFiledUnder(INTEGRATION_CONVERSATIONS_NAMESPACE, ownerIds)) {
        // The cached copy too, or the next coalesced write would put it back.
        conversations.deleteState(chatId);
        if (await documents.delete(INTEGRATION_CONVERSATIONS_NAMESPACE, chatId)) removed += 1;
      }
      for (const key of await keysFiledUnder(A2A_CLIENT_CONTEXTS_NAMESPACE, ownerIds)) {
        if (await documents.delete(A2A_CLIENT_CONTEXTS_NAMESPACE, key)) removed += 1;
      }
      return { removed };
    }
  },
  {
    // The user's translated files with all their texts.
    name: 'translations',
    kind: 'content',
    run: async userId => {
      const [{ getTranslationRepository }, { RUNTIME_NAMESPACES }] = await Promise.all([
        import('./translation/TranslationRepository.js'),
        import('../storage/namespaces.js')
      ]);
      const translations = getTranslationRepository();
      if (!translations.isAvailable()) return { removed: 0 };
      const removed = await forEachSettled(
        await keysFiledUnder(RUNTIME_NAMESPACES.translations, [userId]),
        id => translations.remove(id),
        'translation deletions'
      );
      return { removed };
    }
  },
  {
    // The PDFs the user had repaired, with their originals and all their texts.
    name: 'accessibilityRepairs',
    kind: 'content',
    run: async userId => {
      const { getAccessibilityRepairRepository } =
        await import('./documents/accessibility/service/AccessibilityRepairRepository.js');
      const repairs = getAccessibilityRepairRepository();
      if (!repairs.isAvailable()) return { removed: 0 };
      // Also the files of an upload that never became a repair.
      const ids = new Set([
        ...(await keysFiledUnder(RUNTIME_NAMESPACES.accessibilityRepairs, [userId])),
        ...(await keysFiledUnder(RUNTIME_NAMESPACES.accessibilityRepairFiles, [userId])).map(
          key => key.split('__')[0]
        )
      ]);
      const removed = await forEachSettled(
        [...ids],
        id => repairs.remove(id),
        'PDF repair deletions'
      );
      return { removed };
    }
  },
  {
    // The exports of chats the user started, as a member of Governance.
    name: 'chatExports',
    kind: 'content',
    run: async userId => {
      const { getChatExportRepository } = await import('./chatExport/ChatExportRepository.js');
      const exports = getChatExportRepository();
      if (!exports.isAvailable()) return { removed: 0 };
      const removed = await forEachSettled(
        await keysFiledUnder(RUNTIME_NAMESPACES.chatExports, [userId]),
        id => exports.remove(id),
        'export deletions'
      );
      return { removed };
    }
  },
  {
    // The accesses of Governance the user opened, and those others opened to the user's chats.
    name: 'governanceAccesses',
    kind: 'content',
    run: async userId => {
      const { governanceAccesses } = await import('./governance/governanceAccess.js');
      if (!governanceAccesses.isAvailable()) return { removed: 0 };
      const removed = await forEachSettled(
        (await governanceAccesses.list()).filter(
          access => access.memberId === userId || access.userId === userId
        ),
        ({ id }) => governanceAccesses.remove(id),
        'access deletions'
      );
      return { removed };
    }
  },
  {
    // The user's Website Corpus crawls with their pages, and their requests
    // for websites. An admin's approval of a host stays (see DomainStore).
    name: 'websiteCorpus',
    kind: 'content',
    run: async userId => {
      const [{ getCorpusStore, CORPUS_NAMESPACE }, { getDomainStore }] = await Promise.all([
        import('./websiteCorpus/CorpusStore.js'),
        import('./websiteCorpus/DomainStore.js')
      ]);
      const corpora = getCorpusStore();
      let removed = 0;
      if (corpora.isAvailable()) {
        removed = await forEachSettled(
          await keysFiledUnder(CORPUS_NAMESPACE, [userId]),
          id => corpora.remove(id),
          'corpus deletions'
        );
      }
      const domains = await getDomainStore().forgetUser(userId);
      return { removed, requestsRemoved: domains.removed, requestsUpdated: domains.updated };
    }
  },
  {
    // Provenance records name who produced an output when
    // `provenance.recordUser` says so (the id, its hash or its keyed hash):
    // the user is taken off every record that names them. The record itself
    // names nobody then and stays until its retention ends.
    name: 'provenanceRecords',
    kind: 'content',
    run: async userId => {
      const [{ getProvenanceStore }, { usersNamedFor }] = await Promise.all([
        import('./provenance/ProvenanceStore.js'),
        import('./provenance/provenanceUser.js')
      ]);
      const store = getProvenanceStore();
      if (!store.isAvailable()) return { recordsUpdated: 0 };
      const { recordsUpdated } = await store.forgetUser(await usersNamedFor(userId));
      return { recordsUpdated };
    }
  },
  {
    // Evidence records of runs without a chat (`/v1` completions, #3687), and
    // what is left of chat evidence; a chat's evidence goes with the chat above.
    name: 'runEvidence',
    kind: 'content',
    run: async userId => {
      const { getChatEvidenceRepository } = await import('./chat/ChatEvidenceRepository.js');
      const repository = getChatEvidenceRepository();
      const { getChatCheckpointStore } = await import('./chat/ChatCheckpointStore.js');
      let removed = 0;
      for (const ownerId of await ownerIdsOf(userId)) {
        removed += await repository.deleteRunsOfOwner(ownerId);
        // And chat evidence a failed chat delete left behind.
        removed += await repository.deleteChatEvidenceOfOwner(ownerId);
        // And compaction checkpoints a failed chat delete left behind.
        removed += await getChatCheckpointStore().deleteOfOwner(ownerId);
      }
      return { removed };
    }
  },
  {
    name: 'userPrompts',
    kind: 'content',
    run: async userId => {
      const { getUserPromptRepository } = await import('./prompts/UserPromptRepository.js');
      const repository = getUserPromptRepository();
      const removed = await deleteOwned(repository, userId);
      await repository.deletePreferences(userId);
      // Prompts other people shared with the user lose that share.
      const sharesDropped = await repository.dropShareTarget(`user:${userId}`);
      return { removed, sharesDropped };
    }
  },
  {
    // The user's AI-use acknowledgements (the audit log keeps the record of them).
    name: 'aiAcknowledgements',
    kind: 'content',
    run: async userId => {
      const { getAiAcknowledgementRepository } =
        await import('./aiAcknowledgement/AiAcknowledgementRepository.js');
      return { removed: (await getAiAcknowledgementRepository().delete(userId)) ? 1 : 0 };
    }
  },
  {
    // The last day the user was active.
    name: 'userActivity',
    kind: 'content',
    run: async userId => {
      const { forgetUserActivity } = await import('./userActivity.js');
      return { removed: (await forgetUserActivity(userId)) ? 1 : 0 };
    }
  },
  {
    // The record of what agents changed stays; it no longer names the user.
    name: 'agentChanges',
    kind: 'content',
    run: async userId => {
      const { forgetPersonInAgentChanges } = await import('./agents/agentChanges.js');
      return { removed: await forgetPersonInAgentChanges(await ownerIdsOf(userId)) };
    }
  },
  {
    // What the user's new chats start with, per app (#2923).
    name: 'integrationPreferences',
    kind: 'content',
    run: async userId => {
      const { getIntegrationPreferencesRepository } =
        await import('./integrations/IntegrationPreferencesRepository.js');
      return { removed: await getIntegrationPreferencesRepository().deleteAllOfUser(userId) };
    }
  },
  {
    // Owned projects go with the user (their uploaded knowledge is theirs);
    // a membership in someone else's project is simply dropped.
    name: 'userProjects',
    kind: 'content',
    run: async userId => {
      const [{ cleanUpProjectsOfUser }, { PROJECT_CHATS_NAMESPACE }] = await Promise.all([
        import('./projects/projectUserCleanup.js'),
        import('./projects/ProjectRepository.js')
      ]);
      const outcome = await cleanUpProjectsOfUser(userId);
      // The markers that listed the user's chats (gone with the chats step)
      // in other people's projects: filed under the project, they name the
      // chat's owner, and a listing of the project would prune them only later.
      const documents = getStorage()?.documents;
      if (!documents) return outcome;
      const ownerIds = new Set(await ownerIdsOf(userId));
      const markers = [];
      for await (const doc of walkDocuments(documents, PROJECT_CHATS_NAMESPACE, {
        includeData: true
      })) {
        if (ownerIds.has(doc.data?.ownerId)) markers.push(doc.key);
      }
      const chatMarkersRemoved = await forEachSettled(
        markers,
        key => documents.delete(PROJECT_CHATS_NAMESPACE, key),
        'project chat marker deletions'
      );
      return { ...outcome, chatMarkersRemoved };
    }
  },
  {
    // Owned personal apps go with the user, with their stored content states;
    // memberships in the apps of others and offers to the user are dropped.
    name: 'userApps',
    kind: 'content',
    run: async userId => {
      const { cleanUpUserAppsOfUser } = await import('./userApps/userAppUserCleanup.js');
      return cleanUpUserAppsOfUser(userId);
    }
  },
  {
    name: 'userSkills',
    kind: 'content',
    run: async userId => {
      const { getUserSkillRepository } = await import('./skills/UserSkillRepository.js');
      const repository = getUserSkillRepository();
      const removed = await deleteOwned(repository, userId);
      // Skills other people shared with the user lose that share.
      const sharesDropped = await repository.dropShareTarget(`user:${userId}`);
      return { removed, sharesDropped };
    }
  },
  {
    // Owned personal workflows go with the user, with their saved versions. One
    // that is shared with others stays for them for a time, without the user
    // (`userWorkflows/userWorkflowOwnership.js`). Workflows other people shared
    // with the user lose that share.
    name: 'userWorkflows',
    kind: 'content',
    run: async userId => {
      const { getUserWorkflowRepository } =
        await import('./userWorkflows/UserWorkflowRepository.js');
      const { leaveUserWorkflows } = await import('./userWorkflows/userWorkflowOwnership.js');
      const repository = getUserWorkflowRepository();
      const { removed, leftWithoutOwner } = await leaveUserWorkflows(userId, { repository });
      const sharesDropped = await repository.dropShareTarget(`user:${userId}`);
      // The triggers they owned: of their personal workflows, and of admin
      // workflows they set. Those keep no snapshot of the user and start
      // nothing more until an admin saves them.
      const [{ getWorkflowTriggerStore }, { forgetAdminTriggerOwner }, { default: configCache }] =
        await Promise.all([
          import('./workflow/triggers/triggerStore.js'),
          import('./workflow/triggers/adminTriggers.js'),
          import('../configCache.js')
        ]);
      const adminTriggersForgotten = await forgetAdminTriggerOwner(String(userId));
      if (adminTriggersForgotten > 0) configCache.refreshWorkflowsCache?.();
      const triggersRemoved = await getWorkflowTriggerStore().forgetOwner(String(userId));
      return {
        removed,
        leftWithoutOwner,
        sharesDropped,
        triggersRemoved,
        adminTriggersForgotten
      };
    }
  },
  {
    // The user's agents go with the user, with every version of them, the
    // index of their chats and their memory. One that is shared with others
    // stays for them, paused and without anything personal of the user, until
    // it gets a new owner (`agents/agentOwnership.js`). The chats are the
    // user's and go with the user's other chats. Shares to the user and the
    // memory they kept with other people's agents go too, and what they set
    // on provided agents. Provided agents are the installation's and stay.
    name: 'agents',
    kind: 'content',
    run: async userId => {
      const { getAgentRepository } = await import('./agents/AgentRepository.js');
      const { deleteAgentWithData, removePersonFromAgent } =
        await import('./agents/agentDeletion.js');
      const { leaveWithoutOwner } = await import('./agents/agentOwnership.js');
      const repository = getAgentRepository();
      const userOwnerIds = await ownerIdsOf(userId);
      let removed = 0;
      let leftWithoutOwner = 0;
      for (const agent of await repository.listOwned(userId)) {
        if (agent.shares?.length > 0) {
          if (await leaveWithoutOwner(agent, { ownerIds: userOwnerIds, repository })) {
            leftWithoutOwner += 1;
          }
        } else if ((await deleteAgentWithData(agent, { repository })).deleted) removed += 1;
      }
      // Agents other people shared with the user lose the share, and the
      // memory the user kept with them goes.
      const { getAgentMemoryStore } = await import('./agents/agentMemory.js');
      // The entries of the user's chats on other people's agents: the chats
      // themselves go in the chats step.
      let entriesRemoved = 0;
      // The marker keeps the id of the last identity mode; the user's chats can
      // be filed under their id in every mode.
      const participations = await repository.listParticipations(userId, { complete: true });
      for (const { agentId, chatOwnerId } of participations) {
        const ownerIds = [...new Set([...userOwnerIds, chatOwnerId].filter(Boolean))];
        entriesRemoved += await removePersonFromAgent(agentId, ownerIds);
      }
      const sharesDropped = await repository.dropShareTarget(`user:${userId}`);
      const memoriesRemoved = await getAgentMemoryStore().removeOfMember(String(userId));
      // Notes the user's chats proposed for an agent's one memory (`ownNotes`):
      // only an agent they chatted with, or a provided agent, can hold them.
      const { PROVIDED_OWNER_ID } = await import('./agents/AgentRepository.js');
      const providedAgents = await repository.listOwned(PROVIDED_OWNER_ID);
      let proposalsRemoved = 0;
      for (const agentId of new Set([
        ...participations.map(entry => entry.agentId),
        ...providedAgents.map(agent => agent.id)
      ])) {
        proposalsRemoved += await getAgentMemoryStore().forgetProposer(agentId, String(userId));
      }
      // What the user set on provided agents for themselves.
      const { getAgentUserSettingsStore } = await import('./agents/agentUserSettings.js');
      const settingsRemoved = await getAgentUserSettingsStore().removeOfUser(String(userId));
      // The user no longer reads the chats of any agent's own identity.
      const chatAccessRemoved = await repository.removeFromChatAccess(String(userId));
      // Provided agents outlive the person who published or changed them; the
      // records of who did go.
      const actorsForgotten = await repository.forgetActor(String(userId));
      // And of who decided the lessons of a provided agent.
      const { getAgentLessonStore } = await import('./agents/agentLessons.js');
      let lessonDecidersForgotten = 0;
      for (const agent of providedAgents) {
        lessonDecidersForgotten += await getAgentLessonStore().forgetDecider(
          agent.id,
          String(userId)
        );
      }
      return {
        removed,
        leftWithoutOwner,
        sharesDropped,
        memoriesRemoved,
        proposalsRemoved,
        entriesRemoved,
        settingsRemoved,
        chatAccessRemoved,
        actorsForgotten,
        lessonDecidersForgotten
      };
    }
  },
  {
    // Requests for catalog integrations name the user and their groups.
    name: 'integrationRequests',
    kind: 'content',
    run: async userId => {
      const { getIntegrationRequestService } =
        await import('./integrations/IntegrationRequestService.js');
      return { removed: await getIntegrationRequestService().forgetUser(userId) };
    }
  },
  {
    // Approval requests of automatic model routing carry a copy of a chat.
    name: 'routingReviews',
    kind: 'content',
    run: async userId => {
      const { getRoutingReviewService } = await import('./routing/RoutingReviewService.js');
      return { removed: await getRoutingReviewService().forgetUser(userId) };
    }
  },
  {
    // The live counters of the usage limits, with the name and groups shown
    // beside them under Admin → Usage limits. Analytics keep their own rule.
    name: 'usageLimitCounters',
    kind: 'content',
    run: async userId => {
      const { getQuotaLedger } = await import('./quota/QuotaLedger.js');
      return { removed: (await getQuotaLedger().forget(String(userId))) ? 1 : 0 };
    }
  },
  {
    // Documents uploaded to the redaction app, their results and label tables.
    name: 'redactionJobs',
    kind: 'content',
    run: async userId => {
      const { deleteRedactionJobsOf } =
        await import('./guardrails/redaction/RedactionJobService.js');
      return { removed: await deleteRedactionJobsOf(userId) };
    }
  },
  {
    name: 'shortLinks',
    kind: 'content',
    run: async userId => {
      const { searchLinks, deleteLink } = await import('../shortLinkManager.js');
      let removed = 0;
      for (const link of await searchLinks({ ownerId: userId })) {
        if (await deleteLink(link.code)) removed += 1;
      }
      return { removed };
    }
  }
];

/**
 * Remove what belongs to a user who has just been deleted.
 *
 * Never throws: it runs after the response, with nobody to report to. What it
 * could not do is in the log, and in the returned `failed` list.
 *
 * @param {Object} params
 * @param {string} params.userId - The deleted user's id
 * @param {Object} params.platform - Platform configuration
 * @param {Array} [params.steps] - The steps to run; the full set by default
 * @returns {Promise<{results: Object, failed: string[]}>} What each step removed,
 *   and the names of the steps that failed
 */
export async function cleanUpDeletedUser({ userId, platform, steps = USER_CLEANUP_STEPS }) {
  const results = {};
  const failed = [];

  for (const step of steps) {
    try {
      results[step.name] = await step.run(userId, platform);
    } catch (error) {
      failed.push(step.name);
      logger.error('User cleanup step failed', { component: COMPONENT, step: step.name, error });
    }
  }

  const summary = { component: COMPONENT, results, failed };
  if (failed.length > 0) logger.warn('Cleaned up after a deleted user, with failures', summary);
  else logger.info('Cleaned up after a deleted user', summary);
  return { results, failed };
}

/**
 * Cleanups still running, so a shutdown or a test can wait for them.
 *
 * @type {Set<Promise<unknown>>}
 */
const running = new Set();

/** Where the outstanding steps of a cleanup are kept until every one of them ran. */
export const USER_CLEANUPS_NAMESPACE = RUNTIME_NAMESPACES.userCleanups;

/**
 * Held while one cleanup of a user runs, so the retry of a starting worker
 * and a cleanup still running in another do not run the same user at once.
 * Refreshed while held; a crashed holder's lease ages out after `ttlMs`.
 */
const CLEANUP_LOCK_OPTIONS = { ttlMs: 30_000, waitMs: 2_000, fence: false };

/**
 * How long a new cleanup waits for one of the same id that is still running.
 * Should it give up, its record is already stored and the next start runs it.
 */
const START_LOCK_WAIT_MS = 60_000;

/**
 * How long the retry at boot waits for a user's cleanup lock: longer than a
 * lease lives, so the lease of a process that died during a cleanup (and was
 * restarted within seconds) has aged out before the retry gives up.
 */
export const BOOT_RETRY_LOCK_WAIT_MS = CLEANUP_LOCK_OPTIONS.ttlMs + 5_000;

/** The document key of a user's cleanup record. */
function cleanupKey(userId) {
  return isValidId(userId) ? userId : null;
}

/**
 * Store what is still to do for a user, or remove the record when nothing is.
 * Never throws: the record is a safety net, and a cleanup must still run when
 * it cannot be written (the failure is logged).
 *
 * @param {string} userId
 * @param {Object|null} record - `{ deletedAt, outstanding, failed, attempts }`, or null to remove
 * @returns {Promise<void>}
 */
async function storeCleanupRecord(userId, record) {
  const documents = getStorage()?.documents;
  const key = cleanupKey(userId);
  if (!documents || !key) return;
  try {
    if (record === null) await documents.delete(USER_CLEANUPS_NAMESPACE, key);
    else await documents.put(USER_CLEANUPS_NAMESPACE, key, { v: 1, userId, ...record });
  } catch (error) {
    logger.error('Could not store what is left of a user cleanup', {
      component: COMPONENT,
      error: error.message
    });
  }
}

/**
 * Run `fn` under the user's cleanup lock, or without it when there is no
 * lock facet (no storage: then there is no record to keep apart either).
 */
async function withCleanupLock(userId, fn, { waitMs = CLEANUP_LOCK_OPTIONS.waitMs } = {}) {
  const locks = getStorage()?.locks;
  if (!locks) return fn();
  return locks.withLock(`user-cleanup:${userId}`, fn, { ...CLEANUP_LOCK_OPTIONS, waitMs });
}

/**
 * Run the given steps for a user and keep the record of what is left: the
 * failed steps, or no record when every step ran.
 *
 * @param {Object} params
 * @param {string} params.userId
 * @param {Object} params.platform
 * @param {Array} params.steps
 * @param {Object} params.record - The record as it stands before this run
 * @param {'delete'|'retry'} params.trigger - What started it, for the metric
 * @returns {Promise<{results: Object, failed: string[]}>}
 */
async function runRecorded({ userId, platform, steps, record, trigger }) {
  const started = performance.now();
  await storeCleanupRecord(userId, {
    ...record,
    outstanding: steps.map(step => step.name),
    failed: record.failed || [],
    startedAt: new Date().toISOString()
  });
  const outcome = await cleanUpDeletedUser({ userId, platform, steps });
  recordUserCleanup({
    outcome: outcome.failed.length === 0 ? 'completed' : 'failed',
    trigger,
    seconds: (performance.now() - started) / 1000
  });
  if (outcome.failed.length === 0) {
    await storeCleanupRecord(userId, null);
  } else {
    await storeCleanupRecord(userId, {
      deletedAt: record.deletedAt,
      outstanding: outcome.failed,
      failed: outcome.failed,
      attempts: (record.attempts || 0) + 1,
      lastAttemptAt: new Date().toISOString()
    });
  }
  return outcome;
}

/**
 * Start the cleanup in the background and return at once.
 *
 * What is outstanding is stored first, so a step that fails, or a process
 * that ends before the last step, is run again at the next start.
 *
 * @param {Object} params - As {@link cleanUpDeletedUser}
 * @param {(outcome: {results: Object, failed: string[]}) => void} [params.onDone] -
 *   Called when it finishes, for the caller to record the outcome
 * @returns {Promise<void>} Settles when the cleanup has finished; callers need not await it
 */
export function startUserCleanup({ onDone, ...params }) {
  const { userId, platform, steps = USER_CLEANUP_STEPS } = params;
  const record = { deletedAt: new Date().toISOString(), attempts: 0, failed: [] };
  const task = storeCleanupRecord(userId, {
    ...record,
    outstanding: steps.map(step => step.name)
  })
    .then(() =>
      withCleanupLock(
        userId,
        () => runRecorded({ userId, platform, steps, record, trigger: 'delete' }),
        {
          waitMs: START_LOCK_WAIT_MS
        }
      )
    )
    .then(outcome => onDone?.(outcome))
    .catch(error => {
      logger.error('User cleanup failed', { component: COMPONENT, error });
    })
    .finally(() => running.delete(task));
  running.add(task);
  return task;
}

/**
 * Whether a user record exists again under the id (a user who signs in again
 * through an identity provider gets the same id): `true`, `false`, or `null`
 * when the users file cannot be read.
 *
 * @param {Object} platform
 * @param {string} userId
 * @returns {Promise<boolean|null>}
 */
async function userRecordExists(platform, userId) {
  const { loadUsersFresh } = await import('../utils/userManager.js');
  const users = await loadUsersFresh(localUsersFile(platform?.localAuth));
  if (users?.metadata?.error) return null;
  return Object.hasOwn(users?.users || {}, userId);
}

/**
 * The steps a stored cleanup record says are outstanding. A step renamed by
 * an upgrade is not known by its old name: every step runs then (they are
 * idempotent), so its successor runs too.
 *
 * @param {Object} record
 * @param {Array} steps
 * @returns {Array}
 */
function dueSteps(record, steps) {
  const names = new Set(Array.isArray(record.outstanding) ? record.outstanding : []);
  const unknown = [...names].filter(name => !steps.some(step => step.name === name));
  if (unknown.length === 0) return steps.filter(step => names.has(step.name));
  logger.warn('A stored user cleanup names steps that no longer exist; running every step', {
    component: COMPONENT,
    steps: unknown
  });
  return steps;
}

/**
 * Run again what the cleanups of deleted users left: at boot, on the worker
 * that runs the once-per-cluster jobs. Each stored record names the steps that
 * failed, or every step when the process ended before the cleanup finished;
 * those run again (they are idempotent) and the record goes once all of them
 * ran.
 *
 * A user who exists again under the same id is not cleaned up: the steps act
 * on the id, and would delete what the returning user made since. Their
 * record is dropped and the leftovers are logged and audited.
 *
 * Never throws.
 *
 * @param {Object} params
 * @param {Object} params.platform - Platform configuration
 * @param {Array} [params.steps] - The steps; the full set by default
 * @param {(userId: string) => Promise<boolean|null>} [params.userExists] - Whether
 *   the user exists again (`null`: cannot tell, try at the next start)
 * @param {(userId: string, outcome: Object) => void} [params.onDone] - Called per
 *   user with `{ results, failed }`, or `{ skipped: 'user_exists' }`
 * @param {number} [params.lockWaitMs] - How long to wait for a user's cleanup
 *   lock, held by a cleanup still running or by a process that died
 * @returns {Promise<{retried: number, completed: number, failed: number, skipped: number}>}
 */
export async function retryUserCleanups({
  platform,
  steps = USER_CLEANUP_STEPS,
  userExists = userId => userRecordExists(platform, userId),
  onDone,
  lockWaitMs = CLEANUP_LOCK_OPTIONS.waitMs
} = {}) {
  const summary = { retried: 0, completed: 0, failed: 0, skipped: 0 };
  const documents = getStorage()?.documents;
  if (!documents) return summary;
  let records;
  try {
    records = [];
    for await (const doc of walkDocuments(documents, USER_CLEANUPS_NAMESPACE)) {
      records.push(doc);
    }
  } catch (error) {
    logger.error('Could not read the unfinished user cleanups', {
      component: COMPONENT,
      error: error.message
    });
    return summary;
  }
  for (const doc of records) {
    const record = doc.data || {};
    const userId = typeof record.userId === 'string' ? record.userId : doc.key;
    try {
      const exists = await userExists(userId);
      if (exists === null) continue;
      if (exists) {
        logger.warn('Not cleaning up after a deleted user who exists again', {
          component: COMPONENT,
          outstanding: record.outstanding
        });
        await storeCleanupRecord(userId, null);
        summary.skipped += 1;
        recordUserCleanup({ outcome: 'skipped', trigger: 'retry' });
        onDone?.(userId, { skipped: 'user_exists', outstanding: record.outstanding || [] });
        continue;
      }
      const outcome = await withCleanupLock(
        userId,
        async () => {
          // Read again under the lock: a cleanup that held it may have
          // finished meanwhile, or left other steps outstanding.
          const key = cleanupKey(userId);
          const current = key ? (await documents.get(USER_CLEANUPS_NAMESPACE, key))?.data : record;
          if (!current) return null;
          return runRecorded({
            userId,
            platform,
            steps: dueSteps(current, steps),
            record: current,
            trigger: 'retry'
          });
        },
        { waitMs: lockWaitMs }
      );
      if (!outcome) continue;
      summary.retried += 1;
      if (outcome.failed.length === 0) summary.completed += 1;
      else summary.failed += 1;
      onDone?.(userId, outcome);
    } catch (error) {
      // Held by a cleanup still running elsewhere, or storage trouble: the
      // record stays and the next start tries again.
      logger.warn('A user cleanup could not be run again', {
        component: COMPONENT,
        error: error.message
      });
    }
  }
  if (summary.retried + summary.skipped > 0) {
    logger.info('Ran the unfinished user cleanups again', { component: COMPONENT, ...summary });
  }
  return summary;
}

/**
 * The audit entry of a cleanup run again at boot: the same action (`cleanup`,
 * resource `user`) as the entry the delete route writes for the first run, so
 * both form one trail; the actor `system` and the source `schedule` tell the
 * retry apart.
 *
 * @param {string} userId
 * @param {{failed?: string[], skipped?: string, outstanding?: string[]}} outcome
 * @returns {Object} The argument of `logAudit`
 */
export function cleanupRetryAuditEntry(userId, outcome) {
  const failed = outcome.failed || [];
  let summary = 'Removed what a deleted user owned on a later start';
  if (outcome.skipped) {
    summary = `Did not remove what a deleted user left, because the user exists again: ${(outcome.outstanding || []).join(', ')}`;
  } else if (failed.length > 0) {
    summary = `Removed what a deleted user owned on a later start, except: ${failed.join(', ')}`;
  }
  return {
    action: 'cleanup',
    resource: 'user',
    resourceId: userId,
    actor: { id: 'system', name: 'user deletion', groups: [], authenticated: false },
    source: 'schedule',
    result: outcome.skipped || failed.length > 0 ? 'failure' : 'success',
    summary
  };
}

/**
 * {@link retryUserCleanups} at boot, with the outcome of each user audited the
 * way the delete route audits the first run ({@link cleanupRetryAuditEntry}).
 * It waits out the lock lease of a process that died during a cleanup
 * ({@link BOOT_RETRY_LOCK_WAIT_MS}). Fire and forget: never throws.
 *
 * @returns {Promise<void>}
 */
export async function retryUserCleanupsAtBoot() {
  try {
    const [{ default: configCache }, { logAudit }] = await Promise.all([
      import('../configCache.js'),
      import('./AuditLogService.js')
    ]);
    await retryUserCleanups({
      platform: configCache.getPlatform() || {},
      lockWaitMs: BOOT_RETRY_LOCK_WAIT_MS,
      onDone: (userId, outcome) => logAudit(cleanupRetryAuditEntry(userId, outcome))
    });
  } catch (error) {
    logger.error('The unfinished user cleanups could not be run again', {
      component: COMPONENT,
      error: error.message
    });
  }
}

/**
 * Wait for every cleanup that is running.
 *
 * @returns {Promise<void>}
 */
export async function waitForUserCleanups() {
  await Promise.all(running);
}
