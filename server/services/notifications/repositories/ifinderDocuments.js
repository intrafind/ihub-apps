// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * iHub's notification records as documents of iFinder's Notification Center
 * (`ifinder/notifications`): one TARGETED notification per record in
 * `index-notifications`, and the person's read and dismissed marks in their
 * document of `index-notification-states`.
 *
 * The shapes copy iFinder's `NotificationDocumentMapper` and
 * `NotificationStateStore` (main, data model versions 2 and 1). Several
 * services write these indexes, so only fields iFinder knows go on top;
 * everything iHub needs to render and group a notification goes under
 * `data.ihub`, which iFinder stores without indexing it.
 *
 * @module services/notifications/repositories/ifinderDocuments
 */
import { createHash } from 'node:crypto';
import en from '../../../../shared/i18n/en.json' with { type: 'json' };
import de from '../../../../shared/i18n/de.json' with { type: 'json' };

/** iFinder's index names (`NotificationStore.INDEX_NAME`, `NotificationStateStore.INDEX_NAME`). */
export const IFINDER_NOTIFICATIONS_INDEX = 'index-notifications';
export const IFINDER_STATES_INDEX = 'index-notification-states';

/** The data model versions iFinder's index manager expects in `_meta.data_model_version`. */
export const IFINDER_NOTIFICATIONS_VERSION = 2;
export const IFINDER_STATES_VERSION = 1;

/** Every iHub notification type starts with this, so iHub's lists leave iFinder's own out. */
export const IHUB_TYPE_PREFIX = 'IHUB_';

/** The version of what iHub keeps under `data.ihub`. */
export const IHUB_DATA_VERSION = 1;

/**
 * A state document with more entries than this drops those whose notification
 * is gone on its next write (`NotificationStateStore.PRUNE_THRESHOLD`), so its
 * ids stay below `index.max_terms_count` when a list sends them as terms.
 */
export const PRUNE_THRESHOLD = 500;

const keyword = { type: 'keyword' };
const unindexed = { type: 'object', enabled: false };
const date = { type: 'date', format: 'strict_date_optional_time||epoch_millis' };

/**
 * The mapping of `index-notifications` as iFinder creates it. Only for a test
 * OpenSearch without iFinder: in a real installation iFinder creates and
 * migrates its indexes, and iHub never does.
 */
export const IFINDER_NOTIFICATIONS_MAPPING = Object.freeze({
  _meta: { data_model_version: String(IFINDER_NOTIFICATIONS_VERSION) },
  date_detection: false,
  properties: {
    id: keyword,
    type: keyword,
    scope: keyword,
    context: keyword,
    title: unindexed,
    body: unindexed,
    data: unindexed,
    recipientUserIds: keyword,
    createdAt: date,
    activeFrom: date,
    expiresAt: date
  }
});

/** The mapping of `index-notification-states` as iFinder creates it (see above). */
export const IFINDER_STATES_MAPPING = Object.freeze({
  _meta: { data_model_version: String(IFINDER_STATES_VERSION) },
  date_detection: false,
  properties: { userId: keyword, read: keyword, dismissed: keyword, at: unindexed }
});

/** The iFinder type of a kind: `run.finished` → `IHUB_RUN_FINISHED`. */
export function typeOfKind(kind) {
  return `${IHUB_TYPE_PREFIX}${String(kind)
    .replace(/[^A-Za-z0-9]+/g, '_')
    .toUpperCase()}`;
}

/** The context of a source: one per task, chat or project, so a publisher can retract by it. */
export function contextOfSource(source) {
  return `ihub:${source.type}:${source.id}`;
}

/**
 * The document id of one event for one person: the same event always gets the
 * same id, so a create-only write is the dedupe (iFinder has no idempotency
 * key). Shaped as a UUID, since iHub's routes take only those as ids.
 *
 * iFinder never reuses an id, because a deleted notification leaves its states
 * behind. Here the same event gets the same id again once its notification
 * was deleted; the state left behind is the person's own on that same event,
 * so it is still right (a dismissed one stays dismissed).
 *
 * @param {string} ownerId
 * @param {string} dedupeKey
 * @returns {string}
 */
