// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Chat retention — the sweep that keeps stored chats from growing without
 * bound.
 *
 * Three rules, configured under `platform.chats`:
 *   - **temporary** — a temporary chat (incognito, a guest's, any chat while
 *     the installation keeps no history) whose last activity is older than
 *     `temporaryRetentionHours` goes. Always on, checked every hour, and it
 *     never touches a kept chat.
 *   - **age** — a kept chat whose last message is older than `retentionDays`
 *     goes.
 *   - **count** — an owner keeps only their `maxChatsPerUser` most recent
 *     kept chats; the rest go, oldest first.
 *
 * A sub-agent chat (`kind: 'delegate'`, `chatKinds.js`) is not one of its
 * owner's chats: it counts against no quota and goes with its parent chat.
 * The age rule still applies to it, so one whose parent no longer records it
 * expires like any other chat.
 *
 * The last two are the history rules: switched off by a value of zero or less,
 * applied at most once a day, and only while the installation keeps a history.
 *
 * A removal is the same cascade `DELETE /api/chats/:id` performs, and through
 * the same function: the chat document, its transcript, and then
 * `deleteChatWithCascade` for every run the chat recorded — the run's ledger
 * file, its spill directory, its pending interactions, and the workflow state
 * of an `@mention` turn. The chat document is the only place a chat's run ids
 * are written down, so the cascade has to run here rather than being left to
 * the ledger's own retention.
 *
 * Scanning: `DocumentStore.list` is index-backed per owner and key-ordered
 * otherwise, so the two rules are read differently. The age rule pages the
 * whole `chats` namespace and decides each document as it arrives, holding
 * only the ids it condemned and the set of owners whose chats survived. The
 * count rule then asks the owner index, one owner at a time.
 *
 * Nothing global is materialized, and that is not an optimization. The sweep
 * used to hold the namespace in memory behind a fixed 20,000-document ceiling,
 * which made the count rule self-defeating: listing is ascending by key and
 * chat ids are random uuids, so every tick saw the same lexicographic prefix
 * and the tail was permanently invisible to both rules — while the count rule
 * was the only thing keeping the namespace under that ceiling. A database-backed
 * provider will eventually answer both rules with a query and this module
 * should shrink to two of them.
 *
 * @module services/chat/chatRetention
 */
import configCache from '../../configCache.js';
import logger from '../../utils/logger.js';
import runLog from '../loop/RunLog.js';
import { CHATS_NAMESPACE, getChatRepository } from './ChatRepository.js';
import { chatRetentionSettings, isChatHistoryConfigured } from './chatPersistence.js';
import { chatFileSettings } from '../chatFiles/chatFilePolicy.js';
import { isStorageReady } from '../../storage/bootstrap.js';
import { getWorkflowStateRepository } from '../workflow/WorkflowStateRepository.js';
import { deleteChatWithCascade } from './chatDeletion.js';
import { getEventQueue } from '../run/events/EventQueue.js';
import { isChatRunAlive, isChatRunHeld } from './chatRecovery.js';
import { SCHEDULED_TASK_ORIGIN } from '../scheduler/tasks/taskPolicy.js';
import { isListableChat } from './chatKinds.js';
import { recordRetentionDeleted } from '../../telemetry/metrics.js';
import {
  hasGroupRetention,
  knownGroupsOf,
  ownerRetentionResolver,
  resolveRetention
} from '../retention/retentionPolicy.js';
import { fingerprint } from '../UserFingerprint.js';
import { ServiceError } from '../../utils/ServiceError.js';
import { loadUsers } from '../../utils/userManager.js';
import { localUsersFile } from '../../utils/contentsPath.js';

const COMPONENT = 'ChatRetention';

/** One hour in milliseconds — the sweep interval and the temporary-chat unit. */
const HOUR_MS = 60 * 60 * 1000;

/** One day in milliseconds — how often the history rules run, and their age unit. */
const DAY_MS = 24 * HOUR_MS;

/** Documents fetched per `list` call while scanning the namespace. */
const SCAN_PAGE_SIZE = 200;

/**
 * Chats read per owner when the count rule checks a quota.
 *
 * The rule keeps the `maxChatsPerUser` most recently active, so it has to see
 * that owner's chats — but only that owner's, through the index, one owner at
 * a time. Bounded to this many past the owner's limit, because an owner over
 * that has more chats than the quota can meaningfully rank; the oldest of what
 * is read still goes, so the count converges over successive ticks rather
 * than stalling.
 */
