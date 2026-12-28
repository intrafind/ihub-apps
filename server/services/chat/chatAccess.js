// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Chat access — who may read or write a persisted chat.
 *
 * The shape mirrors `services/loop/runAccess.authorizeLedgerRun` with two
 * deliberate differences:
 *
 *  - **404 for both unknown and not-yours.** Chat ids are client-minted and
 *    enumerable, so answering 403 for someone else's chat and 404 for a
 *    nonexistent one turns the endpoint into an existence oracle.
 *  - **An absent chat is authorized.** A chat that has not been stored yet is
 *    not somebody else's chat; the caller is about to create it. Returning
 *    404 here would make the first turn of every new chat fail.
 *
 * The caller is resolved in the identity mode recorded *on the chat*, not the
 * mode configured right now. An admin switching `platform.runLog.identityMode`
 * would otherwise orphan every chat written before the switch.
 *
 * **Governance reads, an admin does not.** A member of the governance group reads
 * the chats of a person they opened an access to, with a reason
 * (`services/governance/governanceAccess.js`). Membership without an access, and
 * admin rights, open nothing here.
 *
 * **That bypass is read-only.** The decision it returns used to be a
 * single verb-less boolean, and every write path authorizes through the same
 * call. That meant an admin (who had the bypass then) holding a chat id from a support ticket or a
 * shared link could append a turn to someone else's conversation (stored with
 * no record of who actually sent it), rename it, or delete it and cascade its
 * ledger, with no audit entry anywhere. Callers now declare their intent and
 * a write by a non-owner is refused like any other.
 *
 * **Such a read leaves an audit entry** (`run/adminReadAudit.js`) when it rests on
 * the bypass alone, written here so that no route can forget it. A caller that only
 * asks, and hands out nothing of the chat, says `audit: false`.
 *
 * @module services/chat/chatAccess
 */
import { isAnonymousUser } from '../loop/runIdentity.js';
import { resolveChatOwner } from './chatOwner.js';
import { getChatRepository, isPersistableChatId } from './ChatRepository.js';
import { auditAdminRead } from '../run/adminReadAudit.js';
import { governanceAccessFor } from '../governance/governanceAccess.js';

/**
 * Whether `user` may use the user project a chat lives in. Loaded lazily: the
 * project modules import the chat repository for their own cascade.
 *
 * Only a user project opens its chats to its members, and only while the
 * `userProjects` feature is on: an admin project is configuration linked to
 * apps, never a container that shares transcripts, and switching the feature
 * off revokes the member reads with it (the saved association stays).
 */
async function isProjectMember(projectId, user) {
  try {
    const [
      { getProjectRepository },
      { callerContext, permissionsFor },
      { isUserProjectsConfigured },
      { default: configCache }
    ] = await Promise.all([
      import('../projects/ProjectRepository.js'),
      import('../../middleware/projectAccess.js'),
      import('../projects/projectSettings.js'),
      import('../../configCache.js')
    ]);
    if (!isUserProjectsConfigured(configCache.getFeatures())) return false;
    const project = await getProjectRepository().get(projectId);
    if (!project || project.ownership !== 'user') return false;
    // Taking a project from the catalog opens its documents, not the
    // members' transcripts (`readsAllChats`).
    const permissions = permissionsFor(project, user, callerContext(user));
    return permissions.canUse === true && permissions.readsAllChats === true;
  } catch {
    return false;
  }
}

/** Whether `user` reads `chat` as a member of the user project it lives in. */
async function isReadableInProject(chat, user) {
  return (
    chat.temporary !== true &&
    // The chat of someone who took the project from the catalog is theirs alone,
    // inside the project or not: the members never read it.
    chat.projectPrivate !== true &&
    Boolean(chat.projectId) &&
    (await isProjectMember(chat.projectId, user))
  );
}

/**
 * Whether `user` may read a chat of an agent's own identity: the chat is one
 * of the identity's (its owner is `agent:<agentId>` in the chat's identity
 * mode) and the agent names the user in its `chatAccess`, as it reads now.
 * Loaded lazily, like the project check.
 */
