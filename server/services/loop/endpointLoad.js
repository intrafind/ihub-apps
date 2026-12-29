// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Which endpoint of a model takes the next call, by how many calls each has
 * running (`services/loop/endpointRoute.js` ranks them and knows their health).
 *
 * The primary process decides for all workers, because only it can see every
 * running call: counted per worker, an endpoint would look free to each of
 * them. Outside cluster mode, and when the primary does not answer, this
 * process decides from its own calls.
 *
 * A call counts from the choice to the end of its answer. That is longer than
 * its throttle slot, which a streamed call gives back when the response headers
 * arrive: vLLM sends those at once and is busy with the answer afterwards.
 *
 * A very long prompt that waits in iHub for its turn (`longPrompts.js`) takes no
 * place on its server until it starts: other chats must not leave because of it.
 *
 * A chat that had to leave its full endpoint stays on the new one, whose
 * cache now holds its history, instead of going back as soon as a place is
 * free. The primary remembers this next to the counts it holds anyway. Several
 * iHub instances (pods) do not share it: they agree on a chat's first choice,
 * not on where it moved.
 *
 * Imported by `server.js` before the cluster forks, so the primary answers.
 *
 * @module services/loop/endpointLoad
 */
import cluster from 'node:cluster';
import { isClusterBusActive, request, respondInPrimary } from '../../clusterBus.js';
import { registerGauge } from '../../telemetry/waitDiagnostics.js';

const TAKE_CHANNEL = 'model-endpoint:take';
const START_CHANNEL = 'model-endpoint:start';
const RELEASE_CHANNEL = 'model-endpoint:release';
const TIMEOUT_MS = 1500;

/** How many moved chats are remembered; the longest unused one goes first. */
const MAX_MOVED_CHATS = 10_000;

/** Running calls: ticket → { endpoint, chat, pid, waiting }. */
const running = new Map();
/** Chats away from their first choice: `model\nchat` → url. */
const moved = new Map();

registerGauge('modelEndpointCalls', () => running.size);

let nextTicket = 1;

function countRunning(matches) {
  let count = 0;
  for (const call of running.values()) if (matches(call)) count += 1;
  return count;
}

function rememberMove(chat, url, home) {
  moved.delete(chat);
  if (url === home) return;
  moved.set(chat, url);
  if (moved.size > MAX_MOVED_CHATS) moved.delete(moved.keys().next().value);
}

/**
 * Pick the endpoint for a call and count the call there.
 *
 * @param {Object} ask
 * @param {string} ask.modelId
 * @param {string} ask.key - The chat (or run) the call belongs to
 * @param {string} ask.home - The chat's first choice among all endpoints
 * @param {Array<{url: string, limit: number|null}>} ask.candidates - Those that may take the
 *   call, in the chat's order; `limit` null for none
 * @param {string} ask.ticket
 * @param {number} ask.pid
 * @param {boolean} [ask.waits] - The call waits in iHub before it uses its server
 * @returns {{url: string}}
 */
function take({ modelId, key, home, candidates, ticket, pid, waits = false }) {
  const chat = `${modelId}\n${key}`;
  const endpointOf = url => `${modelId}\n${url}`;
  const stayed = candidates.find(candidate => candidate.url === moved.get(chat));
  const order = stayed ? [stayed, ...candidates.filter(c => c !== stayed)] : candidates;
  const hasRoom = ({ url, limit }) =>
    !(limit >= 1) ||
    countRunning(call => !call.waiting && call.endpoint === endpointOf(url)) < limit;
  // Everything full: the chat's own endpoint, where its history is cached.
  const chosen = order.find(hasRoom) || order[0];
  // A second call beside a running one (a sub-agent) overflows without taking
  // the chat along: the chat's history is still where the running one is.
  const overflow =
    chosen !== order[0] &&
    countRunning(call => call.chat === chat && call.endpoint === endpointOf(order[0].url)) > 0;
  if (!overflow) rememberMove(chat, chosen.url, home);
  running.set(ticket, { endpoint: endpointOf(chosen.url), chat, pid, waiting: waits });
  return { url: chosen.url };
}

/** The call of a ticket no longer waits: it uses its server from now on. */
function start(ticket) {
  const call = running.get(ticket);
  if (call) call.waiting = false;
  return { started: Boolean(call) };
}

if (cluster.isPrimary) {
  respondInPrimary(TAKE_CHANNEL, ask => take(ask));
  respondInPrimary(START_CHANNEL, ({ ticket } = {}) => start(ticket));
  respondInPrimary(RELEASE_CHANNEL, ({ ticket } = {}) => ({ released: running.delete(ticket) }));
  // A worker that died never releases its calls.
  cluster.on('exit', worker => {
    const pid = worker.process?.pid;
    for (const [ticket, call] of running) if (call.pid === pid) running.delete(ticket);
  });
}

/**
 * Pick the endpoint for a call, see {@link take}. Call `release` when the
 * answer ended; calling it again does nothing. A call that `waits` calls
 * `start` when it no longer does.
 *
 * @param {{modelId: string, key: string, home: string, candidates: Array<Object>,
 *   waits?: boolean}} ask
 * @returns {Promise<{url: string, start: () => void, release: () => void}>}
 */
export async function takeEndpoint(ask) {
  const ticket = `${process.pid}:${nextTicket++}`;
  const call = { ...ask, ticket, pid: process.pid };
  if (isClusterBusActive() && !cluster.isPrimary) {
    const options = { timeoutMs: TIMEOUT_MS, primaryOnly: true };
    const answer = await request(TAKE_CHANNEL, call, options);
    // Also without an answer: a late one may have counted the call.
    const release = () => void request(RELEASE_CHANNEL, { ticket }, options);
    if (answer?.url) {
      const started = () => void request(START_CHANNEL, { ticket }, options);
      return { url: answer.url, start: started, release };
    }
    release();
  }
  return {
    url: take(call).url,
    start: () => void start(ticket),
    release: () => running.delete(ticket)
  };
}

/** Tests only: forget running calls and moved chats. */
export function resetEndpointLoadForTests() {
  running.clear();
  moved.clear();
}