const MAX_OWNER_CHATS = 2000;

/** The running sweep timer, so starting twice does not sweep twice. */
let sweepTimer = null;

/** Guards against a tick starting while the previous one is still running. */
let sweeping = false;

/** The sweep currently running, so stopping can wait for it to finish. */
let inFlight = null;

/**
 * The document facet behind a repository, or null when storage is unavailable.
 *
 * Retention is the one operation that needs to see every owner's chats at
 * once, which the repository's owner-scoped API deliberately does not offer —
 * so it reads the namespace through the same facet the repository writes it
 * with, rather than the repository growing a method only a sweep would call.
 *
 * @param {import('./ChatRepository.js').ChatRepository} [repository]
 * @returns {import('../../storage/DocumentStore.js').DocumentStore|null}
 */
function documentsOf(repository) {
  if (!repository || typeof repository.isAvailable !== 'function') return null;
  return repository.isAvailable() ? repository.documents : null;
}

/**
 * When a chat last saw activity, as a timestamp.
 *
 * `lastMessageAt` is the field the product sorts and expires on; `createdAt`
 * covers a chat created but never written to, and the document's own
 * `updatedAt` covers a document written by an older version of this code.
 * A chat with no usable timestamp is treated as brand new — never deleting
 * something whose age cannot be established is the safe direction.
 *
 * @param {Object} doc - Document from the store.
 * @returns {number} Milliseconds since the epoch, or `NaN` when unknown.
 */
function activityTime(doc) {
  const candidates = [doc?.data?.lastMessageAt, doc?.data?.createdAt, doc?.updatedAt];
  for (const candidate of candidates) {
    const parsed = Date.parse(candidate);
    if (Number.isFinite(parsed)) return parsed;
  }
  return Number.NaN;
}

/**
 * Whether a turn is still producing into the chat, here or on another worker.
 * Such a chat is never removed by a rule: `lastMessageAt` only moves when a
 * message lands, so a long turn can outlast a short retention window, and
 * deleting under it would have its next ledger append re-create the stream the
 * delete just removed. A chat a restart left `running` with nothing behind it
 * is not busy — {@link isChatRunAlive} says so — and expires like any other.
 *
 * @param {Object|null|undefined} chat - Chat document data.
 * @returns {boolean}
 */
function isChatBusy(chat) {
  return Boolean(chat?.activeRunId) && isChatRunAlive(chat);
}

/**
 * Whether a run holds the chat, asked the way `chatRecovery` asks it
 * (`isChatRunHeld`): a turn that produces into it, the chat's run claim (a
 * post that claimed the chat and has not stored its question yet, a stored
 * job that waits for its place, one held by a process not seen to end), or a
 * job that is not final — one put back at a shutdown or waiting to be picked
 * up after a restart, a scheduled run's among them. A chat that is resumed is
 * never deleted under its run. Read for a chat a rule would delete only.
 *
 * @param {Object|null|undefined} chat - Chat document data.
 * @param {string} chatId
 * @param {Object} [deps] - `{ readJob }` (tests)
 * @returns {Promise<boolean>}
 */
function isChatHeld(chat, chatId, deps = {}) {
  return isChatRunHeld({ ...chat, id: chat?.id || chatId }, deps);
}

/**
 * Walk the whole `chats` namespace, applying the age rule as it goes.
 *
 * Nothing global is held. The walk keeps the ids the age rule condemned and
 * the set of owners whose chats survived it — one page at a time, and the
 * owner set is bounded by how many people use the installation rather than by
 * how many chats they have.
 *
 * It used to materialize the namespace and stop at a fixed 20,000, which made
 * the count rule self-defeating: `list` is ascending by key and chat ids are
 * random uuids, so every tick saw the same lexicographic prefix and the tail
 * was permanently invisible to *both* rules — while the count rule was the only
 * thing keeping the namespace under that ceiling in the first place. Past
 * equilibrium the visible fraction shrank, owners kept `maxChatsPerUser /
 * fraction` chats each, and disk grew without bound while both settings read
 * as configured.
 *
 * Temporary chats are decided by their own cutoff and never reach the owner
 * set: they count against no quota.
 *
 * @param {import('../../storage/DocumentStore.js').DocumentStore} documents
 * @param {(ownerId: string|null, temporary: boolean) => number|null} cutoffOf - The
 *   cutoff in ms for a chat of this owner (kept or temporary), or null when its
 *   rule is off for them; per owner because a group can change the periods.
 * @param {number} pageSize
 * @param {Object} [held]
 * @returns {Promise<{expired: Array<{id: string, temporary: boolean}>, owners: Set<string>,
 *   scanned: number, temporary: number}>}
 */
