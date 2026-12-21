// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Follow-ups (#3197): a chat comes back to itself once, at a later time,
 * without the person. The model schedules one with `schedule_followup`; it is
 * stored as an event of the chat (`run/events/EventQueue.js`, type
 * `followup`) with its due time, its prompt and what cancels it.
 *
 * Who may: a real, interactive user with the permission for unattended work,
 * in a stored chat of their own. Never a guest or an anonymous user, a
 * temporary chat, a sub-agent's chat, or a scheduled run.
 *
 * Limits (`platform.followUps`, `followUpSettings.js`): how many follow-ups a
 * user has waiting (`maxPendingPerUser`), how far ahead and how soon
 * (`maxDelayDays`, `minDelayMinutes`), and how long a chain of follow-ups may
 * grow without a person's message (`maxChainLength`, and the run limit
 * `maxGenerations`).
 *
 * Taint: a follow-up scheduled by a run that read content from outside is
 * stored tainted and wakes a tainted run, whose external writes the taint gate
 * holds. Scheduling it in such a run needs a person's approval first
 * (`run/seams/taintGate.js`).
 *
 * Cancelling: the chat's owner cancels one (the tool, or
 * `DELETE /api/chats/{chatId}/events/{eventId}`), and a follow-up with
 * `cancelOn: user_message` is cancelled when the person writes in the chat
 * before it is due ({@link cancelOnUserMessage}). Each is a claim with the
 * outcome `cancel`: when the follow-up already started, the cancel loses and
 * the follow-up runs.
 *
 * Firing a due follow-up is not part of this module yet.
 *
 * @module services/followups/followUps
 */
import configCache from '../../configCache.js';
import logger from '../../utils/logger.js';
import { formatInstant, formatZonedIso, isValidTimezone } from '../scheduler/schedule.js';
import { getChatRepository } from '../chat/ChatRepository.js';
import { getEventQueue } from '../run/events/EventQueue.js';
import { isRunContext } from '../run/RunContext.js';
import { checkWake, wakeLimitsOf } from '../run/events/wakeLimits.js';
import { areFollowUpsConfigured, canUseFollowUps, followUpSettings } from './followUpSettings.js';
import { resolveFollowUpTime } from './followUpTime.js';

const COMPONENT = 'FollowUps';

/** The event type of a follow-up. */
export const FOLLOWUP_EVENT_TYPE = 'followup';

/** What may cancel a follow-up. */
export const FOLLOWUP_CANCEL_ON = Object.freeze(['user_message']);

/** Codes a follow-up tool call is refused with. */
export const FOLLOWUP_CODES = Object.freeze({
  NOT_AVAILABLE: 'NOT_AVAILABLE',
  PERMISSION_DENIED: 'PERMISSION_DENIED',
  INVALID: 'INVALID_INPUT',
  LIMIT: 'FOLLOWUP_LIMIT_REACHED',
  NOT_FOUND: 'FOLLOWUP_NOT_FOUND',
  NOT_PENDING: 'FOLLOWUP_NOT_PENDING'
});

/** The kind of chat a sub-agent works in (`ChatRepository` `DELEGATE_CHAT_KIND`). */
const DELEGATE_CHAT_KIND = 'delegate';

function refuse(code, message) {
  return { error: true, code, message };
}

/** The services a call uses; tests inject their own. */
function servicesOf(deps = {}) {
  return {
    queue: deps.queue || getEventQueue(),
    chats: deps.chats || getChatRepository(),
    platform: deps.platform || configCache.getPlatform?.() || {},
    features: deps.features || configCache.getFeatures?.() || {},
    configured: deps.configured,
    now: typeof deps.now === 'function' ? deps.now : Date.now,
    principalRefOf: typeof deps.principalRefOf === 'function' ? deps.principalRefOf : null,
    onScheduled: typeof deps.onScheduled === 'function' ? deps.onScheduled : null
  };
}

/**
 * Whether follow-ups are available to this user in this chat, and the chat.
 *
 * @returns {Promise<{ok: true, chat: Object, settings: Object} | {ok: false, refusal: Object}>}
 */
