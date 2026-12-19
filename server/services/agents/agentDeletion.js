// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Delete an agent with everything that is its own: its chats (when the caller
 * hands over how a chat is deleted), the index of its chats, its memory, its
 * versions and the agent itself.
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

const COMPONENT = 'AgentDeletion';

/**
 * What goes with an agent when it is deleted, for the delete dialog.
 *
 * @param {Object} agent - The stored agent.
 * @param {Object} [stores]
 * @returns {Promise<{chats: number, scheduledRuns: number, memory: number}>}
 */
export async function countAgentData(agent, { index, memoryStore } = {}) {
  const [entries, memory] = await Promise.all([
    (index || getAgentChatIndex()).list(agent.id).catch(() => []),
    (memoryStore || getAgentMemoryStore()).get(agent.id).catch(() => null)
  ]);
  return {
    chats: entries.filter(entry => entry.kind !== 'scheduled').length,
    scheduledRuns: entries.filter(entry => entry.kind === 'scheduled').length,
    memory: memory?.body ? 1 : 0
  };
}

/**
 * Delete an agent and what is its own.
 *
 * @param {Object} agent - The stored agent.
 * @param {Object} [options]
 * @param {((chatId: string) => Promise<unknown>)|null} [options.deleteChat] - Deletes one chat
 *   with its cascade. Null leaves the chats to the caller (the deletion of a user removes
 *   all of the user's chats in a step of its own).
 * @param {Object} [options.repository]
 * @param {Object} [options.index]
 * @param {Object} [options.memoryStore]
 * @param {Object} [options.textIndex]
 * @returns {Promise<{deleted: boolean, chats: number}>}
 */
export async function deleteAgentWithData(
  agent,
  { deleteChat = null, repository, index, memoryStore, textIndex } = {}
) {
  const chatIndex = index || getAgentChatIndex();
  let chats = 0;
  // A list stops at its scan limit; it is read again until no entry is left,
  // so no chat of the agent is orphaned.
  for (let entries = await chatIndex.list(agent.id); entries.length > 0;) {
    if ((await deleteEntries(entries)) === 0) break;
    entries = await chatIndex.list(agent.id);
  }
  await (textIndex || getAgentChatTextIndex()).removeAgent(agent.id);
  await (memoryStore || getAgentMemoryStore()).remove(agent.id);
  const deleted = await (repository || getAgentRepository()).delete(agent.id);
  return { deleted: Boolean(deleted), chats };

  async function deleteEntries(entries) {
    let removed = 0;
    for (const entry of entries) {
      if (deleteChat) {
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
