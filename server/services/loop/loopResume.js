// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The one resume shape of the agent loop (`AgentLoop.run({ resume })`).
 *
 * A turn that stopped and goes on (a person approved a call, a connection was
 * made) hands the loop the transcript to continue and the calls in it that
 * have no result yet:
 *
 * ```js
 * resume: {
 *   messages,                                   // the transcript to continue
 *   pendingCalls: [{ call, disposition, result? }]
 * }
 * ```
 *
 * `call` is the call as the model made it (`{ id, type: 'function', function:
 * { name, arguments } }`, the arguments as JSON text), `disposition` says what
 * the loop does with it (`contracts/loop.js` `RESUME_DISPOSITIONS`): `run` runs
 * it with its arguments, `result` puts `result` in its place and runs nothing.
 *
 * The loop reads two older shapes too, which the legacy workflow path still
 * hands it (its prompt node is frozen, `workflow-legacy-frozen.test.js`, and
 * `services/workflow/questionPause.js` builds them):
 *
 * - `{ toolCall, args }`: one call a person approved, run with `args`;
 * - `{ toolCalls: [{ toolCall, args }, …] }`: the calls of a connect, in order.
 *
 * Both read as calls with the disposition `run`.
 *
 * @module services/loop/loopResume
 */
import { RESUME_DISPOSITIONS } from './contracts/loop.js';

/**
 * The arguments of a call: the JSON object its `function.arguments` holds, or
 * an empty object.
 *
 * @param {Object} call
 * @returns {Object}
 */
function argumentsOf(call) {
  const raw = call?.function?.arguments;
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) return raw;
  if (typeof raw !== 'string' || raw.trim() === '') return {};
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

/** A call of an older shape (`{ toolCall, args }`) as a pending call that runs. */
function legacyCall(entry) {
  const call = entry?.toolCall;
  if (!call?.id || !call.function?.name) return null;
  return {
    call,
    disposition: 'run',
    args: entry.args && typeof entry.args === 'object' ? entry.args : {}
  };
}

/** A pending call of the current shape, with its arguments read once. */
function pendingCall(entry) {
  const call = entry?.call;
  if (!call?.id || !call.function?.name) return null;
  if (!RESUME_DISPOSITIONS.includes(entry.disposition)) return null;
  return {
    call,
    disposition: entry.disposition,
    args: argumentsOf(call),
    ...(entry.disposition === 'result' ? { result: entry.result } : {}),
    // A result a guardrail masked when the tool ran (#4434).
    ...(entry.disposition === 'result' &&
    Array.isArray(entry.guardrailMask) &&
    entry.guardrailMask.length
      ? { guardrailMask: entry.guardrailMask.filter(id => typeof id === 'string') }
      : {})
  };
}

/**
 * Read the `resume` of a loop request, in any of the shapes the loop accepts.
 *
 * A call without an id or a name, or with a disposition the loop does not
 * know, is left out: the loop cannot place its result.
 *
 * @param {unknown} resume - What the request hands in; anything other than an object reads as no resume
 * @returns {{messages: Array|null, pendingCalls: Array<{call: Object, disposition: string,
 *   args: Object, result?: unknown}>}} `messages` is null when the resume names
 *   no transcript of its own (the request's `messages` are the transcript)
 */
export function readResume(resume) {
  if (!resume || typeof resume !== 'object') return { messages: null, pendingCalls: [] };
  const messages = Array.isArray(resume.messages) ? resume.messages : null;
  let entries;
  if (Array.isArray(resume.pendingCalls)) entries = resume.pendingCalls.map(pendingCall);
  else if (Array.isArray(resume.toolCalls)) entries = resume.toolCalls.map(legacyCall);
  else if (resume.toolCall) entries = [legacyCall(resume)];
  else entries = [];
  return { messages, pendingCalls: entries.filter(Boolean) };
}

/**
 * A pending call that runs: the call as the model made it, with the arguments
 * it runs with as its JSON text.
 *
 * @param {{id: string, name: string, args?: Object}} call
 * @returns {{call: Object, disposition: 'run'}}
 */
export function callToRun({ id, name, args }) {
  return {
    call: {
      id,
      type: 'function',
      function: { name, arguments: JSON.stringify(args || {}) }
    },
    disposition: 'run'
  };
}

/**
 * A pending call whose result is known: it runs no more.
 *
 * @param {{id: string, name: string, args?: Object}} call
 * @param {unknown} result - The result the model gets for it
 * @returns {{call: Object, disposition: 'result', result: unknown}}
 */
export function callWithResult({ id, name, args }, result) {
  return { ...callToRun({ id, name, args }), disposition: 'result', result };
}
