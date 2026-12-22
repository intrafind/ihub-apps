// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The one way to tell a person something through the notification center.
 *
 * A producer (a scheduled run that ended, a workflow that failed, a chat that
 * was shared) calls {@link notify} with what happened. The server builds the
 * text: a translation key, its parameters and an English fallback; the client
 * translates and renders it and never builds a sentence itself.
 *
 * `notify()` never throws into its caller: a notification that cannot be
 * written must not fail the run that caused it. It answers what became of the
 * notification, and counts it in `ihub.notifications`.
 *
 * Privacy: parameters hold ids, enums, numbers and at most one short title.
 * Model-written text (a message from a task, `notify_user`) goes only into
 * `modelText`, as plain text, and is never sent off the installation.
 *
 * Concept: `concepts/notification-center/README.md`.
 *
 * @module services/notifications/notify
 */
import configCache from '../../configCache.js';
import { isFeatureEnabled } from '../../featureRegistry.js';
import logger from '../../utils/logger.js';
import { recordNotification } from '../../telemetry/metrics.js';
import { isFailureKind, isNotificationKind } from '../../../shared/notifications/kinds.js';
import { getNotificationStore } from './NotificationStore.js';
import { releaseNotices } from './noticeRelease.js';

const COMPONENT = 'Notify';

/** The feature that switches the notification center on. */
export const NOTIFICATIONS_FEATURE = 'notifications';

/** The longest English fallback text, in characters. */
export const MAX_FALLBACK_LENGTH = 300;

/** The longest model-written text, in characters (the same cap as `notify_user`). */
export const MAX_MODEL_TEXT_LENGTH = 300;

/** The longest string parameter, in characters. */
export const MAX_PARAM_LENGTH = 200;

/** The most parameters one notification carries. */
const MAX_PARAMS = 12;

const TEXT_KEY = /^[A-Za-z][A-Za-z0-9_.]{0,119}$/;
const SOURCE_TYPE = /^[a-z][a-z0-9_-]{0,39}$/;
// Control characters other than line breaks and tabs.
const CONTROL_CHARS = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g;

/** A notification `notify()` refused as malformed: a programming error of the producer. */
class InvalidNotification extends Error {}

function invalid(message) {
  throw new InvalidNotification(message);
}

function plainText(value, max) {
  return String(value).replace(CONTROL_CHARS, '').trim().slice(0, max);
}

/**
 * A relative in-app link: starts with one `/`, no scheme, no host, no
 * backslash. The client prepends the base path.
 */
function isRelativeLink(link) {
  return (
    typeof link === 'string' &&
    link.length <= 500 &&
    link.startsWith('/') &&
    !link.startsWith('//') &&
    !link.includes('\\') &&
    !/[\s\u0000-\u001f]/.test(link)
  );
}

/**
 * The record fields of a notification, checked and trimmed. Throws
 * {@link InvalidNotification} for anything a producer must not send.
 */
export function buildNotificationFields(input = {}) {
  const {
    ownerId,
    kind,
    textKey,
    params = {},
    fallback,
    link,
    source,
    groupKey,
    dedupeKey
  } = input;
  if (typeof ownerId !== 'string' || !ownerId || ownerId === 'anonymous') {
    invalid('A notification needs the id of a signed-in person');
  }
  if (!isNotificationKind(kind)) invalid('Unknown notification kind');
  if (typeof textKey !== 'string' || !TEXT_KEY.test(textKey)) invalid('Bad text key');
  if (typeof fallback !== 'string' || !fallback.trim()) invalid('A notification needs a fallback');
  if (link != null && !isRelativeLink(link)) invalid('A notification link must be a relative path');
  if (!source || typeof source !== 'object' || !SOURCE_TYPE.test(source.type || '')) {
    invalid('A notification needs a source type');
  }
  if (typeof source.id !== 'string' || !source.id || source.id.length > 200) {
    invalid('A notification needs a source id');
  }
  if (typeof dedupeKey !== 'string' || !dedupeKey || dedupeKey.length > 300) {
    invalid('A notification needs a dedupe key');
  }
  if (!params || typeof params !== 'object' || Array.isArray(params)) invalid('Bad parameters');
  const entries = Object.entries(params);
  if (entries.length > MAX_PARAMS) invalid('Too many parameters');
  const cleanParams = {};
  for (const [name, value] of entries) {
    if (!/^[A-Za-z][A-Za-z0-9_]{0,39}$/.test(name)) invalid('Bad parameter name');
    if (typeof value === 'string') cleanParams[name] = plainText(value, MAX_PARAM_LENGTH);
    else if (typeof value === 'number' && Number.isFinite(value)) cleanParams[name] = value;
    else if (typeof value === 'boolean' || value === null) cleanParams[name] = value;
    else invalid('A parameter is a string, a number, a boolean or null');
  }
  const fields = {
    ownerId,
    kind,
    textKey,
    params: cleanParams,
    fallback: plainText(fallback, MAX_FALLBACK_LENGTH),
    link: link ?? null,
    source: { type: source.type, id: source.id },
    groupKey: typeof groupKey === 'string' && groupKey ? groupKey.slice(0, 200) : null,
    dedupeKey
  };
  if (input.modelText != null) {
    const text = plainText(input.modelText, MAX_MODEL_TEXT_LENGTH);
    if (text) fields.modelText = text;
  }
  return fields;
}