async function scanChats(documents, cutoffOf, pageSize, held = {}) {
  const expired = [];
  const owners = new Set();
  let scanned = 0;
  let temporary = 0;
  let cursor = null;
  do {
    const page = await documents.list(CHATS_NAMESPACE, {
      limit: pageSize,
      ...(cursor ? { cursor } : {})
    });
    for (const doc of page.items) {
      scanned += 1;
      const activeAt = activityTime(doc);
      const isTemporary = doc.data?.temporary === true;
      const limit = cutoffOf(doc.data?.ownerId ?? doc.ownerId ?? null, isTemporary);
      const tooOld = limit !== null && Number.isFinite(activeAt) && activeAt < limit;
      // Busy (a turn writes into it, or its run claim holds): not a candidate
      // this time, but still its owner's chat. The claim is read only for a
      // chat the age rule would delete.
      if (isChatBusy(doc.data) || (tooOld && (await isChatHeld(doc.data, doc.key, held)))) {
        const busyOwner = doc.data?.ownerId ?? doc.ownerId ?? null;
        if (busyOwner && !isTemporary) owners.add(busyOwner);
        continue;
      }
      if (isTemporary) {
        if (tooOld) {
          expired.push({ id: doc.key, temporary: true });
          temporary += 1;
        }
        continue;
      }
      if (tooOld) {
        expired.push({ id: doc.key, temporary: false });
        continue;
      }
      // A sub-agent chat counts against no quota (`isListableChat`).
      if (!isListableChat(doc.data)) continue;
      // Only survivors count towards a quota, and only an owned chat counts at
      // all — an unowned one cannot be attributed to anybody's.
      const ownerId = doc.data?.ownerId ?? doc.ownerId ?? null;
      if (ownerId) owners.add(ownerId);
    }
    cursor = page.nextCursor;
  } while (cursor);

  return { expired, owners, scanned, temporary };
}

/**
 * The chats one owner has to give up to the count rule.
 *
 * Read through the owner index rather than out of a global scan, so the rule
 * sees that owner's chats whatever the size of the namespace around them.
 *
 * @param {import('../../storage/DocumentStore.js').DocumentStore} documents
 * @param {string} ownerId - Owner to check.
 * @param {number} maxChatsPerUser - Cap; zero or less disables the rule.
 * @param {number} pageSize - Documents per index read.
 * @returns {Promise<Array<{id: string, data: Object}>>} Chats past the cap, oldest first.
 */
async function overflowingForOwner(documents, ownerId, maxChatsPerUser, pageSize) {
  if (!(maxChatsPerUser > 0)) return [];
  // Read past the limit, or a limit above the bound could never be exceeded.
  const bound = MAX_OWNER_CHATS + maxChatsPerUser;
  const owned = [];
  let cursor = null;
  do {
    const page = await documents.list(CHATS_NAMESPACE, {
      ownerId,
      limit: pageSize,
      ...(cursor ? { cursor } : {})
    });
    for (const doc of page.items) {
      // Temporary chats are outside every quota; their own rule removes them.
      // A sub-agent chat is outside it too: it goes with its parent.
      if (!isListableChat(doc.data)) continue;
      // A scheduled task's run chats have their own cap (the task keeps its
      // newest `scheduledTasks.maxRunChatsPerTask`), so a task that runs every
      // quarter hour cannot push its owner's own conversations out of here.
      if (doc.data?.origin?.createdVia === SCHEDULED_TASK_ORIGIN) continue;
      // An agent's chats are its work record, listed on the agent and not in
      // the chat history: they do not push the owner's own chats out either.
      if (doc.data?.agent) continue;
      // `ownerId` included because `overflowingChats` groups on it — an entry
      // without one is a chat it cannot attribute to a quota, and would skip.
      // No need to exclude what the age rule already took: that ran first and
      // its deletes removed the index entries, so a chat listed here is one
      // that is still stored.
      owned.push({ id: doc.key, ownerId, activeAt: activityTime(doc), data: doc.data });
    }
    cursor = page.nextCursor;
  } while (cursor && owned.length < bound);
  if (owned.length <= maxChatsPerUser) return [];
  return overflowingChats(owned, maxChatsPerUser).map(chat => ({ id: chat.id, data: chat.data }));
}

