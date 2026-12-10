// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * `ihub.projects.items.linked` for the add routes: one count per item a
 * single add (user or admin route) added or refused, by kind, origin and
 * outcome (plan 4.8, the S1b baseline before the batch add of S5).
 *
 * @module services/projects/itemLinkTelemetry
 */
import { recordProjectItemLinked } from '../../telemetry/metrics.js';

/** The link outcome of a refused add, by the error's code; codes not listed are not counted. */
const OUTCOME_BY_CODE = Object.freeze({
  QUOTA_FILES: 'skipped_quota',
  QUOTA_PROJECT_BYTES: 'skipped_quota',
  QUOTA_COLLECTION_DOCUMENTS: 'skipped_quota',
  INTEGRATION_SCOPE_NOT_ALLOWED: 'skipped_scope',
  SOURCE_FORBIDDEN: 'skipped_scope',
  SOURCE_GONE: 'skipped_not_found',
  ITEM_NOT_FOUND: 'skipped_not_found',
  INVALID_REF: 'invalid',
  KIND_UNKNOWN: 'invalid',
  KIND_DISABLED: 'invalid',
  KIND_NOT_ALLOWED: 'invalid',
  VALIDATION_FAILED: 'invalid',
  BAD_REQUEST: 'invalid'
});

/**
 * The `ihub.item.outcome` of a refused add, or null for a failure that says
 * nothing about the item (a lock timeout, a refused grant, which is a
 * security event already).
 *
 * @param {unknown} error
 * @returns {string|null}
 */
export function linkOutcomeOf(error) {
  const code = typeof error?.code === 'string' ? error.code : '';
  return OUTCOME_BY_CODE[code] || null;
}

/**
 * Run one add and count its outcome. The kind is the one the request names;
 * outside the closed set it is counted as `other`.
 *
 * @template T
 * @param {{kind: unknown, origin: 'single'|'admin'}} link
 * @param {() => Promise<T>} add - The add itself.
 * @returns {Promise<T>} what `add` returned
 *
 * @example
 * const { item } = await countedAdd({ kind: body.kind, origin: 'single' }, () => service.addItem(...));
 */
export async function countedAdd({ kind, origin }, add) {
  try {
    const result = await add();
    recordProjectItemLinked({ kind: result?.item?.kind ?? kind, origin, outcome: 'added' });
    return result;
  } catch (error) {
    const outcome = linkOutcomeOf(error);
    if (outcome) recordProjectItemLinked({ kind, origin, outcome });
    throw error;
  }
}

/** The link outcome of a skipped batch entry, by its `skipped[].code`. */
const SKIPPED_OUTCOME_BY_CODE = Object.freeze({
  QUOTA_FILES: 'skipped_quota',
  NOT_FOUND: 'skipped_not_found',
  INTEGRATION_SCOPE_NOT_ALLOWED: 'skipped_scope'
});

/**
 * Run one batch add (E5 / E6, slice S5) and count what became of its entries
 * on `ihub.projects.items.linked`: one count per outcome with the number of
 * items it holds, each with the bucket of the batch's size
 * (`ihub.item.count_bucket`). A refused batch counts every entry under the
 * refusal's outcome (`invalid` for a body that does not validate,
 * `skipped_quota` for a project without room); a refusal that says nothing
 * about the entries (no grant, iFinder down, a lock timeout) is not counted.
 *
 * @template T
 * @param {{origin: 'batch'|'admin', count: number}} batch - `count`: the entries sent
 * @param {() => Promise<T>} add - The batch add; resolves to an object with
 *   `added`, `alreadyMember` (arrays) and `skipped` (`[{ code }]`).
 * @returns {Promise<T>} what `add` returned
 *
 * @example
 * const result = await countedBatchAdd({ origin: 'batch', count: 40 }, () => service.addItems(...));
 */
export async function countedBatchAdd({ origin, count }, add) {
  const kind = 'ifinder-document';
  const record = (outcome, items) =>
    recordProjectItemLinked({ kind, origin, outcome, count, items });
  let result;
  try {
    result = await add();
  } catch (error) {
    const outcome = linkOutcomeOf(error);
    if (outcome) record(outcome, count);
    throw error;
  }
  record('added', result.added.length);
  record('already_member', result.alreadyMember.length);
  const skipped = new Map();
  for (const entry of result.skipped) {
    const outcome = SKIPPED_OUTCOME_BY_CODE[entry.code] || 'invalid';
    skipped.set(outcome, (skipped.get(outcome) || 0) + 1);
  }
  for (const [outcome, items] of skipped) record(outcome, items);
  return result;
}