async function availableIn({ user, chatId, run }, services) {
  const configured =
    typeof services.configured === 'function'
      ? services.configured()
      : areFollowUpsConfigured(services.features, services.platform);
  if (!configured) {
    return {
      ok: false,
      refusal: refuse(FOLLOWUP_CODES.NOT_AVAILABLE, 'Follow-ups are not available.')
    };
  }
  if (!canUseFollowUps(user)) {
    return {
      ok: false,
      refusal: refuse(FOLLOWUP_CODES.PERMISSION_DENIED, 'This user may not schedule follow-ups.')
    };
  }
  // The taint rules hold only for a run on the run service: without its
  // context a follow-up could neither carry the run's taint nor count its chain.
  if (!isRunContext(run)) {
    return {
      ok: false,
      refusal: refuse(
        FOLLOWUP_CODES.NOT_AVAILABLE,
        'Follow-ups are not available while runs are switched off.'
      )
    };
  }
  if (
    user?.scheduledRun ||
    run.depth > 0 ||
    run.origin === 'schedule' ||
    run.origin === 'webhook'
  ) {
    return {
      ok: false,
      refusal: refuse(
        FOLLOWUP_CODES.NOT_AVAILABLE,
        'Follow-ups are only available in a chat with a person.'
      )
    };
  }
  const chat = typeof chatId === 'string' && chatId ? await services.chats.getChat(chatId) : null;
  if (
    !chat ||
    chat.ownerId !== user.id ||
    chat.temporary === true ||
    chat.kind === DELEGATE_CHAT_KIND
  ) {
    return {
      ok: false,
      refusal: refuse(
        FOLLOWUP_CODES.NOT_AVAILABLE,
        'Follow-ups are only available in a saved chat of your own.'
      )
    };
  }
  return { ok: true, chat, settings: followUpSettings(services.platform) };
}

/**
 * The generation of the follow-up a run schedules: one more than the run's
 * (a person's run is 0).
 */
function nextGenerationOf(run) {
  const own = Number.isInteger(run?.generation) && run.generation > 0 ? run.generation : 0;
  return own + 1;
}

/** What the model and the client see of a stored follow-up. */
export function followUpView(event, { timezone, language = 'en' } = {}) {
  const zone = isValidTimezone(timezone) ? timezone : 'UTC';
  return {
    id: event.id,
    dueAt: event.dueAt,
    dueAtLocal: formatZonedIso(event.dueAt, zone),
    dueAtFormatted: formatInstant(event.dueAt, zone, language),
    timezone: zone,
    prompt: typeof event.payload?.text === 'string' ? event.payload.text : '',
    cancelOn: event.cancelOn ? [event.cancelOn] : [],
    tainted: event.taint === true
  };
}

/**
 * Schedule a follow-up in a chat.
 *
 * @param {Object} params
 * @param {Object} params.user - the expanded principal of the run
 * @param {string} params.chatId
 * @param {Readonly<Object>|null} [params.run] - the run context of the calling run
 * @param {unknown} params.at - the time, see `followUpTime.js`
 * @param {unknown} params.prompt
 * @param {unknown} [params.cancelOn]
 * @param {string|null} [params.timezone] - the user's IANA zone
 * @param {string} [params.language]
 * @param {Object} [deps] - injected services (tests)
 * @returns {Promise<Object>} the follow-up, or `{ error: true, code, message }`
 */
export async function scheduleFollowUp(params = {}, deps = {}) {
  const services = servicesOf(deps);
  const { user, chatId, run = null } = params;
  const available = await availableIn({ user, chatId, run }, services);
  if (!available.ok) return available.refusal;
  const { chat, settings } = available;

  const prompt = typeof params.prompt === 'string' ? params.prompt.trim() : '';
  if (!prompt) return refuse(FOLLOWUP_CODES.INVALID, 'A follow-up needs a prompt.');
  if (prompt.length > settings.maxPromptLength) {
    return refuse(
      FOLLOWUP_CODES.INVALID,
      `The prompt is too long: at most ${settings.maxPromptLength} characters.`
    );
  }
  let cancelOn = null;
  if (params.cancelOn !== undefined && params.cancelOn !== null) {
    const list = Array.isArray(params.cancelOn) ? params.cancelOn : [params.cancelOn];
    if (list.some(item => !FOLLOWUP_CANCEL_ON.includes(item))) {
      return refuse(FOLLOWUP_CODES.INVALID, 'cancelOn takes only "user_message".');
    }
    cancelOn = list.length > 0 ? 'user_message' : null;
  }

  const now = services.now();
  const timezone = isValidTimezone(params.timezone) ? params.timezone : 'UTC';
  const time = resolveFollowUpTime(params.at, { now, timezone, settings });
  if (!time.ok) return refuse(time.code, time.message);

  const generation = nextGenerationOf(run);
  const wake = checkWake({
    generation,
    recentWakes: 0,
    limits: wakeLimitsOf(services.platform)
  });
  if (generation > settings.maxChainLength || !wake.ok) {
    return refuse(
      FOLLOWUP_CODES.LIMIT,
      'This chat has continued by itself as often as allowed without a message from the user.'
    );
  }
  const pending = await services.queue.pendingOfOwner(chat.ownerId, { type: FOLLOWUP_EVENT_TYPE });
  if (pending.length >= settings.maxPendingPerUser) {
    return refuse(
      FOLLOWUP_CODES.LIMIT,
      `The user has ${pending.length} follow-ups waiting, the most allowed.`
    );
  }

  // Whom the follow-up runs as when it fires: the job is claimed as this
  // reference, and the claim resolves the owner again against today's record.
  const principalRefOf =
    services.principalRefOf || (await import('../chat/chatTurnJob.js')).personPrincipalRef;
  const owner = principalRefOf(user, now);
  const event = await services.queue.create({
    chatId: chat.id,
    ownerId: chat.ownerId,
    type: FOLLOWUP_EVENT_TYPE,
    origin: 'followup',
    by: user.id,
    generation,
    taint: run?.taint === true,
    payload: {
      text: prompt,
      fields: {
        ...(run?.runId ? { scheduledByRun: String(run.runId) } : {}),
        timezone
      },
      owner
    },
    dueAt: time.dueAt.toISOString(),
    ...(cancelOn ? { cancelOn } : {})
  });
  // The source that fires follow-ups learns of it at once in this process
  // (another process finds it at its next look).
  try {
    if (services.onScheduled) services.onScheduled(event);
    else (await import('./followUpFire.js')).noteFollowUpScheduled(event);
  } catch (error) {
    logger.warn('The follow-up source was not told of a new follow-up', {
      component: COMPONENT,
      error: error.message
    });
  }
  logger.info('Follow-up scheduled', {
    component: COMPONENT,
    generation,
    tainted: event.taint === true
  });
  return {
    ...followUpView(event, { timezone, language: params.language }),
    message: 'The follow-up is scheduled. It runs in this chat at the time given.'
  };
}

