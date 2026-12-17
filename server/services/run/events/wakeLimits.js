// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * How far a chat may continue by itself (#3785): the limits on the events
 * that wake a run when no person typed them.
 *
 * - **Generation.** A person's message is generation 0. Every event no person
 *   typed is one more than the event or run that caused it
 *   (`envelope.js` `nextGeneration`): a sub-agent's report, the wake it causes,
 *   the next delegation and its report count up along the chain. A wake
 *   whose generation is above `platform.runs.maxGenerations` (3) does not
 *   start a run. A person's message starts the count again.
 * - **Rate.** A chat is woken at most `platform.runs.maxWakesPerChatPerHour`
 *   (10) times in any hour; 0 lets no event wake it.
 *
 * Over either limit the wake is refused with a reason code; the caller ends
 * the chat's waiting work as needing attention, with that reason. The rate is
 * counted in this server process ({@link WakeCounter}).
 *
 * @module services/run/events/wakeLimits
 */
import { runLimitSettings } from '../limits.js';

/** Why a wake was refused. */
export const WAKE_REFUSAL_CODES = Object.freeze({
  /** The chain of runs no person started is too long. */
  GENERATION: 'WAKE_GENERATION_LIMIT',
  /** The chat was woken too often in the last hour. */
  RATE: 'WAKE_RATE_LIMIT'
});

const HOUR_MS = 60 * 60 * 1000;

/**
 * The wake limits of the installation, defaults filled in.
 *
 * @param {Object} [platform] - platform config (default: the cached one)
 * @returns {{maxGenerations: number, maxWakesPerChatPerHour: number}}
 */
export function wakeLimitsOf(platform) {
  const settings = platform === undefined ? runLimitSettings() : runLimitSettings(platform);
  return {
    maxGenerations: settings.maxGenerations,
    maxWakesPerChatPerHour: settings.maxWakesPerChatPerHour
  };
}

/**
 * Whether a wake may start a run.
 *
 * @param {Object} params
 * @param {number} params.generation - the waking event's generation
 * @param {number} params.recentWakes - how often the chat was woken in the last hour
 * @param {{maxGenerations: number, maxWakesPerChatPerHour: number}} params.limits
 * @returns {{ok: true} | {ok: false, code: string}}
 */
export function checkWake({ generation, recentWakes, limits }) {
  const g = Number.isInteger(generation) && generation > 0 ? generation : 0;
  if (g > limits.maxGenerations) return { ok: false, code: WAKE_REFUSAL_CODES.GENERATION };
  if ((recentWakes || 0) >= limits.maxWakesPerChatPerHour) {
    return { ok: false, code: WAKE_REFUSAL_CODES.RATE };
  }
  return { ok: true };
}

/**
 * The wakes of each chat in the last hour, in this process.
 */
export class WakeCounter {
  /**
   * @param {Object} [options]
   * @param {() => number} [options.now]
   * @param {number} [options.maxChats=10000] - chats tracked at most; when
   *   full, a chat not tracked yet is refused rather than live history dropped
   */
  constructor({ now = Date.now, maxChats = 10_000 } = {}) {
    this.now = now;
    this.maxChats = maxChats;
    this.wakes = new Map();
  }

  /** Forget every chat whose wakes are all older than an hour. */
  prune() {
    const since = this.now() - HOUR_MS;
    for (const [chatId, wakes] of this.wakes) {
      if (!wakes.some(at => at > since)) this.wakes.delete(chatId);
    }
  }

  /** The chat's wakes in the last hour. */
  recent(chatId) {
    const since = this.now() - HOUR_MS;
    const kept = (this.wakes.get(chatId) || []).filter(at => at > since);
    if (kept.length) this.wakes.set(chatId, kept);
    else this.wakes.delete(chatId);
    return kept.length;
  }

  /**
   * Admit a wake of a chat: checked against the limits, and counted when it
   * may start a run.
   *
   * @param {string} chatId
   * @param {number} generation
   * @param {{maxGenerations: number, maxWakesPerChatPerHour: number}} [limits]
   * @returns {{ok: true} | {ok: false, code: string}}
   */
  admit(chatId, generation, limits = wakeLimitsOf()) {
    const decision = checkWake({ generation, recentWakes: this.recent(chatId), limits });
    if (!decision.ok) return decision;
    if (!this.wakes.has(chatId) && this.wakes.size >= this.maxChats) {
      this.prune();
      // Dropping a chat's live history would let it past its own limit.
      if (this.wakes.size >= this.maxChats) return { ok: false, code: WAKE_REFUSAL_CODES.RATE };
    }
    this.wakes.set(chatId, [...(this.wakes.get(chatId) || []), this.now()]);
    return decision;
  }
}

let counter = null;

/** The wake counter of this process. */
export function getWakeCounter() {
  if (!counter) counter = new WakeCounter();
  return counter;
}

/** Test hook: a counter of the test's own, or null for a new one. */
export function setWakeCounterForTests(next) {
  counter = next;
}
