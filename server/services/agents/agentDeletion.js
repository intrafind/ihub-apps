// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Delete an agent with everything that is its own: its chats (when the caller
 * hands over how a chat is deleted), the index of its chats, its memory, its
 * lessons, its versions and the agent itself.
 *
 * The chats go first and the agent last: a delete that fails half-way leaves
 * an agent that can be deleted again, never chats or a memory nothing points
 * at.
 *
 * @module services/agents/agentDeletion
 */
import logger from '../../utils/logger.js';
import { getAgentRepository } from './AgentRepository.js';
import { getAgentChatIndex } from './agentChats.js';
import { getAgentMemoryStore } from './agentMemory.js';
import { getAgentChatTextIndex } from './chatSearch.js';
import { getAgentUserSettingsStore } from './agentUserSettings.js';
import { getAgentLessonStore, withAgentLearningLock } from './agentLessons.js';

const COMPONENT = 'AgentDeletion';

/**
 * What goes with an agent when it is deleted, for the delete dialog.
 *
 * @param {Object} agent - The stored agent.
 * @param {Object} [stores]
 * @param {string|string[]|null} [stores.chatOwnerId] - Count only the chats of this chat owner: those
 *   that go with the agent. Chats of the people it is shared with stay theirs.
 * @returns {Promise<{chats: number, scheduledRuns: number, memory: number, tasks: number}>}
 */
export async function countAgentData(agent, { index, memoryStore, chatOwnerId } = {}) {
  const ownerIds =
    chatOwnerId === undefined
      ? undefined
      : (Array.isArray(chatOwnerId) ? chatOwnerId : [chatOwnerId]).map(id => String(id ?? ''));
  const [all, memory, tasks] = await Promise.all([
    (index || getAgentChatIndex()).list(agent.id, ownerIds ? { ownerIds } : {}).catch(() => []),
    (memoryStore || getAgentMemoryStore()).get(agent.id).catch(() => null),
    import('../scheduler/tasks/taskService.js')
      .then(service => service.countTasksOfAgent(agent.id))
      .catch(() => 0)
  ]);
  const entries = chatOwnerId === undefined ? all : all.filter(ownerMatcher(chatOwnerId));
  return {
    chats: entries.filter(entry => entry.kind !== 'scheduled').length,
    scheduledRuns: entries.filter(entry => entry.kind === 'scheduled').length,
    memory: memory?.body ? 1 : 0,
    // Scheduled tasks that run as the agent: detached and paused with it.
    tasks
  };
}

/**
 * Delete one chat of an agent with its runs, as `DELETE /api/chats/{chatId}` does.
 *
 * @param {Object} repository - The chat repository.
 * @param {string} chatId
 * @returns {Promise<void>}
 */
export async function deleteAgentChat(repository, chatId) {
  const [{ stopChatJob }, { deleteChatWithCascade }, { default: runLog }, workflowState] =
    await Promise.all([
      import('../chat/chatTurnJob.js'),
      import('../chat/chatDeletion.js'),
      import('../loop/RunLog.js'),
      import('../workflow/WorkflowStateRepository.js')
    ]);
  await stopChatJob(chatId, { code: 'CHAT_DELETED' });
  await deleteChatWithCascade(repository, chatId, {
    deleteRun: runId => runLog.deleteRun(runId),
    removeWorkflowState: runId => workflowState.getWorkflowStateRepository().remove(runId),
    component: 'AgentDeletion'
  });
}

/**
 * Whether an index entry is filed under one of the chat owner ids: one id, or
 * the ids of one person in every identity mode (`agentResolution.chatOwnerIdsOf`).
 *
 * @param {string|string[]|null} chatOwnerId
 * @returns {(entry: Object) => boolean}
 */
function ownerMatcher(chatOwnerId) {
  const ids = new Set(
    (Array.isArray(chatOwnerId) ? chatOwnerId : [chatOwnerId]).map(id => String(id ?? ''))
  );
  return entry => ids.has(String(entry.ownerId ?? ''));
}

/**
 * Remove one person from an agent that stays: the index entries and the texts
 * of their chats with it. The chats themselves are theirs and are left alone.
 *
 * @param {string} agentId
 * @param {string[]} ownerIds - The person's chat owner ids, in every identity mode.
 * @returns {Promise<number>} How many entries were removed.
 */