/**
 * Chats an owner has to give up to the count rule: everything past the
 * `maxChatsPerUser` most recently active.
 *
 * @param {Array<{id: string, ownerId: string|null, activeAt: number}>} chats -
 *   Chats that survived the age rule.
 * @param {number} maxChatsPerUser - Cap per owner; zero or less disables.
 * @returns {Array<{id: string, ownerId: string|null, activeAt: number}>}
 */
function overflowingChats(chats, maxChatsPerUser) {
  if (!(maxChatsPerUser > 0)) return [];
  const byOwner = new Map();
  for (const chat of chats) {
    // A chat with no owner cannot be attributed to anybody's quota. It is
    // still subject to the age rule; it just never counts against a cap.
    if (!chat.ownerId) continue;
    const owned = byOwner.get(chat.ownerId);
    if (owned) owned.push(chat);
    else byOwner.set(chat.ownerId, [chat]);
  }

  const overflow = [];
  for (const owned of byOwner.values()) {
    if (owned.length <= maxChatsPerUser) continue;
    // Newest first, ties broken on id so the same chat is dropped whichever
    // order the store handed the page back in.
    owned.sort((a, b) => {
      const left = Number.isFinite(a.activeAt) ? a.activeAt : 0;
      const right = Number.isFinite(b.activeAt) ? b.activeAt : 0;
      if (left !== right) return right - left;
      return a.id < b.id ? -1 : 1;
    });
    overflow.push(...owned.slice(maxChatsPerUser));
  }
  return overflow;
}

/**
 * Apply the retention rules once.
 *
 * @param {Object} options
 * @param {import('./ChatRepository.js').ChatRepository} options.repository -
 *   Chat repository; an unavailable one makes this a no-op.
 * @param {number} options.retentionDays - Age limit in days; zero or less
 *   keeps chats forever.
 * @param {number} options.maxChatsPerUser - Chats kept per owner; zero or less
 *   puts no cap on it.
 * @param {number|null} [options.temporaryRetentionHours=null] - Age in hours
 *   past which a temporary chat goes; null (or zero or less) leaves temporary
 *   chats alone this time.
 * @param {number} [options.runEvidenceRetentionDays=retentionDays] - Age in
 *   days past which the evidence of runs without a chat goes; zero or less
 *   keeps it.
 * @param {(runId: string) => Promise<unknown>} [options.deleteRun] - Ledger
 *   cascade for a removed chat's runs. Injectable so a test can observe it
 *   without a ledger on disk.
 * @param {(runId: string) => Promise<unknown>} [options.removeWorkflowState] -
 *   Workflow-state cascade, injectable for the same reason.
 * @param {number} [options.pageSize] - Documents per `list` call. Injectable
 *   so a test can drive the walk across page boundaries, which is where the
 *   ceiling this replaced used to lose the tail of the namespace.
 * @param {() => number} [options.now] - Clock, for tests.
 * @param {(runId: string) => Promise<Object|null>} [options.readJob] - How the job of a
 *   chat's run is read (`JobStore.read`), for tests.
 * @param {(chatId: string) => Promise<unknown>} [options.cancelEvents] - Cancels the events
 *   that still wait for a chat before it is removed (`run/events/EventQueue.js`), so
 *   nothing applies or fires one while the chat goes; injectable for tests.
 * @param {((ownerId: string|null) => {retentionDays?: number, maxChatsPerUser?: number,
 *   temporaryRetentionHours?: number}|null)} [options.policyFor] - The periods of one
 *   owner when their groups change them (`services/retention/retentionPolicy.js`); a
 *   value it leaves out is the installation's above. Null: everyone gets those.
 * @param {((ownerId: string|null) => number)|null} [options.originalRetentionDaysFor] -
 *   The original-file period of one owner, the same way.
 * @returns {Promise<{removed: number}>} How many chats were removed.
 */
