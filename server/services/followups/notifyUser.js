// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * `notify_user` (#3197): a run that a follow-up woke tells the chat's owner
 * something they should see without opening the chat ("the report is ready",
 * "the price dropped"). It is stored as an event of the chat (type `notice`,
 * `run/events/EventQueue.js`) and as a notification of the person
 * (`notifications/producers.js`). Reading or removing the notification claims
 * the event with the outcome `drop` (`notifications/noticeRelease.js`); until
 * then it counts against the person's allowance. So notices need the feature
 * `notifications` as well as follow-ups.
 *
 * Who may: only a run a follow-up woke (origin `followup`), in a saved chat of
 * the run's own user. A person's turn has the person in front of the answer
 * and needs no notice.
 *
 * Limits: one notice per run, and at most {@link MAX_UNSEEN_NOTICES} unseen
 * notices per user. Over either, the call is refused; the run's answer stays in
 * the chat.
 *
 * The text is plain text of at most {@link MAX_NOTICE_LENGTH} characters,
 * written by the model: the client shows it as text, never as markup.
 *
 * @module services/followups/notifyUser
 */
import configCache from '../../configCache.js';
import { isFeatureEnabled } from '../../featureRegistry.js';
import logger from '../../utils/logger.js';
import { getChatRepository } from '../chat/ChatRepository.js';
import { getEventQueue } from '../run/events/EventQueue.js';
import { isRunContext } from '../run/RunContext.js';
import { areFollowUpsConfigured, canUseFollowUps } from './followUpSettings.js';
import { FOLLOWUP_CODES } from './followUps.js';
import { NOTIFICATIONS_FEATURE } from '../notifications/notify.js';
import { notifyNotice } from '../notifications/producers.js';

const COMPONENT = 'NotifyUser';

/** The event type of a notice. */
export const NOTICE_EVENT_TYPE = 'notice';

/** The longest notice, in characters. */
export const MAX_NOTICE_LENGTH = 300;

/** The most notices a user has unseen at a time. */
export const MAX_UNSEEN_NOTICES = 20;

/** The kind of chat a sub-agent works in (`ChatRepository` `DELEGATE_CHAT_KIND`). */
const DELEGATE_CHAT_KIND = 'delegate';

function refuse(code, message) {
  return { error: true, code, message };
}

/** Control characters other than line breaks and tabs. */

const CONTROL_CHARS = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g;

/** Whether a notice can reach anybody: follow-ups are offered and the bell is on. */
function areNoticesConfigured() {
  const features = configCache.getFeatures?.() || {};
  return (
    isFeatureEnabled(NOTIFICATIONS_FEATURE, features) &&
    areFollowUpsConfigured(features, configCache.getPlatform?.())
  );
}

/** The services a call uses; tests inject their own. */
function servicesOf(deps = {}) {
  return {
    queue: deps.queue || getEventQueue(),
    chats: deps.chats || getChatRepository(),
    notificationDeps: deps.notificationDeps,
    configured: typeof deps.configured === 'function' ? deps.configured : areNoticesConfigured
  };
}

/**
 * Tell the chat's owner something, from a run a follow-up woke.
 *
 * @param {Object} params
 * @param {Object} params.user - the expanded principal of the run
 * @param {string} params.chatId
 * @param {Readonly<Object>|null} [params.run] - the run context of the calling run
 * @param {unknown} params.message
 * @param {Object} [deps] - injected services (tests)
 * @returns {Promise<Object>} `{ id, notified: true }`, or `{ error: true, code, message }`
 */