export async function removePersonFromAgent(agentId, ownerIds) {
  const index = getAgentChatIndex();
  const texts = getAgentChatTextIndex();
  let removed = 0;
  const entries = await index.list(agentId, { ownerIds, complete: true });
  // Also the text of a chat whose index entry is already gone (a chat delete
  // removes the entry first and may fail on the text).
  const textChatIds = await texts.listChatIdsOf(agentId, { ownerIds });
  for (const chatId of new Set([...entries.map(entry => entry.chatId), ...textChatIds])) {
    await texts.remove(agentId, chatId);
    if (await index.remove(agentId, chatId)) removed += 1;
  }
  // Copies keyed by the person whose entry is already gone.
  await index.removeOfPersons(agentId, ownerIds);
  return removed;
}

/**
 * Delete an agent and what is its own.
 *
 * @param {Object} agent - The stored agent.
 * @param {Object} [options]
 * @param {((chatId: string) => Promise<unknown>)|null} [options.deleteChat] - Deletes one chat
 *   with its cascade. Null leaves the chats to the caller (the deletion of a user removes
 *   all of the user's chats in a step of its own).
 * @param {string|string[]|null} [options.chatOwnerId] - Delete only the chats of this chat owner (the
 *   agent's owner). The chats of people the agent was shared with stay in their chat
 *   history; only their index entries and their memory of the agent go.
 * @param {Object} [options.repository]
 * @param {Object} [options.index]
 * @param {Object} [options.memoryStore]
 * @param {Object} [options.textIndex]
 * @returns {Promise<{deleted: boolean, chats: number}>}
 */
export async function deleteAgentWithData(
  agent,
  { deleteChat = null, chatOwnerId, repository, index, memoryStore, textIndex } = {}
) {
  const ownChat = chatOwnerId === undefined ? () => true : ownerMatcher(chatOwnerId);
  const chatIndex = index || getAgentChatIndex();
  let chats = 0;
  // Tasks that ran as the agent are detached and paused first, so none goes on
  // silently with its app. A failure stops the deletion while the agent still
  // exists, so deleting it again finishes the cleanup.
  const tasks = await import('../scheduler/tasks/taskService.js').then(service =>
    service.detachAgentFromTasks(agent.id)
  );
  // A list stops at its scan limit; it is read again until no entry is left,
  // so no chat of the agent is orphaned.
  for (let entries = await chatIndex.list(agent.id); entries.length > 0;) {
    if ((await deleteEntries(entries)) === 0) break;
    entries = await chatIndex.list(agent.id);
  }
  // What is left of the index under the agent: entries of other people's chats
  // that stay in their history, copies keyed by person without an entry, and
  // the note that the copy is complete. A failure stops the deletion while the
  // agent still exists, so deleting it again finishes the cleanup.
  if (typeof chatIndex.removeAgent === 'function') await chatIndex.removeAgent(agent.id);
  await (textIndex || getAgentChatTextIndex()).removeAgent(agent.id);
  await (memoryStore || getAgentMemoryStore()).remove(agent.id);
  // What the learning job found goes with the agent.
  await getAgentLessonStore().removeAgent(agent.id);
  // What people set on a provided agent for themselves goes with it.
  await getAgentUserSettingsStore()
    .removeAgent(agent.id)
    .catch(error =>
      logger.error('The settings of a deleted agent were not removed', {
        component: COMPONENT,
        agentId: agent.id,
        error: error.message
      })
    );
  const deleted = await (repository || getAgentRepository()).delete(agent.id);
  // A learning pass that was waiting for its model writes under this lease
  // only while the agent exists: once the record is gone, this sweep removes
  // what such a pass wrote before, and nothing comes back after it.
  // The pass holds that lease only for its writes; a minute covers a slow store.
  await withAgentLearningLock(
    'lessons',
    agent.id,
    () => getAgentLessonStore().removeAgent(agent.id),
    {
      waitMs: 60_000
    }
  ).catch(error =>
    logger.error('The lessons of a deleted agent were not removed', {
      component: COMPONENT,
      agentId: agent.id,
      error: error.message
    })
  );
  return { deleted: Boolean(deleted), chats, tasks };

  async function deleteEntries(entries) {
    let removed = 0;
    for (const entry of entries) {
      if (deleteChat && ownChat(entry)) {
        try {
          await deleteChat(entry.chatId);
          chats += 1;
        } catch (error) {
          logger.error('A chat of a deleted agent was not removed', {
            component: COMPONENT,
            agentId: agent.id,
            chatId: entry.chatId,
            error: error.message
          });
          throw error;
        }
      }
      if (await chatIndex.remove(agent.id, entry.chatId)) removed += 1;
    }
    return removed;
  }
}