export async function sweepChats({
  repository,
  retentionDays,
  maxChatsPerUser,
  temporaryRetentionHours = null,
  originalRetentionDays = 0,
  runEvidenceRetentionDays = retentionDays,
  deleteRun = runId => runLog.deleteRun(runId),
  removeWorkflowState = runId => getWorkflowStateRepository().remove(runId),
  pageSize = SCAN_PAGE_SIZE,
  now = Date.now,
  readJob,
  cancelEvents = chatId =>
    getEventQueue().available
      ? getEventQueue().cancelPending(chatId, { by: 'chat-retention' })
      : null,
  policyFor = null,
  originalRetentionDaysFor = null
} = {}) {
  // How a chat's job is read (`JobStore.read`); injectable for a test without the store.
  const held = readJob ? { readJob } : {};
  if (
    (originalRetentionDays > 0 || typeof originalRetentionDaysFor === 'function') &&
    typeof repository?.fileStore === 'function'
  ) {
    try {
      const result = await repository.fileStore().discardExpiredOriginals({
        originalRetentionDays,
        ...(typeof originalRetentionDaysFor === 'function' ? { originalRetentionDaysFor } : {}),
        now
      });
      recordRetentionDeleted('original_file', 'age', result?.discarded || 0);
    } catch (error) {
      logger.error('Chat retention failed to discard expired original files', {
        component: COMPONENT,
        error: error.message
      });
    }
  }
  // Evidence of runs without a chat follows the chats' age rule (#3687), also
  // while the chat history is off: those runs are no chat history.
  if (runEvidenceRetentionDays > 0 && typeof repository?.evidenceStore === 'function') {
    try {
      await repository.evidenceStore().sweepRuns(now() - runEvidenceRetentionDays * DAY_MS);
    } catch (error) {
      logger.error('Chat retention failed to sweep run evidence', {
        component: COMPONENT,
        error: error.message
      });
    }
  }
  // Compaction checkpoints of chats that are gone: what a chat delete that
  // failed left behind (#3192).
  if (typeof repository?.checkpointStore === 'function') {
    try {
      await repository.checkpointStore().sweepOrphans();
    } catch (error) {
      logger.error('Chat retention failed to sweep compaction checkpoints', {
        component: COMPONENT,
        error: error.message
      });
    }
  }
  const documents = documentsOf(repository);
  if (!documents) return { removed: 0 };
  const perOwner = typeof policyFor === 'function';
  // No rule is on: skip the scan entirely rather than paging the whole
  // namespace to decide nothing. A group can switch a rule on for its members.
  if (
    !(retentionDays > 0) &&
    !(maxChatsPerUser > 0) &&
    !(temporaryRetentionHours > 0) &&
    !perOwner
  ) {
    return { removed: 0 };
  }

  // The periods of one owner: the installation's, or what their groups make of them.
  const rulesOf = ownerId => {
    const own = perOwner ? policyFor(ownerId) || {} : {};
    return {
      retentionDays: own.retentionDays ?? retentionDays,
      maxChatsPerUser: own.maxChatsPerUser ?? maxChatsPerUser,
      temporaryRetentionHours: own.temporaryRetentionHours ?? temporaryRetentionHours
    };
  };
  const cutoffOf = (ownerId, temporary) => {
    const rules = rulesOf(ownerId);
    if (temporary) {
      return rules.temporaryRetentionHours > 0
        ? now() - rules.temporaryRetentionHours * HOUR_MS
        : null;
    }
    return rules.retentionDays > 0 ? now() - rules.retentionDays * DAY_MS : null;
  };
  const { expired, owners, scanned, temporary } = await scanChats(
    documents,
    cutoffOf,
    pageSize,
    held
  );

  let removed = 0;
  const removedBy = { temporary: 0, age: 0, count: 0 };
  /**
   * Remove one chat, isolated: a chat that refuses to go must not strand the
   * rest of the sweep, and there is no caller to report it to.
   *
   * @param {string} chatId - Chat to remove.
   * @returns {Promise<void>}
   */
  const remove = async (chatId, onlyIf, rule) => {
    try {
      // Cancelled first: an event that waits for the chat is not applied or
      // fired while the chat goes (the delete then removes it with its claim).
      await cancelEvents(chatId);
      const { deleted } = await deleteChatWithCascade(repository, chatId, {
        deleteRun,
        removeWorkflowState,
        component: COMPONENT,
        onlyIf
      });
      if (deleted) {
        removed += 1;
        removedBy[rule] += 1;
      }
    } catch (error) {
      logger.error('Chat retention failed to remove a chat', {
        component: COMPONENT,
        chatId,
        error: error.message
      });
    }
  };

  // The scan is older than the delete — by the rest of the walk and every
  // delete before this one — so the rule is judged again under the chat's
  // lock: a chat kept, written to or busy since is left alone.
  const stillExpired = chat => {
    if (!chat || isChatBusy(chat)) return false;
    const activeAt = activityTime({ data: chat });
    if (!Number.isFinite(activeAt)) return false;
    const limit = cutoffOf(chat.ownerId ?? null, chat.temporary === true);
    return limit !== null && activeAt < limit;
  };
  for (const { id: chatId, temporary: isTemporary } of expired) {
    await remove(chatId, stillExpired, isTemporary ? 'temporary' : 'age');
  }

  // The count rule, per owner and off the index. Deliberately after the age
  // rule and told what it already took: an owner whose overflow was expired
  // anyway must not have live chats removed to make up the number.
  let byCount = 0;
  for (const ownerId of owners) {
    let overflow;
    try {
      overflow = await overflowingForOwner(
        documents,
        ownerId,
        rulesOf(ownerId).maxChatsPerUser,
        pageSize
      );
    } catch (error) {
      logger.error('Chat retention failed to check an owner against the count rule', {
        component: COMPONENT,
        error: error.message
      });
      continue;
    }
    for (const { id: chatId, data } of overflow) {
      // A chat a run holds (a stored job waiting for its place, or one to be
      // continued after a restart) stays.
      if (await isChatHeld(data, chatId, held)) continue;
      byCount += 1;
      // Kept chats only, and never one a turn is producing into.
      await remove(
        chatId,
        chat => Boolean(chat) && chat.temporary !== true && !isChatBusy(chat),
        'count'
      );
    }
  }

  for (const [rule, count] of Object.entries(removedBy))
    recordRetentionDeleted('chat', rule, count);
  if (removed > 0) {
    logger.info('Chat retention removed expired chats', {
      component: COMPONENT,
      removed,
      byAge: expired.length - temporary,
      temporary,
      byCount,
      scanned,
      perOwner
    });
  }
  return { removed };
}

