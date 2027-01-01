// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The last day each user was active, kept apart from their account.
 *
 * On the users.json record (`lastActiveDate`), the first sign-in of everybody's
 * day rewrote the whole user file under one lock. Here it changes one of
 * {@link SHARD_COUNT} small documents, `{ days: { <userId>: 'YYYY-MM-DD' } }`,
 * and a reader of every user reads {@link SHARD_COUNT} documents, not one per
 * user. A day is on disk before the sign-in answers.
 *
 * The record keeps the day of its last other change (and what was there before
 * this store), so the last day of a user is the later of the two:
 * {@link laterDay}.
 *
 * @module services/userActivity
 */
import { createHash } from 'node:crypto';
import logger from '../utils/logger.js';
import { getStorage, readFacet } from '../storage/bootstrap.js';
import { RUNTIME_NAMESPACES } from '../storage/namespaces.js';

const COMPONENT = 'UserActivity';
const NAMESPACE = RUNTIME_NAMESPACES.userActivity;

/** Documents the users are spread over. Changing it would orphan the entries. */
const SHARD_COUNT = 64;

const SHARD_LOCK = { ttlMs: 15000, waitMs: 10000 };

const shardName = index => `s${String(index).padStart(2, '0')}`;

const shardOf = userId =>
  shardName(createHash('sha256').update(String(userId)).digest()[0] % SHARD_COUNT);

/** Days waiting for the next write of their shard in this process, by shard. */
const waiting = new Map();

/** Whom this process knows to be stored for `day` in `provider`. */
let known = { provider: null, day: null, ids: new Set() };

function facets() {
  const provider = getStorage();
  const documents = readFacet(provider, 'documents');
  const locks = readFacet(provider, 'locks');
  return documents && locks ? { provider, documents, locks } : null;
}

/**
 * Change the days of one shard under its lock.
 *
 * @param {{documents: Object, locks: Object}} store
 * @param {string} shard
 * @param {(days: Map<string, string>) => boolean} change - Returns whether to write
 * @returns {Promise<boolean>} Whether it was written
 */
function changeShard({ documents, locks }, shard, change) {
  return locks.withLock(
    `user-activity:${shard}`,
    async () => {
      const doc = await documents.get(NAMESPACE, shard);
      const days = new Map(Object.entries(doc?.data?.days || {}));
      if (!change(days)) return false;
      await documents.put(
        NAMESPACE,
        shard,
        { days: Object.fromEntries(days) },
        { etag: doc ? doc.etag : null }
      );
      return true;
    },
    SHARD_LOCK
  );
}

/**
 * The later of two days; either may be missing.
 *
 * @param {string|null|undefined} a - `YYYY-MM-DD`
 * @param {string|null|undefined} b - `YYYY-MM-DD`
 * @returns {string|undefined}
 */
export function laterDay(a, b) {
  if (!a || !b) return a || b || undefined;
  return b > a ? b : a;
}

/**
 * Store that a user was active on `day`. Everybody of a shard who arrives while
 * it is being written shares the next write.
 *
 * @param {string} userId
 * @param {string} day - `YYYY-MM-DD`
 * @returns {Promise<boolean>} False when it could not be stored; never throws
 */
export async function noteUserActivity(userId, day) {
  const store = facets();
  if (!store) return false;
  if (known.day !== day || known.provider !== store.provider) {
    known = { provider: store.provider, day, ids: new Set() };
  }
  const { ids } = known;
  if (ids.has(userId)) return true;

  const shard = shardOf(userId);
  let batch = waiting.get(shard);
  if (!batch) {
    batch = { days: new Map() };
    waiting.set(shard, batch);
    batch.written = changeShard(store, shard, days => {
      waiting.delete(shard);
      let changed = false;
      for (const [id, noted] of batch.days) {
        const next = laterDay(days.get(id), noted);
        if (next === days.get(id)) continue;
        days.set(id, next);
        changed = true;
      }
      return changed;
    }).finally(() => {
      // Still there when the lock or the read failed.
      if (waiting.get(shard) === batch) waiting.delete(shard);
    });
  }
  batch.days.set(userId, laterDay(batch.days.get(userId), day));
  try {
    await batch.written;
    ids.add(userId);
    return true;
  } catch (error) {
    logger.warn('Could not store the last active day of a user', {
      component: COMPONENT,
      error: error.message
    });
    return false;
  }
}

/**
 * The stored last active day of every user, without the days on their records.
 * A shard that cannot be read is logged and left out.
 *
 * @returns {Promise<Map<string, string>>} By user id
 */
export async function loadActivityDays() {
  const store = facets();
  if (!store) return new Map();
  const shards = await Promise.all(
    Array.from({ length: SHARD_COUNT }, async (_, index) => {
      try {
        return Object.entries(
          (await store.documents.get(NAMESPACE, shardName(index)))?.data?.days || {}
        );
      } catch (error) {
        logger.warn('Could not read the last active days of some users', {
          component: COMPONENT,
          error: error.message
        });
        return [];
      }
    })
  );
  return new Map(shards.flat());
}

/**
 * Forget a deleted user.
 *
 * @param {string} userId
 * @returns {Promise<boolean>} Whether there was something to forget
 */
export async function forgetUserActivity(userId) {
  const store = facets();
  if (!store) return false;
  known.ids.delete(userId);
  return changeShard(store, shardOf(userId), days => days.delete(userId));
}
