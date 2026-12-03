// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The page cursor of the iFinder browser's document search (E3, plan 4.3,
 * backend.md 1.3, security control C18).
 *
 * A cursor is opaque to the client: `base64url(JSON.stringify({ v: 1, o, h }))`,
 * where `o` is the offset of the next page and `h` binds the cursor to the
 * search it came from: the first 32 hex digits of a SHA-256 over the profile,
 * the query, the filters, the sort order and the user id. A cursor sent with
 * another search, or by another user, does not match and is refused with
 * `400 INVALID_CURSOR`. The hash carries no secret and nothing that can be
 * read back; a cursor a user builds by hand can only name an offset of their
 * own search, and every offset is bounded by {@link MAX_SEARCH_OFFSET}.
 *
 * Pure: no I/O, no clock.
 *
 * @module services/integrations/ifinder/searchCursor
 */
import crypto from 'node:crypto';
import { ServiceError } from '../../../utils/ServiceError.js';

/** The version of the cursor format. */
export const CURSOR_VERSION = 1;

/**
 * How deep the browser pages: no page reaches past this many hits (plan 4.5,
 * "deep paging to 1,000 hits", control C20).
 */
export const MAX_SEARCH_OFFSET = 1000;

/** How many hex digits of the hash a cursor keeps (128 bits). */
const HASH_HEX_DIGITS = 32;

/**
 * The shape of a cursor's hash: exactly {@link HASH_HEX_DIGITS} lower-case hex
 * digits. Checked before the constant-time comparison, which compares bytes:
 * 32 characters such as `é` are 64 bytes in UTF-8, and `timingSafeEqual`
 * throws a `RangeError` on buffers of different lengths.
 */
const HASH_SHAPE = new RegExp(`^[0-9a-f]{${HASH_HEX_DIGITS}}$`);

/** The message of every refused cursor: it never says which part did not fit. */
export const INVALID_CURSOR_MESSAGE = 'The page position belongs to another search.';

/**
 * A value as JSON with the keys of every object in code-unit order, so that
 * two equal searches hash alike whatever order their members came in.
 *
 * @param {unknown} value
 * @returns {string}
 */
function byCodeUnits(a, b) {
  if (a === b) return 0;
  return a < b ? -1 : 1;
}

function canonicalJson(value) {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (value && typeof value === 'object') {
    const keys = Object.keys(value)
      .filter(key => value[key] !== undefined)
      .sort(byCodeUnits);
    const members = keys.map(key => JSON.stringify(key) + ':' + canonicalJson(value[key]));
    return `{${members.join(',')}}`;
  }
  return JSON.stringify(value ?? null);
}

/**
 * The hash that binds a cursor to one search of one user.
 *
 * @param {Object} search
 * @param {string} search.profileId - The profile that runs (not the one asked for).
 * @param {string} search.q - The trimmed query; `''` when browsing.
 * @param {Array<Object>} search.filters - The filters as the schema parsed them.
 * @param {string} search.sort - The order that runs.
 * @param {string} search.userId
 * @returns {string} {@link HASH_HEX_DIGITS} hex digits.
 */
export function searchHash({ profileId, q, filters, sort, userId }) {
  const canonical = canonicalJson({
    profileId: String(profileId),
    q: String(q ?? ''),
    filters: filters ?? [],
    sort: String(sort),
    userId: String(userId)
  });
  return crypto.createHash('sha256').update(canonical).digest('hex').slice(0, HASH_HEX_DIGITS);
}

/**
 * The cursor of the page that starts at `offset` of a search.
 *
 * @param {number} offset - An integer from 1 to {@link MAX_SEARCH_OFFSET} − 1.
 * @param {string} hash - {@link searchHash} of the search.
 * @returns {string} base64url, at most 120 characters.
 *
 * @example
 * encodeCursor(20, searchHash(search)); // 'eyJ2IjoxLCJvIjoyMCwiaCI6Ij…'
 */
export function encodeCursor(offset, hash) {
  return Buffer.from(JSON.stringify({ v: CURSOR_VERSION, o: offset, h: hash }), 'utf8').toString(
    'base64url'
  );
}

/** The 400 of a cursor that does not fit. */
function invalidCursor() {
  return new ServiceError('INVALID_CURSOR', INVALID_CURSOR_MESSAGE);
}

/**
 * The offset a cursor names, after checking that it belongs to this search
 * of this user. Untrusted: anything but a cursor of this search is refused.
 *
 * @param {unknown} cursor - The request's `cursor`.
 * @param {string} hash - {@link searchHash} of the request's search.
 * @returns {number} An integer from 1 to {@link MAX_SEARCH_OFFSET} − 1.
 * @throws {ServiceError} `INVALID_CURSOR` (400) for a cursor that cannot be read,
 *   has another version, a hash that is not 32 hex digits, an offset outside
 *   the range, or another search's hash.
 *
 * @example
 * decodeCursor(encodeCursor(20, hash), hash); // 20
 * decodeCursor(encodeCursor(20, hash), otherHash); // throws INVALID_CURSOR
 */
export function decodeCursor(cursor, hash) {
  if (typeof cursor !== 'string' || !/^[A-Za-z0-9_-]+$/.test(cursor)) throw invalidCursor();
  let decoded;
  try {
    decoded = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));
  } catch {
    throw invalidCursor();
  }
  if (!decoded || typeof decoded !== 'object' || Array.isArray(decoded)) throw invalidCursor();
  const { v, o, h } = decoded;
  if (v !== CURSOR_VERSION || typeof h !== 'string' || !HASH_SHAPE.test(h)) {
    throw invalidCursor();
  }
  if (!Number.isSafeInteger(o) || o < 1 || o >= MAX_SEARCH_OFFSET) throw invalidCursor();
  // A constant-time comparison: the hash is no secret, but nothing is gained by leaking how much of it fits.
  if (!crypto.timingSafeEqual(Buffer.from(h, 'utf8'), Buffer.from(hash, 'utf8'))) {
    throw invalidCursor();
  }
  return o;
}