/**
 * Each owner's periods from their groups, read fresh per sweep: the groups from
 * the config cache, the owners' known groups from users.json. Null while no
 * group sets a retention value, which keeps the sweep exactly as it was.
 *
 * @param {Object} platform
 * @returns {Function|null}
 */
async function defaultOwnerRetention(platform) {
  const groups = configCache.getGroups?.()?.data?.groups || {};
  if (!hasGroupRetention(groups)) return null;
  const loaded = loadUsers(localUsersFile(platform?.localAuth));
  // An unreadable users.json is not "nobody is in a group": deleting by the
  // installation values then could remove what a group keeps longer.
  if (loaded?.metadata?.error || !loaded?.users) {
    throw new ServiceError(
      'SERVICE_UNAVAILABLE',
      'The users could not be read, so the retention of their groups is unknown'
    );
  }
  const users = loaded.users;
  // Chats stored in the pseudonymized identity mode name their owner by
  // fingerprint; map each one back to its user.
  const aliases = new Map();
  for (const userId of Object.keys(users)) {
    aliases.set(await fingerprint(userId), userId);
  }
  return ownerRetentionResolver({ platform, groups, users, aliases });
}

/**
 * Each owner's chat periods in the shape `sweepChats` (and the admin
 * statistics) read, from the groups: null while no group sets a retention
 * value. With `history` false the history rules (age, count, originals) are 0,
 * so only temporary chats expire, as for the installation values.
 *
 * @param {Object} platform
 * @param {Object} [options]
 * @param {boolean} [options.history=true] - Whether the history rules apply
 * @param {Function} [options.getOwnerRetention] - For tests
 * @returns {Promise<((ownerId: string) => {retentionDays: number, maxChatsPerUser: number,
 *   temporaryRetentionHours: number, originalRetentionDays: number})|null>}
 * @throws {ServiceError} `SERVICE_UNAVAILABLE` when a group sets retention but the
 *   users cannot be read: nothing may then be deleted by the history rules
 */
export async function ownerSweepPolicy(
  platform,
  { history = true, getOwnerRetention = defaultOwnerRetention } = {}
) {
  const ownerPolicy = await getOwnerRetention(platform);
  if (!ownerPolicy) return null;
  return ownerId => {
    const policy = ownerPolicy(ownerId);
    return {
      retentionDays: history ? policy.keptChatsDays.value : 0,
      maxChatsPerUser: history ? policy.maxChats.value : 0,
      temporaryRetentionHours: policy.temporaryChatsHours.value,
      originalRetentionDays: history ? policy.originalFilesDays.value : 0
    };
  };
}

