// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Whether a run of an agent goes in circles: it makes the same call with the
 * same arguments again and again, or it goes on for half of its rounds without
 * a result it has not seen before.
 *
 * The watch lives as long as the run and in its process only. It keeps hashes,
 * never an argument or a result, and stores nothing. It tells who listens and
 * never stops a run: only limits do.
 *
 * @module services/agents/circleWatch
 */
import { createHash } from 'node:crypto';
import { currentAgentSettings } from './agentSettings.js';
import { runAgentIdOf } from './runAgentRef.js';
import logger from '../../utils/logger.js';

/** Fewer rounds than this without a new result say nothing, whatever the limit is. */
const MIN_ROUNDS_WITHOUT_RESULT = 5;

const listeners = new Set();

/**
 * @param {(found: {runId: string, agentId: string, cause: string}) => void} fn
 * @returns {() => void} Stop listening.
 */
export function onCircling(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

/** The value with its keys in order, so two spellings of the same arguments are the same. */
function ordered(value) {
  if (Array.isArray(value)) return value.map(ordered);
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(
    Object.keys(value)
      .sort((a, b) => (a < b ? -1 : 1))
      .map(key => [key, ordered(value[key])])
  );
}

const hashOf = value =>
  createHash('sha256')
    .update(typeof value === 'string' ? value : JSON.stringify(ordered(value)) || '')
    .digest('base64url');

/**
 * The watch of one run.
 *
 * @param {Object} options
 * @param {number} options.sameCallTimes - The same call this often is a circle; 0 never.
 * @param {number} options.maxRounds - The rounds the run may use.
 * @returns {{note: (call: {toolId: string, args: *, result: *, round: number, acted?: boolean})
 *   => string|null}} `acted`: the call did something instead of reading; done for the first time
 *   it is progress, whatever it answered. `note` answers `same_call` or `no_new_result` once, null before and after.
 */
export function createCircleWatch({ sameCallTimes, maxRounds }) {
  const calls = new Map();
  const results = new Set();
  const patience = Math.max(MIN_ROUNDS_WITHOUT_RESULT, Math.ceil(maxRounds / 2));
  let lastNewRound = 0;
  let found = false;
  return {
    note({ toolId, args, result, round, acted = false }) {
      if (found || !sameCallTimes) return null;
      const call = hashOf([toolId, args ?? null]);
      const times = (calls.get(call) || 0) + 1;
      calls.set(call, times);
      const outcome = hashOf(result ?? '');
      if (!results.has(outcome) || (acted && times === 1)) lastNewRound = round;
      results.add(outcome);
      if (times >= sameCallTimes) found = 'same_call';
      else if (round - lastNewRound >= patience) found = 'no_new_result';
      return found || null;
    }
  };
}

/**
 * Note a tool call of a run on the agent loop, as it ended. Does nothing for a
 * run of no agent and never throws.
 *
 * @param {Object} ctx - The run context of the loop.
 * @param {{toolId: string, args: *, result: *, round: number, acted: boolean}} call
 */
export function watchForCircles(ctx, call) {
  try {
    const agentId = runAgentIdOf(ctx.refs);
    if (!agentId || listeners.size === 0) return;
    ctx.circles ??= createCircleWatch({
      sameCallTimes: currentAgentSettings().attention.sameCallTimes,
      maxRounds: ctx.policies.budgets.maxToolRounds
    });
    const cause = ctx.circles.note(call);
    if (cause) for (const fn of listeners) fn({ runId: ctx.runId, agentId, cause });
  } catch (error) {
    logger.warn('A tool call could not be checked for circles', {
      component: 'CircleWatch',
      error: error.message
    });
  }
}
