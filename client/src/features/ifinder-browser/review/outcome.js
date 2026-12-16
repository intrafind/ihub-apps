// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * What a batch add (E5/E6, plan 4.3) did to each selected document, as the
 * review step shows it: added, already in the project, or failed with a
 * reason. Pure functions, so the mapping is tested without React.
 *
 * The server answers `{ items, added, alreadyMember, skipped }`: `items` are
 * the stored project items of `added` AND `alreadyMember` (E5/E6 and the
 * smart-collection writer alike), the other three name document ids, and each
 * `skipped` entry carries a code. The outcome keeps only the items whose
 * document is in `added`: those are what this add created, what the banner
 * counts, what "New" marks and what Undo removes. An item of a document the
 * project held before is never removed by Undo. A document the answer names
 * nowhere is counted as failed (reason `other`): the client never assumes an
 * add it was not told about.
 *
 * @module features/ifinder-browser/review/outcome
 */

/**
 * The reason a document could not be added, grouped into eight texts
 * (frontend.md FD-12): the `skipped[].code` of the batch answer → the i18n key
 * of the reason. A code not listed here reads as `other`.
 */
export const REASON_KEYS = Object.freeze({
  QUOTA: 'ifinderBrowser.outcome.reason.QUOTA',
  NOT_FOUND: 'ifinderBrowser.outcome.reason.NOT_FOUND',
  FORBIDDEN: 'ifinderBrowser.outcome.reason.FORBIDDEN',
  PROFILE: 'ifinderBrowser.outcome.reason.PROFILE',
  UPSTREAM: 'ifinderBrowser.outcome.reason.UPSTREAM',
  BUSY: 'ifinderBrowser.outcome.reason.BUSY',
  MODEL: 'ifinderBrowser.outcome.reason.MODEL',
  other: 'ifinderBrowser.outcome.reason.other'
});

/** Server codes of `skipped[].code` by reason group (frontend.md 1.11, "Batch `skipped[].code`"). */
const REASON_BY_CODE = Object.freeze({
  QUOTA_FILES: 'QUOTA',
  QUOTA_COLLECTION_DOCUMENTS: 'QUOTA',
  NOT_FOUND: 'NOT_FOUND',
  DOCUMENT_NOT_READABLE: 'FORBIDDEN',
  IFINDER_FORBIDDEN: 'FORBIDDEN',
  FORBIDDEN: 'FORBIDDEN',
  INTEGRATION_NOT_GRANTED: 'FORBIDDEN',
  INTEGRATION_SCOPE_NOT_ALLOWED: 'PROFILE',
  UPSTREAM_ERROR: 'UPSTREAM',
  SERVICE_UNAVAILABLE: 'UPSTREAM',
  TIMEOUT: 'UPSTREAM',
  IFINDER_WRITE_FAILED: 'UPSTREAM',
  COLLECTION_BUSY: 'BUSY',
  // The chat's model cannot take this kind of file (chat destination).
  MODEL_CANNOT_TAKE: 'MODEL'
});

/**
 * The reason group of a `skipped[].code` (an own member of the table only, so
 * `toString` or `__proto__` read as `other`).
 *
 * @param {unknown} code
 * @returns {keyof REASON_KEYS}
 *
 * @example
 * reasonOf('QUOTA_FILES'); // 'QUOTA'
 * reasonOf('SOMETHING_NEW'); // 'other'
 */
export function reasonOf(code) {
  return typeof code === 'string' && Object.hasOwn(REASON_BY_CODE, code)
    ? REASON_BY_CODE[code]
    : 'other';
}

/**
 * The i18n key of the reason text of a `skipped[].code`.
 *
 * @param {unknown} code
 * @returns {string}
 */
export function reasonKeyOf(code) {
  return REASON_KEYS[reasonOf(code)];
}

const listOf = value => (Array.isArray(value) ? value : []);
const idsOf = value => new Set(listOf(value).filter(id => typeof id === 'string'));