/**
 * The retention a signed-in person's chats get, as the sweep works it out:
 * from their record in users.json (the groups of their last sign-in, or a
 * local user's groups), the installation values when there is no record. For
 * what a person is shown about their own chats, never for deleting: when the
 * users cannot be read the sweep deletes nothing, and this falls back to the
 * groups of the current sign-in.
 *
 * @param {Object|null|undefined} user - `req.user`
 * @param {Object} [options]
 * @param {Object} [options.platform]
 * @param {Object} [options.groups] - `groups.json` → `groups`
 * @param {Object} [options.features]
 * @param {boolean} [options.history] - Whether chats are kept; by default the
 *   predicate the sweep uses
 * @param {Function} [options.readUsers] - For tests
 * @returns {{history: boolean, keptChatsDays: number, maxChats: number,
 *   temporaryChatsHours: number, originalFilesDays: number}} 0 is forever or no limit.
 *   With `history` false no chat is kept, so only `temporaryChatsHours` applies.
 */
export function retentionForUser(
  user,
  {
    platform = configCache.getPlatform?.() || {},
    groups = configCache.getGroups?.()?.data?.groups || {},
    features = configCache.getFeatures?.() || {},
    history = isChatHistoryConfigured(features, platform) === true,
    readUsers = () => loadUsers(localUsersFile(platform?.localAuth))
  } = {}
) {
  let groupIds = [];
  const userId = typeof user?.id === 'string' && user.id !== 'anonymous' ? user.id : null;
  if (userId && hasGroupRetention(groups)) {
    const loaded = readUsers();
    if (loaded?.metadata?.error || !loaded?.users) {
      groupIds = Array.isArray(user.groups) ? user.groups : [];
    } else if (Object.hasOwn(loaded.users, userId)) {
      groupIds = knownGroupsOf({ ...loaded.users[userId], id: userId }, platform);
    }
  }
  const resolved = resolveRetention({ groupIds, groups, platform });
  return {
    history,
    keptChatsDays: resolved.keptChatsDays.value,
    maxChats: resolved.maxChats.value,
    temporaryChatsHours: resolved.temporaryChatsHours.value,
    originalFilesDays: resolved.originalFilesDays.value
  };
}

/**
 * When the age rule deletes a kept chat: its last activity plus the kept
 * period, as an ISO time; null when the rule does not apply (history off, kept
 * forever, a temporary chat, no usable timestamp). The daily sweep deletes it
 * at its first run after that moment. The count rule is not part of it.
 *
 * @param {Object} chat - The chat's data
 * @param {{history: boolean, keptChatsDays: number}|null} retention - `retentionForUser`
 * @returns {string|null}
 */
export function chatDeletesAt(chat, retention) {
  if (!chat || chat.temporary === true || !retention?.history) return null;
  const days = retention.keptChatsDays;
  if (!(days > 0)) return null;
  const at = activityTime({ data: chat });
  return Number.isFinite(at) ? new Date(at + days * DAY_MS).toISOString() : null;
}

/**
 * Start the chat retention sweep.
 *
 * Idempotent, and must be started from the cluster singleton that already owns
 * `runLog.startCleanupScheduler()` — two workers sweeping in parallel would
 * race each other's deletes for no benefit. Runs once immediately so a
 * misconfigured retention is visible in the logs at boot rather than later,
 * then every `intervalMs` (an hour) for temporary chats, with the history rules
 * at most every `historyIntervalMs` (a day). The timer is `unref()`d: a pending
 * sweep never keeps the process alive.
 *
 * @param {Object} [options]
 * @param {import('./ChatRepository.js').ChatRepository} [options.repository] -
 *   Repository to sweep. Resolved per tick from the bootstrapped storage
 *   provider when omitted, so a sweep started before storage came up (or after
 *   a provider swap) still sees the live one.
 * @param {() => Object} [options.getFeatures] - Reads the feature flags.
 *   Injectable for the same reason as the platform reader below.
 * @param {() => boolean} [options.storageReady] - Storage-readiness probe, the
 *   third half of the same predicate the write path evaluates.
 * @param {() => Object} [options.getPlatformConfig] - Reads the platform
 *   config each tick, so an admin's change to `platform.chats` takes effect
 *   without a restart.
 * @param {(platform: Object) => Function|null} [options.getOwnerRetention] - The
 *   resolver of each owner's periods from their groups, or null while no group
 *   changes one (`services/retention/retentionPolicy.js`). Injectable for tests.
 * @param {number} [options.intervalMs=3600000] - Sweep interval.
 * @param {number} [options.historyIntervalMs=86400000] - Least time between two
 *   runs of the history rules.
 * @param {() => number} [options.now] - Clock, for tests.
 * @returns {() => Promise<void>} Stops the sweep; resolves once a sweep in
 *   flight has finished.
 */