/**
 * Cancel a pending follow-up of a chat on behalf of its owner.
 *
 * @param {Object} params
 * @param {Object} params.user
 * @param {string} params.chatId
 * @param {unknown} params.id - the follow-up's id
 * @param {Readonly<Object>|null} [params.run]
 * @param {Object} [deps]
 * @returns {Promise<Object>} `{ id, cancelled: true }`, or `{ error: true, code, message }`
 */
export async function cancelFollowUp(params = {}, deps = {}) {
  const services = servicesOf(deps);
  const { user, chatId, run = null } = params;
  const available = await availableIn({ user, chatId, run }, services);
  if (!available.ok) return available.refusal;
  const id = typeof params.id === 'string' ? params.id.trim() : '';
  const found = id ? await services.queue.find(chatId, id) : null;
  if (!found || found.event.type !== FOLLOWUP_EVENT_TYPE) {
    return refuse(FOLLOWUP_CODES.NOT_FOUND, 'There is no follow-up with this id in this chat.');
  }
  if (found.state !== 'pending') {
    return refuse(FOLLOWUP_CODES.NOT_PENDING, 'The follow-up already started or was cancelled.');
  }
  const result = await services.queue.claim(found.event, { outcome: 'cancel', by: user.id });
  if (!result.won) {
    return refuse(FOLLOWUP_CODES.NOT_PENDING, 'The follow-up already started or was cancelled.');
  }
  return { id: found.event.id, cancelled: true };
}

/**
 * The person wrote in the chat: cancel every pending follow-up of the chat
 * that asked for it (`cancelOn: user_message`). A follow-up that already
 * started keeps running: its claim was first.
 *
 * @param {Object} params
 * @param {string} params.chatId
 * @param {string|null} [params.by] - the person's id
 * @param {Object} [deps]
 * @returns {Promise<number>} how many were cancelled
 */
export async function cancelOnUserMessage({ chatId, by = null }, deps = {}) {
  const queue = deps.queue || getEventQueue();
  let cancelled = 0;
  const pending = await queue.entries(chatId, { state: 'pending', type: FOLLOWUP_EVENT_TYPE });
  for (const { event } of pending) {
    if (event.cancelOn !== 'user_message') continue;
    const result = await queue.claim(event, { outcome: 'cancel', by });
    if (result.won) cancelled += 1;
  }
  return cancelled;
}

/**
 * {@link cancelOnUserMessage} for a person's chat turn, while follow-ups are
 * on. Never fails the turn: a follow-up that could not be cancelled runs.
 *
 * @param {Object} params
 * @param {string} params.chatId
 * @param {string|null} [params.by]
 * @returns {Promise<void>}
 */
export async function cancelFollowUpsForTurn({ chatId, by = null }) {
  try {
    if (!areFollowUpsConfigured(configCache.getFeatures?.() || {}, configCache.getPlatform?.())) {
      return;
    }
    await cancelOnUserMessage({ chatId, by });
  } catch (error) {
    logger.warn('Could not cancel the follow-ups of a chat', {
      component: COMPONENT,
      error
    });
  }
}
