// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Deleting a chat and everything the chat owns.
 *
 * A chat document is not the whole conversation. Each turn it recorded left a
 * run in the ledger — the prompt, the answer, the tool arguments, any spilled
 * payloads — and an `@mention` turn additionally left a workflow execution
 * whose state document carries the chat history it was launched with. The
 * confirmation the user answers says the conversation is "removed for good",
 * so all of it has to go, not just the two chat documents.
 *
 * Both callers that delete a chat — the DELETE route and the retention sweep —
 * go through here, because a cascade written twice is a cascade that grows a
 * third limb in one copy only.
 *
 * A chat's sub-agent chats (`kind: 'delegate'`, see `chatKinds.js`) go with it,
 * through the same cascade.
 *
 * @module services/chat/chatDeletion
 */
import logger from '../../utils/logger.js';
import { getChatShareRepository } from './ChatShareRepository.js';
import { getChatRunClaims } from './chatRunClaim.js';
import { getEventQueue } from '../run/events/EventQueue.js';
import { isDelegateChat } from './chatKinds.js';

/**
 * Run one cascade step without letting it strand the rest.
 *
 * Every step is best-effort on purpose: the chat itself is already gone by the
 * time these run, so a failure here is leftovers to sweep rather than an
 * outcome to report, and throwing would only invite a retry that can now
 * only 404.
 *
 * @param {() => Promise<unknown>} step - The cascade step.
 * @param {string} what - What is being removed, for the log line.
 * @param {{component: string, chatId: string, runId: string}} where - Log context.
 * @returns {Promise<void>}
 */
async function attempt(step, what, where) {
  try {
    await step();
  } catch (error) {
    logger.error(`Failed to cascade a chat delete into ${what}`, {
      ...where,
      error: error.message
    });
  }
}

/**
 * Delete a chat and cascade into the runs it recorded.
 *
 * @param {import('./ChatRepository.js').ChatRepository} repository - Chat repository.
 * @param {string} chatId - Chat to remove.
 * @param {Object} deps
 * @param {(runId: string) => Promise<unknown>} deps.deleteRun - Ledger cascade;
 *   the single entry point that removes a run's ledger file, its spill
 *   directory and its pending interactions.
 * @param {(runId: string) => Promise<unknown>} deps.removeWorkflowState -
 *   Workflow-state cascade. Kept as an explicit step here rather than
 *   registered as a `runLog.onDelete` hook: that hook fires for *every* run
 *   deletion, the ledger retention sweep included, and would then remove the
 *   state of a paused execution that workflow retention deliberately keeps
 *   longer than the ledger. Deleting the chat is the one event that really
 *   does mean the execution's content goes with it.
 * @param {(chatId: string) => Promise<unknown>} [deps.deleteShares] - Share
 *   cascade: the links that hand out a frozen copy of this chat, with their
 *   snapshots. A share outliving its chat would keep serving a transcript the
 *   owner was told is gone. Injectable for tests.
 * @param {(chatId: string) => Promise<unknown>} [deps.deleteClaims] - The chat's run claims
 *   (`chatRunClaim.js`), after the chat document.
 * @param {(chatId: string) => Promise<unknown>} [deps.deleteEvents] - The chat's events and
 *   their claims (`run/events/EventQueue.js`), after the chat document.
 * @param {string} deps.component - Log component of the caller.
 * @param {(chat: Object|null) => boolean} [deps.onlyIf] - Passed to
 *   `deleteChat`: judged under the chat's lock, and when it refuses nothing is
 *   removed or cascaded.
 * @returns {Promise<{deleted: boolean, runIds: string[]}>}
 */