export async function notifyUser(params = {}, deps = {}) {
  const services = servicesOf(deps);
  const { user, chatId, run = null } = params;
  if (!services.configured()) {
    return refuse(FOLLOWUP_CODES.NOT_AVAILABLE, 'Notices are not available.');
  }
  if (!canUseFollowUps(user)) {
    return refuse(FOLLOWUP_CODES.PERMISSION_DENIED, 'This user may not get notices.');
  }
  if (!isRunContext(run) || run.origin !== 'followup' || run.depth > 0 || !run.runId) {
    return refuse(
      FOLLOWUP_CODES.NOT_AVAILABLE,
      'Notices are only available in a run a follow-up started.'
    );
  }
  const chat = typeof chatId === 'string' && chatId ? await services.chats.getChat(chatId) : null;
  if (
    !chat ||
    chat.ownerId !== user.id ||
    chat.temporary === true ||
    chat.kind === DELEGATE_CHAT_KIND
  ) {
    return refuse(
      FOLLOWUP_CODES.NOT_AVAILABLE,
      'Notices are only available in a saved chat of the user.'
    );
  }

  const text =
    typeof params.message === 'string' ? params.message.replace(CONTROL_CHARS, '').trim() : '';
  if (!text) return refuse(FOLLOWUP_CODES.INVALID, 'A notice needs a message.');
  if (text.length > MAX_NOTICE_LENGTH) {
    return refuse(
      FOLLOWUP_CODES.INVALID,
      `The message is too long: at most ${MAX_NOTICE_LENGTH} characters.`
    );
  }

  const runId = String(run.runId);
  const ofThisRun = await services.queue.entries(chat.id, { type: NOTICE_EVENT_TYPE });
  if (ofThisRun.some(entry => entry.event.runId === runId)) {
    return refuse(FOLLOWUP_CODES.LIMIT, 'This run has already sent the user a notice.');
  }
  const unseen = await services.queue.pendingOfOwner(chat.ownerId, { type: NOTICE_EVENT_TYPE });
  if (unseen.length >= MAX_UNSEEN_NOTICES) {
    return refuse(
      FOLLOWUP_CODES.LIMIT,
      `The user has ${unseen.length} notices they have not seen, the most allowed.`
    );
  }

  const event = await services.queue.create({
    chatId: chat.id,
    ownerId: chat.ownerId,
    type: NOTICE_EVENT_TYPE,
    origin: 'followup',
    by: user.id,
    generation: run.generation,
    taint: run.taint === true,
    runId,
    payload: { text, ...(chat.appId ? { appId: String(chat.appId) } : {}) }
  });
  await fileNotice(chat.ownerId, event, services);
  logger.info('Notice sent to the user', { component: COMPONENT, tainted: event.taint === true });
  return {
    id: event.id,
    notified: true,
    message: 'The user gets the notice the next time they use iHub.'
  };
}

/**
 * File a notice as a notification of the person. One notification per run, so
 * filing it again changes nothing. A notice of a chat the person muted is seen
 * at once: nobody would read it, and it would use up their allowance.
 */
async function fileNotice(ownerId, event, { queue, notificationDeps }) {
  const id = String(event.id);
  const payload = event.payload || {};
  const result = await notifyNotice(
    {
      ownerId,
      chatId: event.chatId,
      appId: typeof payload.appId === 'string' ? payload.appId : null,
      agentId: typeof payload.agentId === 'string' ? payload.agentId : null,
      runId: event.runId ? String(event.runId) : `end:${id}`,
      text: typeof payload.text === 'string' ? payload.text : '',
      noticeId: id
    },
    notificationDeps
  );
  if (result?.reason === 'muted') await markNoticesSeen(ownerId, { ids: [id] }, { queue });
}

/** People whose unseen notices this process has already filed. */
const filedOwners = new Set();

/**
 * File the notices that waited for the person before the bell was there (an
 * upgrade, or a time in which an admin had it switched off). Once per person
 * and process, on their first look at the bell; never throws.
 *
 * @param {string} ownerId - the user's id
 * @param {Object} [deps] - injected services (tests)
 * @returns {Promise<void>}
 */
export async function fileWaitingNotices(ownerId, deps = {}) {
  const filed = deps.filedOwners || filedOwners;
  if (filed.has(ownerId)) return;
  filed.add(ownerId);
  const queue = deps.queue || getEventQueue();
  if (queue.available === false) return;
  try {
    const events = await queue.pendingOfOwner(ownerId, { type: NOTICE_EVENT_TYPE });
    for (const event of events) {
      await fileNotice(ownerId, event, { queue, notificationDeps: deps.notificationDeps });
    }
  } catch (error) {
    filed.delete(ownerId);
    logger.warn('Could not file the waiting notices of a user', {
      component: COMPONENT,
      error: error.code || error.name
    });
  }
}

/**
 * Mark a user's notices seen: the given ones, or every one. Each is claimed
 * with the outcome `drop`; one another tab marked first counts as seen.
 *
 * @param {string} ownerId
 * @param {Object} [options]
 * @param {string[]} [options.ids] - only these notices
 * @param {Object} [deps]
 * @returns {Promise<number>} how many this call marked
 */
export async function markNoticesSeen(ownerId, { ids } = {}, deps = {}) {
  const queue = deps.queue || getEventQueue();
  if (queue.available === false) return 0;
  const only = Array.isArray(ids) ? new Set(ids) : null;
  let marked = 0;
  for (const event of await queue.pendingOfOwner(ownerId, { type: NOTICE_EVENT_TYPE })) {
    if (only && !only.has(event.id)) continue;
    try {
      const result = await queue.claim(event, { outcome: 'drop', by: ownerId, reason: 'SEEN' });
      if (result.won) marked += 1;
    } catch (error) {
      logger.warn('Could not mark a notice seen', { component: COMPONENT, error: error.message });
    }
  }
  return marked;
}