/** The key under which a person mutes one source. */
export function muteKey(source) {
  return `${source.type}:${source.id}`;
}

/**
 * Whether a person's mute keeps this notification out.
 *
 * @param {Object} state - The person's state (`NotificationStore#getState`)
 * @param {Object} fields - The notification
 * @returns {boolean}
 */
export function isMuted(state, fields) {
  const mode = state?.mutes?.[muteKey(fields.source)];
  if (mode === 'never') return true;
  if (mode === 'failures') return !isFailureKind(fields.kind);
  return false;
}

function featuresOf(deps) {
  if (deps.features) return deps.features;
  return configCache.getFeatures?.() || {};
}

/**
 * Tell a person about something that happened, once per event.
 *
 * @param {Object} input
 * @param {string} input.ownerId - The person it is for
 * @param {string} input.kind - One of `NOTIFICATION_KINDS`
 * @param {string} input.textKey - The translation key of the text
 * @param {Object} [input.params] - Its parameters: ids, enums, numbers, one short title
 * @param {string} input.fallback - The English text, used where the key has no translation
 * @param {string} [input.link] - Where it leads, a relative in-app path
 * @param {{type: string, id: string}} input.source - What it is about (a task, a chat, a project)
 * @param {string} [input.groupKey] - Notifications with one group key are shown as one row
 * @param {string} input.dedupeKey - The event, e.g. `run.finished:<runId>`: one notification per key and person
 * @param {string} [input.modelText] - Text a model wrote (only `notify_user`)
 * @param {Object} [deps] - Injected services (tests)
 * @returns {Promise<{created: true, id: string} | {created: false, reason: string}>}
 */
export async function notify(input, deps = {}) {
  const kind = input?.kind;
  try {
    if (!isFeatureEnabled(NOTIFICATIONS_FEATURE, featuresOf(deps))) {
      recordNotification(kind, 'disabled');
      return { created: false, reason: 'disabled' };
    }
    const fields = buildNotificationFields(input);
    const store = deps.store || getNotificationStore();
    const state = await store.getState(fields.ownerId);
    if (isMuted(state, fields)) {
      recordNotification(kind, 'muted');
      return { created: false, reason: 'muted' };
    }
    const result = await store.create(fields);
    if (!result.created) {
      recordNotification(kind, result.reason);
      return result;
    }
    recordNotification(kind, 'created');
    return { created: true, id: result.record.id };
  } catch (error) {
    if (error instanceof InvalidNotification) {
      recordNotification(kind, 'invalid');
      logger.warn('A notification was refused as malformed', {
        component: COMPONENT,
        kind: isNotificationKind(kind) ? kind : 'other',
        reason: error.message
      });
      return { created: false, reason: 'invalid' };
    }
    recordNotification(kind, 'error');
    logger.error('A notification could not be stored', {
      component: COMPONENT,
      kind: isNotificationKind(kind) ? kind : 'other',
      error: error.message
    });
    return { created: false, reason: 'error' };
  }
}

/**
 * The person opened what some of their notifications are about (a chat, a
 * task, a project): those are read now. Never throws; does nothing while the
 * feature is off.
 *
 * @param {string} ownerId
 * @param {{type: string, id: string}} source
 * @param {Object} [deps] - `{ features, store }` (tests)
 * @param {{chatId?: string}} [options] - Only those about this chat (one run of a task)
 * @returns {Promise<number>} How many were marked
 */
export async function markSourceSeen(ownerId, source, deps = {}, options = {}) {
  try {
    if (!ownerId || ownerId === 'anonymous' || !source?.type || !source?.id) return 0;
    if (!isFeatureEnabled(NOTIFICATIONS_FEATURE, featuresOf(deps))) return 0;
    const store = deps.store || getNotificationStore();
    const marked = await store.markSourceRead(String(ownerId), source, options);
    await releaseNotices(String(ownerId), marked, deps);
    return marked.length;
  } catch (error) {
    logger.warn('Notifications could not be marked read', {
      component: COMPONENT,
      sourceType: source?.type,
      error: error.code || error.name
    });
    return 0;
  }
}
