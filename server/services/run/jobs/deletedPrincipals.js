// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * When a principal was deleted: the record a claim checks so that a job
 * queued for a user before the user was deleted never runs.
 *
 * One document per principal in `deleted-principals`, `{ principalId,
 * deletedAt }`, keyed by a hash of the id (ids of external users are not
 * always safe keys) and filed under nobody. Only a job created **before**
 * `deletedAt` is refused: a user who is deleted and comes back under the same
 * external id (identity providers keep ids stable) works again, and a second
 * deletion moves the time forward.
 *
 * The record keeps the id of a deleted user on purpose; that is what it is
 * for (`docs/pii-data-handling.md`).
 *
 * @module services/run/jobs/deletedPrincipals
 */
import { createHash } from 'node:crypto';
import { RUNTIME_NAMESPACES } from '../../../storage/namespaces.js';
import { getStorage } from '../../../storage/bootstrap.js';

/** Where the records live. */
export const DELETED_PRINCIPALS_NAMESPACE = RUNTIME_NAMESPACES.deletedPrincipals;

/** The key of a principal's record. */
export function deletedPrincipalKey(principalId) {
  return `dp_${createHash('sha256').update(String(principalId)).digest('hex').slice(0, 40)}`;
}

function documentsOf(documents) {
  const store = documents || getStorage()?.documents;
  if (!store) throw new Error('The deleted-principal records need the storage provider');
  return store;
}

/**
 * Record that a principal was deleted now (or at `deletedAt`). A later time
 * replaces an earlier one; an earlier one never replaces a later one.
 *
 * @param {string|null|undefined} principalId - Refused unless a non-empty string
 * @param {Object} [options]
 * @param {string|Date} [options.deletedAt] - Default: now
 * @param {Object} [options.documents] - Default: the process-wide document facet
 * @returns {Promise<{principalId: string, deletedAt: string}>}
 */
export async function recordDeletedPrincipal(principalId, { deletedAt, documents } = {}) {
  if (typeof principalId !== 'string' || !principalId) {
    throw new TypeError('A deleted principal needs an id');
  }
  const store = documentsOf(documents);
  const at = new Date(deletedAt ?? Date.now()).toISOString();
  const key = deletedPrincipalKey(principalId);
  const existing = (await store.get(DELETED_PRINCIPALS_NAMESPACE, key))?.data;
  if (existing?.principalId === principalId && Date.parse(existing.deletedAt) >= Date.parse(at)) {
    return { principalId, deletedAt: existing.deletedAt };
  }
  // A plain write: the record only ever moves forward, and two deletions of
  // one user in the same moment write the same thing.
  await store.put(DELETED_PRINCIPALS_NAMESPACE, key, { v: 1, principalId, deletedAt: at });
  return { principalId, deletedAt: at };
}

/**
 * When a principal was deleted, or null.
 *
 * @param {string|null|undefined} principalId - Null for anything but a non-empty string
 * @param {Object} [options]
 * @param {Object} [options.documents]
 * @returns {Promise<string|null>} ISO time
 */
export async function deletedAtOf(principalId, { documents } = {}) {
  if (typeof principalId !== 'string' || !principalId) return null;
  const doc = await documentsOf(documents).get(
    DELETED_PRINCIPALS_NAMESPACE,
    deletedPrincipalKey(principalId)
  );
  const record = doc?.data;
  if (!record || record.principalId !== principalId) return null;
  return Number.isFinite(Date.parse(record.deletedAt)) ? record.deletedAt : null;
}

/**
 * Whether a job (or an event) created at `createdAt` is refused because one
 * of the ids it runs as was deleted after it was created.
 *
 * @param {string[]} principalIds - The ids the job runs and is filed under
 * @param {string} createdAt - ISO time the job was created
 * @param {Object} [options]
 * @param {Object} [options.documents]
 * @returns {Promise<{refused: boolean, deletedAt?: string}>}
 */
export async function deletedSince(principalIds, createdAt, { documents } = {}) {
  const created = Date.parse(createdAt);
  for (const principalId of new Set(principalIds.filter(Boolean))) {
    const deletedAt = await deletedAtOf(principalId, { documents });
    // A job without a readable creation time is older than any deletion.
    if (deletedAt && (!Number.isFinite(created) || created < Date.parse(deletedAt))) {
      return { refused: true, deletedAt };
    }
  }
  return { refused: false };
}
