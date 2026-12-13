// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Shared types of the knowledge contract.
 *
 * @module services/knowledge/types
 */
import { getItemKind } from '../projects/kinds/registry.js';
import { ServiceError } from '../../utils/ServiceError.js';

/** HTTP status per knowledge error code; a code not listed is a 400. */
const STATUS_BY_KNOWLEDGE_CODE = Object.freeze({
  ITEM_NOT_READY: 409,
  SOURCE_FORBIDDEN: 403,
  KEY_ACCESS_DENIED: 403,
  SOURCE_GONE: 404,
  SOURCE_TIMEOUT: 504,
  SOURCE_FAILED: 502,
  INTEGRATION_SCOPE_NOT_ALLOWED: 403,
  ITEM_NOT_FOUND: 404,
  PROJECT_NOT_FOUND: 404,
  STORAGE_UNAVAILABLE: 503,
  TEXT_UNAVAILABLE: 410
});

/**
 * An error a knowledge call answers with. The codes are those of spec 1
 * §5.4 plus `NOT_SUPPORTED` (a capability the provider lacks),
 * `ITEM_NOT_READY` and `TEXT_UNAVAILABLE`.
 */
export class KnowledgeError extends ServiceError {
  /**
   * @param {string} code
   * @param {string} message
   * @param {{projectId?: string, itemId?: string}} [where]
   */
  constructor(code, message, where = {}) {
    super(code, message, { status: STATUS_BY_KNOWLEDGE_CODE[code] ?? 400 });
    this.name = 'KnowledgeError';
    if (where.projectId) this.projectId = where.projectId;
    if (where.itemId) this.itemId = where.itemId;
  }
}

/**
 * The `KnowledgeDoc` view of a stored item.
 *
 * @param {Object} project
 * @param {Object} item
 * @returns {import('./KnowledgeProvider.js').KnowledgeDoc}
 */
export function docOf(project, item) {
  // What the kind says about the reference: the URL, and for an iHub page its
  // title as configured now (pages are not stored, so neither is their title).
  const described = getItemKind(item.kind)?.describe?.(item.ref || {}) || {};
  return {
    id: item.id,
    projectId: project.id,
    kind: item.kind,
    name: item.name,
    title:
      (typeof item.title === 'string' && item.title) ||
      (typeof described.title === 'string' && described.title) ||
      null,
    description: typeof item.description === 'string' && item.description ? item.description : null,
    status: item.status,
    pinned: item.pinned === true,
    chars: Number.isFinite(item.text?.chars) ? item.text.chars : null,
    tokens: Number.isFinite(item.text?.tokens) ? item.text.tokens : null,
    url: item.provenance?.source?.url || item.ref?.url || item.ref?.webUrl || described.url || null,
    provenance: item.provenance || { origin: 'linked' },
    snapshotAt: item.snapshotAt || null,
    updatedAt: item.updatedAt || item.createdAt || null
  };
}

/**
 * The `KnowledgeDoc` view of an item the reader may not read, for a listing
 * that must still show the item exists (its id, kind, status, pinning and
 * size): its name, title, description and URL are left out, the name is the
 * kind's name (`iFinder document`), and it is marked `unavailable`.
 *
 * A name of such an item is the adder's: a saved search is named after its
 * terms and a document after its title, which the reader may not see.
 *
 * @param {Object} project
 * @param {Object} item
 * @returns {import('./KnowledgeProvider.js').KnowledgeDoc & {unavailable: true}}
 */
export function withheldDocOf(project, item) {
  const doc = docOf(project, item);
  const kindName = getItemKind(item.kind)?.name;
  return {
    ...doc,
    name: (typeof kindName === 'string' ? kindName : kindName?.en) || String(item.kind || ''),
    title: null,
    description: null,
    url: null,
    provenance: { origin: doc.provenance?.origin || 'linked' },
    unavailable: true
  };
}

/** Whether an item can be read right now. */
export function isUsable(item) {
  return item?.status === 'ready' || item?.status === 'stale';
}