/**
 * @typedef {Object} AddOutcome
 * @property {number} total - Documents asked for in the first attempt of this review.
 * @property {string[]} succeeded - Document ids that are in the destination now: added, or
 *   already a member (both leave the selection).
 * @property {string[]} added - Document ids added by these attempts.
 * @property {Array<{documentId: string, reason: string}>} failed - Not added, with the
 *   reason group ({@link REASON_KEYS}).
 * @property {Object[]} items - The project items the attempts created, of `added` documents
 *   only (what Undo removes); items of `alreadyMember` documents are left out.
 */

/**
 * The outcome of one batch answer for the documents sent.
 *
 * @param {{items?: Object[], added?: string[], alreadyMember?: string[],
 *   skipped?: Array<{documentId: string, code: string}>}|null|undefined} response
 * @param {Array<{documentId: string}>} sent - The selection entries that were sent.
 * @returns {AddOutcome}
 *
 * @example
 * outcomeOf(
 *   { items: [item], added: ['a'], alreadyMember: ['b'], skipped: [{ documentId: 'c', code: 'NOT_FOUND' }] },
 *   [{ documentId: 'a' }, { documentId: 'b' }, { documentId: 'c' }]
 * );
 * // { total: 3, succeeded: ['a', 'b'], added: ['a'], failed: [{ documentId: 'c', reason: 'NOT_FOUND' }], items: [item] }
 * // `items` holds only the item of 'a'; the server's item of 'b' (already a member) is left out.
 */
export function outcomeOf(response, sent) {
  const added = idsOf(response?.added);
  const alreadyMember = idsOf(response?.alreadyMember);
  const skipped = new Map(
    listOf(response?.skipped)
      .filter(entry => entry && typeof entry.documentId === 'string')
      .map(entry => [entry.documentId, entry.code])
  );
  const succeeded = [];
  const addedIds = [];
  const failed = [];
  for (const { documentId } of sent) {
    if (added.has(documentId)) {
      succeeded.push(documentId);
      addedIds.push(documentId);
    } else if (alreadyMember.has(documentId)) {
      succeeded.push(documentId);
    } else {
      failed.push({ documentId, reason: reasonOf(skipped.get(documentId)) });
    }
  }
  return {
    total: sent.length,
    succeeded,
    added: addedIds,
    failed,
    // Only what this add created: the server lists the items of `alreadyMember` too.
    items: listOf(response?.items).filter(
      item => item && typeof item.id === 'string' && addedIds.includes(item.ref?.documentId)
    )
  };
}

/**
 * The outcome of a retry, merged into the outcome so far: the successes and
 * items add up, the failures are those of the retry, the total stays that of
 * the first attempt ("11 of 12 added" after a retry of 3 that added 2).
 *
 * @param {AddOutcome|null} previous - `null` for the first attempt.
 * @param {AddOutcome} next
 * @returns {AddOutcome}
 */
export function mergeOutcomes(previous, next) {
  if (!previous) return next;
  return {
    total: previous.total,
    succeeded: [...previous.succeeded, ...next.succeeded],
    added: [...previous.added, ...next.added],
    failed: next.failed,
    items: [...previous.items, ...next.items]
  };
}

/**
 * The project items of a batch request for selection entries: iFinder
 * documents by id, with the profile they were found in when the destination
 * reads them per profile. The server names each item from iFinder (C29), so
 * no name is sent.
 *
 * @param {Array<{documentId: string, profile?: string|null}>} entries
 * @param {{withProfile?: boolean}} [options] - `false` for a smart collection, which
 *   holds document ids only.
 * @returns {Array<{kind: 'ifinder-document', ref: {documentId: string, searchProfile?: string}}>}
 */
export function batchItemsOf(entries, { withProfile = true } = {}) {
  return entries.map(entry => ({
    kind: 'ifinder-document',
    ref: {
      documentId: entry.documentId,
      ...(withProfile && entry.profile ? { searchProfile: entry.profile } : {})
    }
  }));
}
