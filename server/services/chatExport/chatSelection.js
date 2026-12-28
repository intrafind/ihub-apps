// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Which chats an export holds, whose they are, and how large their files are.
 *
 * Every stored chat counts, also temporary chats and the chats of sub-agents: an export is the
 * record of what people wrote, not the list a person sees.
 *
 * @module services/chatExport/chatSelection
 */
import { GUEST_OWNER_PREFIX } from '../chat/chatOwner.js';
import { CHATS_NAMESPACE } from '../chat/ChatRepository.js';
import { CHAT_FILES_NAMESPACE } from '../chatFiles/ChatFileRepository.js';
import { ARTIFACTS_NAMESPACE } from '../artifacts/ArtifactRepository.js';
import { AGENT_IDENTITY_PREFIX } from '../agents/agentIdentity.js';
import { resolvePrincipal } from '../loop/runIdentity.js';
import { walkDocuments } from '../../storage/walk.js';

const pseudonymOf = async id => (await resolvePrincipal({ id }, { mode: 'pseudonymized' })).id;

/** Whether a chat saw something between `from` and `to` (`YYYY-MM-DD`, both days included, UTC). */
export function isInPeriod(chat, { from, to }) {
  const first = String(chat.createdAt || '').slice(0, 10);
  const last = String(chat.lastMessageAt || chat.createdAt || '').slice(0, 10);
  // A chat without a time is never left out unnoticed.
  if (!first) return true;
  return (!from || last >= from) && (!to || first <= to);
}

/**
 * The chats of an export in a fixed order, so a job that goes on knows where it was.
 *
 * @param {Object} documents - The document store
 * @param {{scope: 'all'|'person', userId?: string, from?: string, to?: string}} what
 * @returns {Promise<Array<{id: string, ownerId: string|null, messages: number}>>}
 */
export async function selectChats(documents, what) {
  // A person's chats can be filed under the id and, after a change of the setting, under the
  // pseudonym.
  const owners =
    what.scope === 'person' ? [what.userId, await pseudonymOf(what.userId)] : [undefined];
  const chats = new Map();
  for (const ownerId of owners) {
    const options = { includeData: true, ...(ownerId === undefined ? {} : { ownerId }) };
    for await (const { key, data } of walkDocuments(documents, CHATS_NAMESPACE, options)) {
      if (!data || !isInPeriod(data, what)) continue;
      chats.set(key, { id: key, ownerId: data.ownerId ?? null, messages: data.messageCount || 0 });
    }
  }
  return [...chats.values()].sort((a, b) => (a.id < b.id ? -1 : 1));
}

/** Bytes the files of these chats take. */
export async function fileBytesOf(documents, chats) {
  const wanted = new Set(chats.map(({ id }) => id));
  let bytes = 0;
  for (const namespace of [CHAT_FILES_NAMESPACE, ARTIFACTS_NAMESPACE]) {
    const options = { prefix: 'chat__', includeData: true };
    for await (const { key, data } of walkDocuments(documents, namespace, options)) {
      if (wanted.has(key.split('__')[1])) bytes += Number(data?.bytes) || 0;
    }
  }
  return bytes;
}

/** Somebody without an account any more, a guest or an agent: what the id says about them. */
function strangerOf(id) {
  if (id?.startsWith(GUEST_OWNER_PREFIX)) return { id, kind: 'guest' };
  if (id?.startsWith(AGENT_IDENTITY_PREFIX)) return { id, kind: 'agent' };
  return { id, kind: 'unknown' };
}

/**
 * Who the owners of chats are. An owner without a name is a guest, an agent, or a person whose
 * account is gone.
 *
 * @param {Object<string, Object>} users - The stored users
 * @returns {Promise<(ownerId: string|null) => Object>}
 */
export async function personLookup(users) {
  const known = new Map();
  for (const [id, { name, username, email }] of Object.entries(users || {})) {
    const person = {
      id,
      kind: 'person',
      ...(name || username ? { name: name || username } : {}),
      ...(username ? { username } : {}),
      ...(email ? { email } : {})
    };
    known.set(id, person);
    known.set(await pseudonymOf(id), person);
  }
  return ownerId => known.get(ownerId) || strangerOf(ownerId);
}