async function isGrantedIdentityChat(chat, user) {
  if (!chat.agent || typeof chat.appId !== 'string' || !chat.appId) return false;
  try {
    const [{ getAgentRepository }, { hasOwnIdentity, identityIdOf, isGrantedChatAccess }] =
      await Promise.all([
        import('../agents/AgentRepository.js'),
        import('../agents/agentIdentity.js')
      ]);
    const owner = await resolveChatOwner(
      { id: identityIdOf(chat.appId) },
      { mode: chat.identityMode || 'default' }
    );
    if (owner?.id !== chat.ownerId) return false;
    const repository = getAgentRepository();
    if (!repository.isAvailable()) return false;
    const agent = await repository.get(chat.appId);
    return hasOwnIdentity(agent) && isGrantedChatAccess(agent, user);
  } catch {
    return false;
  }
}

/**
 * Decide whether `user` may act on chat `chatId`.
 *
 * A storage failure is not caught: an authorization decision that cannot read
 * the owner must fail closed, and a rejection surfaces as a 500 rather than
 * as access granted.
 *
 * @param {string} chatId - Chat id from the request.
 * @param {Object} user - `req.user`, possibly undefined for an anonymous
 *   caller when `anonymousAuth.enabled`.
 * @param {Object} [options]
 * @param {import('./ChatRepository.js').ChatRepository} [options.repository] -
 *   Repository to read through; defaults to the process-wide one.
 * @param {'read'|'write'} [options.intent='read'] - What the caller is about to
 *   do. The governance bypass applies to `read` only; a member acting on a chat
 *   they do not own is refused a `write` exactly as any other non-owner is.
 * @param {boolean} [options.audit=true] - `false` for a caller that hands out nothing of
 *   the chat (another check, a status): a governance read then leaves no audit entry.
 * @returns {Promise<{ok: true, chat: Object|null, viaGovernance?: boolean, viaProject?: boolean,
 *   viaAgentAccess?: boolean}|{ok: false, status: 404}>}
 *   `chat` is null when nothing is stored for this id — storage is down, the
 *   id is not storable, or the chat is new. `viaGovernance` marks a decision
 *   that rests on the bypass rather than on ownership, so a caller can skip
 *   the side effects that belong to the owner reading their own chat.
 */
export async function authorizeChat(
  chatId,
  user,
  { repository = getChatRepository(), intent = 'read', audit = true } = {}
) {
  // An id the store cannot key (a headless `agent:<runId>:<hex>` chat) has no
  // stored document by construction, so there is nothing to own.
  if (!repository || !isPersistableChatId(chatId)) return { ok: true, chat: null };

  const chat = await repository.getChat(chatId);
  if (!chat) return { ok: true, chat: null };

  // Ownership first: a governance member reading their own chat is its owner reading it,
  // with the owner's side effects (the unseen badge clears). The bypass only
  // marks a read that rests on it. An anonymous caller owns the chats of its
  // guest identity, and nothing at all without one.
  const me = await resolveChatOwner(user, { mode: chat.identityMode || 'default' });
  if (me && me.id === chat.ownerId) return { ok: true, chat };
  if (isAnonymousUser(user)) return { ok: false, status: 404 };
  // A chat of an agent's own identity is readable by the users its admin named
  // in the agent's chat access (`viaAgentAccess`). Never a write: the chat
  // speaks for the identity, not for them. Before the governance bypass: someone
  // named there reads it as a reader, who may answer and stop its runs.
  if (intent === 'read' && (await isGrantedIdentityChat(chat, user))) {
    return { ok: true, chat, viaAgentAccess: true };
  }
  // A chat inside a project is readable by the project's members (#1036,
  // spec 1 §6.4): the project page lists them, and a member opens another's
  // chat read-only. Never a write, and never the live stream: `viaProject`
  // lets the stream routes keep the member at the transcript.
  // A temporary chat is nobody's but its owner's, inside a project or not, and so
  // is a private chat (`projectPrivate`) of someone who took the project from the catalog.
  if (intent === 'read' && (await isReadableInProject(chat, user))) {
    return { ok: true, chat, viaProject: true };
  }
  // Someone of the governance group may read what an open access of theirs covers, never
  // write: a write gets the same 404 as anyone else, and so does a read without an access.
  const access =
    intent === 'read' ? await governanceAccessFor(user, { ownerId: chat.ownerId, chat }) : null;
  if (access) {
    if (audit) {
      await auditAdminRead({ user, resource: 'chat', resourceId: chatId, accessId: access.id });
    }
    return { ok: true, chat, viaGovernance: true };
  }
  return { ok: false, status: 404 };
}