export function startChatRetentionSweep({
  repository = null,
  getOwnerRetention = defaultOwnerRetention,
  getPlatformConfig = () => configCache.getPlatform?.() || {},
  getFeatures = () => configCache.getFeatures?.() || {},
  storageReady = isStorageReady,
  intervalMs = HOUR_MS,
  historyIntervalMs = DAY_MS,
  now = Date.now
} = {}) {
  if (sweepTimer) return stopChatRetentionSweep;
  let lastHistorySweepAt = null;
  let lastRunEvidenceSweepAt = null;

  const tick = () => {
    if (sweeping) return inFlight;
    sweeping = true;
    inFlight = runSweep();
    return inFlight;
  };

  const runSweep = async () => {
    try {
      if (storageReady() !== true) return;
      const platform = getPlatformConfig() || {};
      const { retentionDays, maxChatsPerUser, temporaryRetentionHours } =
        chatRetentionSettings(platform);
      // Turning the chat history off must not delete what is already kept: an
      // admin flipping the switch is disabling a feature, not asking for a
      // purge. The history rules only run while the history is on.
      //
      // This is the same predicate the history endpoints use, deliberately.
      // Gating on `chats.enabled` alone read as "chats are on", but the switch
      // an admin actually sees is the `chatPersistence` feature — and it does
      // not touch `chats.enabled`. Turning the feature off therefore stopped
      // writes while leaving this sweep running: no chat's `lastMessageAt`
      // could advance again, so every stored chat was guaranteed to cross the
      // cutoff, and the REST surface was already 503 so nobody could export or
      // delete one first. Ninety days later the sweep deleted all of them.
      //
      // Temporary chats are swept either way: they are what every chat is
      // while the history is off, and nobody asked to keep them.
      const historyDue =
        isChatHistoryConfigured(getFeatures() || {}, platform, storageReady) &&
        (lastHistorySweepAt === null || now() - lastHistorySweepAt >= historyIntervalMs);
      if (historyDue) lastHistorySweepAt = now();
      // Evidence of runs without a chat is no history: its daily sweep runs
      // whether or not the history is on.
      const runEvidenceDue =
        lastRunEvidenceSweepAt === null || now() - lastRunEvidenceSweepAt >= historyIntervalMs;
      if (runEvidenceDue) lastRunEvidenceSweepAt = now();
      // Groups can change the periods of their members; resolved once per owner.
      const policyFor = await ownerSweepPolicy(platform, {
        history: historyDue,
        getOwnerRetention
      });
      await sweepChats({
        repository: repository || getChatRepository(),
        retentionDays: historyDue ? retentionDays : 0,
        maxChatsPerUser: historyDue ? maxChatsPerUser : 0,
        temporaryRetentionHours,
        originalRetentionDays: historyDue ? chatFileSettings(platform).originalRetentionDays : 0,
        runEvidenceRetentionDays: runEvidenceDue ? retentionDays : 0,
        policyFor,
        originalRetentionDaysFor:
          policyFor && historyDue ? ownerId => policyFor(ownerId).originalRetentionDays : null,
        now
      });
    } catch (error) {
      logger.error('Chat retention sweep failed', {
        component: COMPONENT,
        error: error.message
      });
    } finally {
      sweeping = false;
    }
  };

  sweepTimer = setInterval(tick, intervalMs);
  if (typeof sweepTimer.unref === 'function') sweepTimer.unref();
  void tick();
  return stopChatRetentionSweep;
}

/**
 * Stop the sweep. A sweep already in flight runs to completion; the returned
 * promise resolves once it has (it never rejects: a failed sweep is logged).
 * Awaiting it guarantees that a sweep started next is not skipped by the
 * re-entrancy guard of one still running.
 *
 * @returns {Promise<void>}
 */
export function stopChatRetentionSweep() {
  if (sweepTimer) clearInterval(sweepTimer);
  sweepTimer = null;
  return inFlight ?? Promise.resolve();
}
