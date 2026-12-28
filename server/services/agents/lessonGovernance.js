// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * What a member of Governance may read of the lesson checks of a provided agent.
 *
 * A check says, for each run it answered again, why the lesson made the answer better or
 * worse: the grader's words about the run's request. Publishers see the verdicts only. A
 * member of Governance who also publishes agents sees a reason:
 *
 * - of a run of the agent's own identity, which belongs to no person (the runs a provided
 *   agent's check answers again);
 * - of a chat of a person, when an open access of theirs covers that person
 *   (`services/governance/governanceAccess.js`), as for the chat itself.
 *
 * Each such read is audited before the reason is shown (`chatLessonCheck`).
 *
 * @module services/agents/lessonGovernance
 */
import logger from '../../utils/logger.js';
import { isGovernance } from '../../utils/authorization.js';
import { chatIsTainted } from '../run/chatTaint.js';

const COMPONENT = 'LessonGovernance';

/**
 * The chats whose check reasons `user` may read in `lessons`, each read audited.
 *
 * Fails closed: a chat that cannot be read, has no open access, is tainted, or whose read
 * cannot be audited is left out, and its reason stays hidden.
 *
 * @param {Object} user - `req.user`
 * @param {Object} agent - The provided agent the lessons belong to
 * @param {Object[]} lessons - Stored lessons, with their `check`
 * @param {Object} [deps] - `chats`, `accessFor`, `audit`, `identityOwner` (tests)
 * @returns {Promise<Set<string>>}
 */
export async function governanceReasons(user, agent, lessons, deps = {}) {
  const readable = new Set();
  if (!isGovernance(user)) return readable;
  const chatIds = new Set();
  for (const lesson of lessons || []) {
    if (lesson?.check?.status !== 'done') continue;
    for (const entry of lesson.check.cases || []) {
      if (entry?.chatId && entry.reason) chatIds.add(entry.chatId);
    }
  }
  if (chatIds.size === 0) return readable;
  const chats = deps.chats || (await import('../chat/ChatRepository.js')).getChatRepository();
  const accessFor =
    deps.accessFor || (await import('../governance/governanceAccess.js')).governanceAccessFor;
  const audit = deps.audit || (await import('../run/adminReadAudit.js')).auditAdminRead;
  const identityOwner = deps.identityOwner || identityOwnerOf;
  for (const chatId of chatIds) {
    try {
      const chat = await chats.getChat(chatId);
      if (!chat || chatIsTainted(chat)) continue;
      if (chat.ownerId && chat.ownerId === (await identityOwner(agent, chat))) {
        // The agent's own run: no person's, read as an admin read of it.
        await audit({ user, resource: 'chatLessonCheck', resourceId: chatId, durable: true });
        readable.add(chatId);
        continue;
      }
      const access = await accessFor(user, { ownerId: chat.ownerId, chat });
      if (!access) continue;
      await audit({ user, resource: 'chatLessonCheck', resourceId: chatId, accessId: access.id });
      readable.add(chatId);
    } catch (error) {
      logger.warn('A check reason was not shown to a member of Governance', {
        component: COMPONENT,
        error: error?.code || error?.name || 'error'
      });
    }
  }
  return readable;
}

/** The chat owner id of the agent's own identity, in the identity mode of `chat`. */
async function identityOwnerOf(agent, chat) {
  const [{ resolveChatOwner }, { identityIdOf }] = await Promise.all([
    import('../chat/chatOwner.js'),
    import('./agentIdentity.js')
  ]);
  const owner = await resolveChatOwner(
    { id: identityIdOf(agent.id) },
    { mode: chat.identityMode || 'default' }
  );
  return owner?.id || null;
}