export function notificationIdOf(ownerId, dedupeKey) {
  const hex = createHash('sha256').update(`ihub\n${ownerId}\n${dedupeKey}`).digest('hex');
  // Version 8 (custom) and the RFC 4122 variant bits.
  const variant = ((Number.parseInt(hex[16], 16) & 0x3) | 0x8).toString(16);
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-8${hex.slice(13, 16)}-${variant}${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

/**
 * Whether an id is one of iHub's: {@link notificationIdOf} writes UUID version
 * 8, iFinder's `NotificationService` writes random version 4 UUIDs.
 *
 * @param {string} id
 * @returns {boolean}
 */
export function isIHubNotificationId(id) {
  return typeof id === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-8[0-9a-f]{3}-/i.test(id);
}

function lookup(messages, key) {
  let node = messages;
  for (const part of key.split('.')) {
    if (!node || typeof node !== 'object') return null;
    node = node[part];
  }
  return typeof node === 'string' ? node : null;
}

function interpolate(template, params) {
  return template.replace(/\{\{\s*(\w+)\s*\}\}/g, (_, name) =>
    params[name] === undefined || params[name] === null ? '' : String(params[name])
  );
}

/**
 * The title iFinder shows, in English and German: iFinder's bell renders the
 * stored text and cannot translate iHub's keys. English falls back to the
 * record's fallback text; German is left out where it has no translation, and
 * iFinder then shows English.
 *
 * @param {Object} record
 * @returns {Record<string, string>}
 */
export function titlesOf(record) {
  const params = record.params || {};
  const titles = {};
  const english = lookup(en, record.textKey);
  titles.en = (english ? interpolate(english, params) : record.fallback || '').trim();
  if (!titles.en) titles.en = record.fallback || record.kind;
  const german = lookup(de, record.textKey);
  if (german) {
    const text = interpolate(german, params).trim();
    if (text) titles.de = text;
  }
  return titles;
}

/**
 * The iFinder document of a record, as `NotificationDocumentMapper.toDocument`
 * writes one. `activeFrom` is always set (iFinder sorts and filters on it).
 *
 * @param {Object} record - A record of `NotificationStore#create`
 * @returns {Object}
 */
export function toIFinderDocument(record) {
  const ihub = {
    v: IHUB_DATA_VERSION,
    kind: record.kind,
    textKey: record.textKey,
    params: record.params || {},
    fallback: record.fallback,
    link: record.link ?? null,
    source: record.source,
    groupKey: record.groupKey ?? null,
    dedupeKey: record.dedupeKey
  };
  if (record.modelText) ihub.modelText = record.modelText;
  return {
    id: record.id,
    type: typeOfKind(record.kind),
    scope: 'TARGETED',
    context: contextOfSource(record.source),
    title: titlesOf(record),
    body: {},
    data: { ihub },
    recipientUserIds: [record.ownerId],
    createdAt: record.createdAt,
    activeFrom: record.createdAt,
    expiresAt: record.expiresAt
  };
}

/**
 * The iHub record of an iFinder document, as `NotificationStore#list` returns
 * records; null when it is not one of iHub's.
 *
 * @param {Object} doc - The document's `_source`
 * @param {string} ownerId - The person it is read for
 * @returns {Object|null}
 */
export function fromIFinderDocument(doc, ownerId) {
  const ihub = doc?.data?.ihub;
  if (!ihub || typeof ihub !== 'object') return null;
  if (typeof doc.type !== 'string' || !doc.type.startsWith(IHUB_TYPE_PREFIX)) return null;
  if (!Array.isArray(doc.recipientUserIds) || !doc.recipientUserIds.includes(ownerId)) return null;
  const record = {
    ownerId,
    kind: ihub.kind,
    textKey: ihub.textKey,
    params: ihub.params || {},
    fallback: ihub.fallback,
    link: ihub.link ?? null,
    source: ihub.source,
    groupKey: ihub.groupKey ?? null,
    dedupeKey: ihub.dedupeKey,
    v: ihub.v,
    id: doc.id,
    key: doc.id,
    // iFinder's activeFrom is when a notification went out; iHub's own are
    // active from their creation.
    createdAt: doc.activeFrom || doc.createdAt,
    expiresAt: doc.expiresAt ?? null
  };
  if (ihub.modelText) record.modelText = ihub.modelText;
  return record;
}

/**
 * A state document's marks, as `NotificationStateStore.fromDocument` reads
 * them: `{ <notification id>: { readAt, dismissedAt } }`.
 *
 * @param {Object|null} doc
 * @returns {Map<string, {readAt: string|null, dismissedAt: string|null}>}
 */
export function statesFromDocument(doc) {
  const states = new Map();
  const at = doc?.at;
  if (!at || typeof at !== 'object') return states;
  for (const [id, times] of Object.entries(at)) {
    if (!times || typeof times !== 'object') continue;
    states.set(id, { readAt: times.readAt ?? null, dismissedAt: times.dismissedAt ?? null });
  }
  return states;
}

/**
 * The state document of these marks, as `NotificationStateStore.toDocument`
 * writes it: the `read` and `dismissed` id lists are what iFinder queries, the
 * times live in the unindexed `at`.
 *
 * @param {string} userId
 * @param {Map<string, {readAt: string|null, dismissedAt: string|null}>} states
 * @returns {Object}
 */
export function statesToDocument(userId, states) {
  const read = [];
  const dismissed = [];
  const at = {};
  for (const [id, { readAt, dismissedAt }] of states) {
    const times = {};
    if (readAt) {
      read.push(id);
      times.readAt = readAt;
    }
    if (dismissedAt) {
      dismissed.push(id);
      times.dismissedAt = dismissedAt;
    }
    at[id] = times;
  }
  return { userId, read, dismissed, at };
}
