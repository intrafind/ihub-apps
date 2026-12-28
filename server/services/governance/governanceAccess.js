// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The accesses of the members of Governance: whose chats a member may read, why, for which
 * period and until when (`docs/governance.md`).
 *
 * Membership alone opens nothing. A member names a person and a reason first, and then reads
 * what that person wrote until the access ends. Every check that lets a member read
 * something of another person asks {@link governanceAccessFor}.
 *
 * One document per access, filed under the member. It is deleted when the access is over; the
 * audit log keeps who opened it and why.
 *
 * @module services/governance/governanceAccess
 */
import { randomUUID } from 'node:crypto';
import { getStorage, readFacet } from '../../storage/bootstrap.js';
import { RUNTIME_NAMESPACES } from '../../storage/namespaces.js';
import { walkDocuments } from '../../storage/walk.js';
import { isGovernance } from '../../utils/authorization.js';
import { getChatRepository } from '../chat/ChatRepository.js';
import { isInPeriod } from '../chat/chatPeriod.js';

const NAMESPACE = RUNTIME_NAMESPACES.governanceAccesses;
const ID = /^gac_[0-9a-f]{32}$/;

const documentsNow = () => readFacet(getStorage(), 'documents');

/** Whether an access still counts. */
export const isOpen = ({ expiresAt }, now = Date.now()) => Date.parse(expiresAt) > now;

/** The id of a new access. */
export const newAccessId = () => `gac_${randomUUID().replaceAll('-', '')}`;

/** The stored accesses. */
export const governanceAccesses = {
  isAvailable: () => Boolean(documentsNow()),

  /**
   * @param {string} memberId
   * @param {Object} record - `id`, `memberName`, `userId`, `personName`, `ownerIds` (every id the person's chats and
   *   runs are filed under), `reason`, `from`, `to`, `expiresAt`
   */
  async create(memberId, record) {
    const data = { ...record, memberId, createdAt: new Date().toISOString() };
    await documentsNow().put(NAMESPACE, record.id, data, { ownerId: memberId, etag: null });
    return data;
  },

  /** @returns {Promise<Object|null>} Also null for an id that cannot be one. */
  async get(id) {
    return ID.test(id) ? ((await documentsNow().get(NAMESPACE, id))?.data ?? null) : null;
  },

  /** The stored accesses, of one member or of all, the newest first. */
  async list(memberId) {
    const records = [];
    const options = { includeData: true, ...(memberId ? { ownerId: memberId } : {}) };
    for await (const { data } of walkDocuments(documentsNow(), NAMESPACE, options)) {
      if (data) records.push(data);
    }
    return records.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  },

  async remove(id) {
    if (ID.test(id)) await documentsNow().delete(NAMESPACE, id);
  }
};

/**
 * The open access that lets a member of Governance read something of another person, or null.
 *
 * Fails closed: without storage, without an owner, or when nobody can tell whether the thing
 * lies in the period of the access.
 *
 * @param {Object} user - `req.user`
 * @param {Object} thing
 * @param {string|null} thing.ownerId - Whose it is, as it is stored
 * @param {Object} [thing.chat] - The chat, when it is one
 * @param {string|null} [thing.chatId] - The chat it belongs to: its times count for the period
 * @param {string|null} [thing.at] - When it was made, for a thing without a stored chat
 * @returns {Promise<Object|null>}
 */
export async function governanceAccessFor(
  user,
  { ownerId, chat = null, chatId = null, at = null }
) {
  if (!isGovernance(user) || !ownerId || !governanceAccesses.isAvailable()) return null;
  const accesses = (await governanceAccesses.list(String(user.id))).filter(
    access => isOpen(access) && access.ownerIds.includes(ownerId)
  );
  if (accesses.length === 0) return null;
  const always = accesses.find(({ from, to }) => !from && !to);
  if (always) return always;
  const stored = chat || (chatId ? await getChatRepository()?.getChat(chatId) : null);
  const made = new Date(at ?? NaN);
  const times = stored || (Number.isNaN(made.getTime()) ? {} : { createdAt: made.toISOString() });
  if (!times.createdAt) return null;
  return accesses.find(access => isInPeriod(times, access)) ?? null;
}