export async function deleteChatWithCascade(
  repository,
  chatId,
  {
    deleteRun,
    removeWorkflowState,
    deleteShares = id => getChatShareRepository().deleteSharesForChat(id),
    deleteClaims = id => getChatRunClaims().deleteAll(id),
    deleteEvents = id => (getEventQueue().available ? getEventQueue().deleteChat(id) : null),
    component,
    onlyIf
  }
) {
  // The chat document is the only place a chat's runs are recorded, so it has
  // to be read before it is removed — `deleteChat` returns them for exactly
  // this reason.
  const {
    deleted,
    runIds,
    delegateChatIds = [],
    ownerId = null
  } = await repository.deleteChat(chatId, onlyIf ? { onlyIf } : {});
  // A guarded delete that found the chat changed removed nothing, so there is
  // nothing to cascade into either.
  if (!deleted && onlyIf) return { deleted, runIds };
  for (const runId of runIds) {
    const where = { component, chatId, runId };
    await attempt(() => deleteRun(runId), 'one of its runs', where);
    await attempt(() => removeWorkflowState(runId), 'the workflow state of one of its runs', where);
  }
  // Shares are keyed by chat id in their own index, so they do not need the
  // chat document and can go after it — and must, so a delete that fails
  // before this point leaves a re-deletable chat rather than orphaned links.
  await attempt(() => deleteShares(chatId), 'its shares', { component, chatId, runId: null });
  // The chat's run claims, after the chat document: a post that claimed in
  // between reads the chat again and removes its claim (`chatTurnJob.js`).
  await attempt(() => deleteClaims(chatId), 'its run claims', { component, chatId, runId: null });
  // Its background sub-agents stop: their reports have no chat to go to.
  await attempt(
    async () => (await import('../delegation/background.js')).stopBackgroundOfChat(chatId),
    'its background sub-agents',
    { component, chatId, runId: null }
  );
  // The events that waited for it (messages sent into an answer), each before its claim.
  await attempt(() => deleteEvents(chatId), 'its events', { component, chatId, runId: null });
  // The copy of the chat shared with an approval request of model routing.
  if (ownerId) {
    await attempt(
      async () =>
        (await import('../routing/RoutingReviewService.js'))
          .getRoutingReviewService()
          .forgetChat(ownerId, chatId),
      'the copy shared with its approval request',
      { component, chatId, runId: null }
    );
  }
  // The files translated in it. A chat filed under a pseudonym does not find them here:
  // they go when their time is over.
  if (ownerId) {
    await attempt(
      async () =>
        (await import('../translation/TranslationService.js'))
          .getTranslationService()
          .removeOfChat(ownerId, chatId),
      'the files translated in it',
      { component, chatId, runId: null }
    );
  }
  // The sub-agent chats the chat recorded, each through this cascade. Guarded
  // under the sub-agent chat's lock: only a sub-agent chat of this parent goes.
  const ofThisParent = chat => isDelegateChat(chat) && chat.parentChatId === chatId;
  for (const delegateChatId of delegateChatIds) {
    await attempt(
      () =>
        deleteChatWithCascade(repository, delegateChatId, {
          deleteRun,
          removeWorkflowState,
          deleteShares,
          deleteClaims,
          deleteEvents,
          component,
          onlyIf: ofThisParent
        }),
      'one of its sub-agent chats',
      { component, chatId, runId: null }
    );
  }
  return { deleted, runIds };
}

/** Most passes over an owner's chats; each pass removes what one listing can show. */
const MAX_OWNER_PASSES = 20;

/**
 * Every chat one listing can show for an owner, page by page.
 *
 * @param {import('./ChatRepository.js').ChatRepository} repository - Chat repository.
 * @param {string} ownerId - Owning principal id.
 * @returns {Promise<Object[]>}
 */
async function listOwnerChats(repository, ownerId) {
  const chats = [];
  let cursor = null;
  do {
    const page = await repository.listChats(ownerId, { limit: 100, cursor });
    chats.push(...page.items);
    cursor = page.nextCursor;
  } while (cursor);
  return chats;
}

/**
 * Delete every chat an owner has, through the same cascade as a single delete.
 *
 * What deleting a user needs. A listing shows an owner's chats only up to a
 * bound, so the owner is listed again until nothing is left; a pass that
 * removes nothing ends it, so a chat that refuses to go cannot loop forever.
 *
 * @param {import('./ChatRepository.js').ChatRepository} repository - Chat repository.
 * @param {string} ownerId - Owning principal id.
 * @param {Object} deps - As {@link deleteChatWithCascade}, plus:
 * @param {(chat: Object) => Promise<unknown>} [deps.stopChat] - Stops a chat that is
 *   still generating, so its next write cannot re-create what the cascade removed.
 * @returns {Promise<number>} How many chats were removed
 */
export async function deleteChatsOfOwner(repository, ownerId, { stopChat, ...deps }) {
  if (!repository.isAvailable() || !ownerId) return 0;

  let removed = 0;
  for (let pass = 0; pass < MAX_OWNER_PASSES; pass += 1) {
    const removedThisPass = await removeListedChats(repository, ownerId, stopChat, deps);
    removed += removedThisPass;
    if (removedThisPass === 0) break;
  }
  // What no listing shows: temporary chats, and sub-agent chats that no parent
  // took along (`listHiddenChats`).
  const listHidden = typeof repository.listHiddenChats === 'function';
  for (let pass = 0; listHidden && pass < MAX_OWNER_PASSES; pass += 1) {
    let removedThisPass = 0;
    for (const chat of await repository.listHiddenChats(ownerId)) {
      if (await removeOwnedChat(repository, chat, stopChat, deps)) removedThisPass += 1;
    }
    removed += removedThisPass;
    if (removedThisPass === 0) break;
  }
  return removed;
}

/**
 * Remove every chat one listing shows for an owner.
 *
 * @returns {Promise<number>} How many chats were removed
 */
async function removeListedChats(repository, ownerId, stopChat, deps) {
  let removed = 0;
  for (const chat of await listOwnerChats(repository, ownerId)) {
    if (await removeOwnedChat(repository, chat, stopChat, deps)) removed += 1;
  }
  return removed;
}

/**
 * Remove one chat of an owner, stopping it first when it is still generating.
 *
 * @returns {Promise<boolean>} Whether the chat was removed
 */
async function removeOwnedChat(repository, chat, stopChat, deps) {
  if (stopChat && (chat.status === 'running' || chat.activeRunId)) await stopChat(chat);
  const { deleted } = await deleteChatWithCascade(repository, chat.id, deps);
  return deleted;
}

export default deleteChatWithCascade;
