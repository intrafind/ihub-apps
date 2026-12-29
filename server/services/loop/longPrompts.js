// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * One very long prompt at a time (`oneLongPromptAtATime` of a model).
 *
 * A model server admits a request only when its whole prompt fits into the free
 * cache, and nothing overtakes the first one that does not. Two files of 130,000
 * tokens on one card then hold up every short question. With the setting, a
 * prompt from {@link LONG_PROMPT_TOKENS} on waits in iHub until the one before
 * it has its whole answer, because its cache is only free then.
 *
 * Counted per server, across all workers of an instance (`requestThrottler.js`).
 *
 * @module services/loop/longPrompts
 */
import { throttledRun } from '../../requestThrottler.js';
import { endpointThrottleId } from './endpointRoute.js';
import { estimateTranscriptTokens, messageText } from './contextTracker.js';

/** From how many tokens on a prompt counts as very long. */
export const LONG_PROMPT_TOKENS = 40_000;

// A queue of very long prompts can take longer than the usual ten minutes. After
// that a worker would start its own next to the one that is running.
const ONE_AT_A_TIME = { concurrency: 1, clusterWaitMs: 24 * 60 * 60 * 1000 };

/** @returns {boolean} Whether the messages are a very long prompt */
export function isLongPrompt(messages) {
  // One UTF-16 unit is at most 3 bytes, and a token has at least one byte:
  // most prompts need no counting.
  let chars = 0;
  for (const message of messages) chars += messageText(message).length;
  return (
    chars * 3 >= LONG_PROMPT_TOKENS && estimateTranscriptTokens(messages) >= LONG_PROMPT_TOKENS
  );
}

function abortError() {
  const error = new Error('Aborted while waiting for another very long prompt');
  error.name = 'AbortError';
  return error;
}

/** The place of one call among the very long prompts of its server. */
export class LongPromptPlace {
  constructor() {
    this._id = null;
    this._free = null;
  }

  /**
   * Wait for the place at the server of `model`. Keeps a place it already has
   * there, and gives back one at another server.
   *
   * @param {Object} model - The model as reached at the server in use
   * @param {AbortSignal} [signal]
   */
  async take(model, signal) {
    const id = `${endpointThrottleId(model)}#long`;
    if (this._id === id) return;
    this.release();
    const free = await new Promise((resolve, reject) => {
      const stop = () => reject(abortError());
      if (signal?.aborted) return stop();
      signal?.addEventListener('abort', stop, { once: true });
      throttledRun(
        id,
        () => {
          signal?.removeEventListener('abort', stop);
          // Stopped while it waited: the place goes to the next one at once.
          if (signal?.aborted) return undefined;
          return new Promise(done => resolve(done));
        },
        ONE_AT_A_TIME
      ).catch(reject);
    });
    this._id = id;
    this._free = free;
  }

  release() {
    this._free?.();
    this._id = null;
    this._free = null;
  }
}

/**
 * The place a call needs, or null when it needs none: the model does not ask
 * for it, or the prompt is not very long.
 *
 * @param {Object} model
 * @param {Array<Object>} messages
 * @returns {LongPromptPlace|null}
 */
export function longPromptPlace(model, messages) {
  return model.oneLongPromptAtATime === true && isLongPrompt(messages)
    ? new LongPromptPlace()
    : null;
}
