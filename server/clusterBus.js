// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Cross-worker message bus for cluster mode.
 *
 * ## Why this exists
 *
 * Chat streaming state is worker-local: `clients` and `activeRequests` in
 * `server/sse.js` are plain Maps in one process, and `actionTracker` is an
 * `EventEmitter` whose events never leave the process that emitted them. A
 * browser opens an SSE stream with `GET /api/apps/:appId/chat/:chatId` and then
 * POSTs prompts to the same path. If the GET lands on worker A and the POST on
 * worker B, worker B has no `clients` entry for that chat and the tokens go
 * nowhere.
 *
 * The original fix was to make sure that never happens — pin every connection
 * from one client to one worker (`server/clusterSticky.js`). That works only
 * when the primary can tell clients apart, and at the TCP layer the only
 * identity available is the peer address. Behind a reverse proxy or a
 * Kubernetes ingress every request shares one peer address, so all traffic
 * hashes to a single worker and the rest idle.
 *
 * This module removes the requirement instead of trying to satisfy it. Events
 * for a chat that this worker does not own are relayed to the worker that does,
 * so affinity becomes a performance detail rather than a correctness
 * precondition — which in turn lets the cluster distribute connections evenly.
 *
 * ## Shape
 *
 * Two primitives, both no-ops outside cluster mode so single-process runs
 * (`WORKERS=1`, tests, the binary build) behave exactly as before:
 *
 *  - **pub/sub** — `publish(type, payload)` fan-outs a message to every *other*
 *    worker; `subscribe(type, handler)` receives them. The primary is a dumb
 *    repeater and never interprets payloads.
 *
 *  - **presence** — `createPresenceMap(kind)` returns a `Map` that announces
 *    every `set`/`delete` to the primary, which mirrors the resulting
 *    key → workerId table into all other workers. That gives every worker a
 *    synchronous answer to "does some other worker hold the SSE stream for this
 *    chat?", which the request path needs before it decides to stream.
 *
 *  - **request/reply** — `request(type, payload, {route})` asks another worker a
 *    question and awaits its answer; `respond(type, handler)` answers. Built on
 *    pub/sub with correlation ids, so the primary stays a dumb repeater; the
 *    question carries the asker's worker id and the reply goes to it alone. Needed
 *    when the state cannot be replicated because reading it *mutates* it — a
 *    single-use OAuth authorization code has to be consumed on exactly one
 *    worker, so the worker holding it is asked to consume it rather than being
 *    told to hand out a copy (`server/utils/authorizationCodeStore.js`).
 *
 *  - **gather** — `gather(type, payload, {expected})` asks *every* other worker
 *    and collects all answers, where `request` keeps only the first. For
 *    questions each process answers about itself (its own memory, its own CPU),
 *    so no single worker can speak for the others. The primary can join in with
 *    `respondInPrimary`; it answers the asker directly instead of being asked
 *    through a worker.
 *
 * Presence is eventually consistent: an announcement takes one IPC hop to the
 * primary and one back out. A browser opens its chat stream and sends the
 * message right after, and under load that is not long enough — the primary
 * and the receiving worker are busy, and the message reaches a worker whose
 * mirror does not know the stream yet (#3674). `lookupRemote()` closes that
 * gap: on a miss it asks the primary, whose table is authoritative.
 *
 * ## Cost
 *
 * Relayed events cross the process boundary twice (producer → primary →
 * owner) and are JSON-serialised each way. Chat chunks are small and the
 * primary has no other work in round-robin mode, but this does put token
 * traffic through a single process. `getBusStats()` exposes the relay counters
 * so a deployment can see how much of its traffic is crossing workers. Most of
 * it is model text, so `RunStream` merges a stream's text deltas into one frame
 * per `DELTA_COALESCE_MS` window before they get here.
 *
 * Going cross-*pod* (Kubernetes replicas) needs the same interface backed by
 * Redis pub/sub instead of `process.send`. Keeping the transport behind
 * `publish`/`subscribe` is what makes that a drop-in later.
 */

import cluster from 'node:cluster';
import logger from './utils/logger.js';
import { Histogram, registerGauge, statRecord } from './telemetry/waitDiagnostics.js';
import { injectContext, runInCarrierContext } from './telemetry/spans.js';
import { recordClusterBusTimeout } from './telemetry/metrics.js';

/** Envelope marker so bus traffic never collides with other IPC messages. */
const ENVELOPE = '__ihubBus';

const MSG_PUBLISH = 'publish';
const MSG_PRESENCE_SET = 'presence:set';
const MSG_PRESENCE_SYNC = 'presence:sync';
const MSG_PRESENCE_BULK = 'presence:bulk';
const MSG_PRESENCE_REQUEST = 'presence:request';
const MSG_PRESENCE_LOOKUP = 'presence:lookup';
const MSG_PRESENCE_LOOKUP_REPLY = 'presence:lookup:reply';

/**
 * True when this process participates in a multi-worker cluster. Both the
 * primary and workers of a `WORKERS=1` run report false, so every export below
 * short-circuits into a no-op.
 */
let busActive = false;

/** type → Set<handler> for messages published by other workers. */
const subscribers = new Map();

/**
 * Mirror of ownership held by *other* workers: kind → Map<key, workerId>.
 * The local process never appears here — the primary does not echo a worker's
 * own announcements back to it — so `hasRemote()` means strictly "somewhere
 * else".
 */
const remoteOwnership = new Map();

/** Presence maps created in this worker, keyed by kind, for re-announcement. */
const presenceMaps = new Map();

/**
 * Kinds whose keys may be held by several workers at once.
 *
 * The default is exclusive, and it fits what presence was built for: one SSE
 * stream lives in one worker, one abort controller belongs to one turn. The
 * primary therefore keeps a single owner per key, and a second worker
 * announcing the same key takes it over.
 *
 * That is wrong for anything counted. `chat-durable` marks "a turn on this
 * chat must survive its client", and turns on one chat overlap by design —
 * `runTurn` supersedes rather than refuses — so two workers legitimately hold
 * the same chat. Under the exclusive rule the second worker's retraction
 * removed the mark while the first was still generating, and the next
 * disconnect relayed an abort that killed a live durable turn: the exact thing
 * durability exists to prevent, silently.
 */
const sharedKinds = new Set();

/**
 * type → handler for questions the primary answers about itself. Consulted by
 * the primary's repeater only; see `respondInPrimary`.
 */
const primaryResponders = new Map();

/** The primary's fan-out to every worker (`publishFromPrimary`); null outside the primary. */
let primaryBroadcast = null;

const stats = { published: 0, received: 0, presenceAnnounced: 0 };

// Per-type counters for `GET /api/admin/system/resources` (`diagnostics`).
// A type is a publish channel (`sse:event`, `quota:delta`, `x:reply`, …) or,
// for presence traffic, the message kind (`presence:sync`); a worker's own
// presence announcements are counted per presence kind (`presence:sse`).
// One Map lookup and an increment per message; nothing is allocated.
const busTypeRecord = () => ({ published: 0, received: 0, relayed: 0, broadcasts: 0 });
const busType = type => statRecord('busTypes', type, busTypeRecord);
const requestRecord = () => ({
  count: 0,
  nullReplies: 0,
  timeouts: 0,
  unsent: 0,
  latency: new Histogram()
});
const gatherRecord = () => ({
  count: 0,
  replies: 0,
  fullTimeouts: 0,
  latency: new Histogram()
});
const lookupRecord = () => ({
  count: 0,
  mirrorHits: 0,
  hits: 0,
  misses: 0,
  timeouts: 0,
  latency: new Histogram()
});

function remoteBucket(kind) {
  let bucket = remoteOwnership.get(kind);
  if (!bucket) {
    bucket = new Map();
    remoteOwnership.set(kind, bucket);
  }
  return bucket;
}

/**
 * Send one IPC message and log, never throw, when it cannot be delivered.
 *
 * The callback is what makes this safe. Sending on a closed channel does not
 * throw: without a callback Node emits the error asynchronously on the
 * process object, where nothing listens, so it becomes an uncaught exception
 * and the sender exits. A worker's channel closes before the worker counts as
 * dead (`isDead()`), so the primary still routes to a worker that has just
 * crashed — and an out-of-memory worker used to take the primary, and with it
 * the whole pod, down with it. The catch covers what does throw synchronously
 * (a message that cannot be serialised).
 *
 * Losing a message to a process that is going away is the same outcome as that
 * process dying a moment earlier, so it is logged and dropped.
 *
 * @param {{send: Function}} target - A cluster Worker, or `process` in a worker.
 * @param {object} message
 * @param {string} failure - Log message when delivery fails.
 * @param {object} [fields] - Extra log fields.
 * @returns {boolean} False if the message was not handed to the channel.
 */
function sendSafely(target, message, failure, fields = {}) {
  const warn = error =>
    logger.warn({ component: 'ClusterBus', message: failure, ...fields, error: error.message });
  try {
    return target.send(message, error => {
      if (error) warn(error);
    });
  } catch (error) {
    warn(error);
    return false;
  }
}

function sendToPrimary(message) {
  if (!busActive || typeof process.send !== 'function') return false;
  return sendSafely(process, { [ENVELOPE]: true, ...message }, 'Failed to send message to primary');
}

// ---------------------------------------------------------------------------
// Primary side
// ---------------------------------------------------------------------------

/**
 * Start the repeater in the primary process.
 *
 * The primary holds the authoritative ownership table so that a worker forked
 * to replace a crashed one can ask for a snapshot instead of starting blind,
 * and so that a dead worker's entries can be retracted cluster-wide.
 *
 * @param {object} options
 * @param {() => Array} options.getWorkers - Current live workers.
 */
export function initPrimaryBus({ getWorkers }) {
  busActive = true;

  /** kind → Map<key, workerId> */
  const ownership = new Map();

  /**
   * Kinds this primary has seen announced as shared. Learned from the messages
   * rather than configured, because the primary never builds a presence map of
   * its own and so never calls `createPresenceMap`.
   */
  const sharedOwnKinds = new Set();

  /** Every worker currently holding `key` of `kind`, for either bucket shape. */
  const ownersOf = (kind, key) => {
    const held = ownership.get(kind)?.get(key);
    if (held === undefined) return [];
    return held instanceof Set ? [...held] : [held];
  };

  /** Deliver a bus message to one worker, if it is still alive. */
  const sendTo = (workerId, message) => {
    const target = getWorkers().find(w => w && w.id === workerId && !w.isDead?.());
    if (!target) return;
    sendSafely(target, { [ENVELOPE]: true, ...message }, 'Failed to send message to worker', {
      workerPid: target.process?.pid
    });
  };

  /**
   * Keep the one holder of a shared key whose answer just changed in step.
   *
   * A mirror answers "does a worker *other than me* hold this". When a second
   * worker takes a shared key, every mirror already says yes except the first
   * holder's, which had no one else to count; when holders drop back to one,
   * that last holder is the only mirror that must flip back to no. Without
   * this the first holder never learns that anyone joined it — a run watched
   * by two workers was only relayed when the producer was not the first one.
   */
  const syncSoleHolder = (kind, key, soleHolder, { owned, changedBy }) => {
    sendTo(soleHolder, {
      kind: MSG_PRESENCE_SYNC,
      ownKind: kind,
      key,
      owned,
      owner: changedBy,
      shared: true
    });
  };

  const broadcast = (message, exceptWorkerId = null) => {
    for (const worker of getWorkers()) {
      if (!worker || worker.isDead?.()) continue;
      if (exceptWorkerId !== null && worker.id === exceptWorkerId) continue;
      sendSafely(worker, { [ENVELOPE]: true, ...message }, 'Failed to forward message to worker', {
        workerPid: worker.process?.pid
      });
    }
  };
  primaryBroadcast = (type, payload) => {
    busType(type).broadcasts += 1;
    broadcast({ kind: MSG_PUBLISH, type, payload });
  };

  const snapshotFor = workerId => {
    const entries = [];
    for (const [kind, bucket] of ownership) {
      for (const key of bucket.keys()) {
        // One entry per key, naming any holder other than the asker: the
        // mirror is read as a boolean ("is this held somewhere else"), so
        // which of several holders it names does not matter.
        const other = ownersOf(kind, key).find(owner => owner !== workerId);
        if (other === undefined) continue;
        entries.push([kind, key, other]);
      }
    }
    return entries;
  };

  /**
   * Answer a question on a channel the primary registered with
   * `respondInPrimary`. The reply goes to the asker alone, shaped exactly like
   * a worker's reply, so the asker cannot tell who answered. The question is
   * still repeated to the workers afterwards — the primary answers *as well as*
   * them, not instead — unless it was asked `primaryOnly`.
   */
  const answerAsPrimary = (worker, message) => {
    // Every relayed chat chunk passes through here, so bail on the map lookup
    // before touching the payload.
    const handler = primaryResponders.get(message.type);
    if (!handler) return;
    const requestId = message.payload?.requestId;
    if (typeof requestId !== 'string') return;
    Promise.resolve()
      .then(() => handler(message.payload.payload))
      .then(reply => {
        if (reply === undefined || worker.isDead?.()) return;
        sendSafely(
          worker,
          {
            [ENVELOPE]: true,
            kind: MSG_PUBLISH,
            type: message.type + REPLY_SUFFIX,
            payload: { requestId, reply }
          },
          'Failed to send primary reply to worker',
          { workerPid: worker.process?.pid }
        );
      })
      .catch(error => {
        logger.warn({
          component: 'ClusterBus',
          message: 'Primary responder failed',
          type: message.type,
          error: error?.message || String(error)
        });
      });
  };

  cluster.on('message', (worker, message) => {
    if (!message || message[ENVELOPE] !== true) return;
    const relayStats = busType(message.type ?? message.kind);
    relayStats.relayed += 1;

    switch (message.kind) {
      case MSG_PUBLISH: {
        if (primaryResponders.size > 0) answerAsPrimary(worker, message);
        // A question only the primary can answer (quota counters): repeating it
        // to every worker would make each one deserialise and drop it.
        if (message.primaryOnly) break;
        // A reply names the worker that asked; nobody else holds its id.
        if (message.to !== undefined) {
          sendTo(message.to, message);
          break;
        }
        // A directed message names the presence entry that should receive it.
        // The primary is the only process that knows who owns what, so it can
        // deliver straight to that worker; chat token streams are the hot path
        // here and broadcasting them would make every other worker deserialise
        // and discard each chunk.
        const route = message.route;
        if (route) {
          // A shared kind has no single owner to route to, so it falls
          // through to the broadcast below rather than picking one arbitrarily.
          const held = sharedOwnKinds.has(route.kind)
            ? undefined
            : ownership.get(route.kind)?.get(route.key);
          const owner = held instanceof Set ? undefined : held;
          if (owner !== undefined && owner !== worker.id) {
            const target = getWorkers().find(w => w && w.id === owner && !w.isDead?.());
            if (target) {
              sendSafely(
                target,
                { [ENVELOPE]: true, ...message },
                'Failed to route message to owning worker',
                { workerPid: target.process?.pid }
              );
              break;
            }
          }
          // Owner unknown or gone: fall through to a broadcast rather than
          // dropping the message. The sender's view of presence may simply be
          // newer than the primary's, and a wasted fan-out beats a lost event.
        }
        relayStats.broadcasts += 1;
        broadcast(message, worker.id);
        break;
      }

      case MSG_PRESENCE_SET: {
        const bucket = ownership.get(message.ownKind) || new Map();
        ownership.set(message.ownKind, bucket);
        // A retraction of a shared key goes to every worker, the announcer
        // included: the announcer's own mirror can hold an entry naming a
        // *different* worker that held the key earlier, and nothing else would
        // ever clear it. An acquisition still skips the announcer, so a worker
        // never mirrors itself as remote.
        let broadcastExcept = worker.id;
        if (message.shared) {
          sharedOwnKinds.add(message.ownKind);
          const owners = bucket.get(message.key) instanceof Set ? bucket.get(message.key) : null;
          if (message.owned) {
            const held = owners || new Set();
            bucket.set(message.key, held);
            if (held.has(worker.id)) break;
            const previous = [...held];
            held.add(worker.id);
            // Already announced by whoever got here first, so every other
            // mirror is right — except a lone first holder's, which now has
            // someone else to count.
            if (previous.length === 1) {
              syncSoleHolder(message.ownKind, message.key, previous[0], {
                owned: true,
                changedBy: worker.id
              });
            }
            if (previous.length > 0) break;
          } else {
            if (!owners || !owners.delete(worker.id)) break;
            // Somebody else still holds it. This is the case the exclusive
            // rule got wrong. The one remaining holder is now alone.
            if (owners.size === 1) {
              syncSoleHolder(message.ownKind, message.key, [...owners][0], {
                owned: false,
                changedBy: worker.id
              });
            }
            if (owners.size > 0) break;
            bucket.delete(message.key);
            broadcastExcept = null;
          }
        } else if (message.owned) {
          bucket.set(message.key, worker.id);
        } else if (bucket.get(message.key) === worker.id) {
          // Only the current owner may retract. Without this guard a slow
          // delete from a superseded connection would erase the registration
          // of a client that has already reconnected onto another worker.
          bucket.delete(message.key);
        } else {
          // Stale retraction from a worker that no longer owns the key —
          // nothing to broadcast.
          break;
        }
        broadcast(
          {
            kind: MSG_PRESENCE_SYNC,
            ownKind: message.ownKind,
            key: message.key,
            owned: message.owned,
            owner: worker.id,
            shared: message.shared === true
          },
          broadcastExcept
        );
        break;
      }

      case MSG_PRESENCE_REQUEST:
        sendSafely(
          worker,
          { [ENVELOPE]: true, kind: MSG_PRESENCE_BULK, entries: snapshotFor(worker.id) },
          'Failed to send presence snapshot to worker',
          { workerPid: worker.process?.pid }
        );
        break;

      case MSG_PRESENCE_LOOKUP: {
        const ownerOf = () => ownersOf(message.ownKind, message.key).find(id => id !== worker.id);
        const answer = owner => {
          const reply = {
            [ENVELOPE]: true,
            kind: MSG_PRESENCE_LOOKUP_REPLY,
            lookupId: message.lookupId,
            ownKind: message.ownKind,
            key: message.key,
            owner: owner ?? null
          };
          try {
            // The callback keeps a closed channel from becoming an uncaught exception (#3677).
            worker.send(reply, error => {
              if (error) logLookupReplyFailure(worker, error);
            });
          } catch (error) {
            logLookupReplyFailure(worker, error);
          }
        };
        const owner = ownerOf();
        // Not known yet: look once more after this poll phase. A primary that
        // was busy can find the owner's announcement and this lookup ready on
        // two channels at once and read the lookup first; by the check phase
        // it has read everything that was waiting.
        if (owner === undefined) setImmediate(() => answer(ownerOf()));
        else answer(owner);
        break;
      }

      default:
        break;
    }
  });

  const logLookupReplyFailure = (worker, error) =>
    logger.warn({
      component: 'ClusterBus',
      message: 'Failed to answer presence lookup',
      workerPid: worker.process?.pid,
      error: error.message
    });

  cluster.on('exit', worker => {
    // Retract everything the dead worker owned. Its SSE clients died with it;
    // leaving the entries in place would make other workers relay events into
    // a process that no longer exists, and the browser's reconnect would be
    // told a stream already exists somewhere.
    for (const [kind, bucket] of ownership) {
      for (const [key, held] of [...bucket]) {
        if (held instanceof Set) {
          // Only this worker's share goes; a key another worker also holds
          // stays held, which is the whole point of a shared kind.
          if (!held.delete(worker.id)) continue;
          if (held.size === 1) {
            syncSoleHolder(kind, key, [...held][0], { owned: false, changedBy: worker.id });
          }
          if (held.size > 0) continue;
          bucket.delete(key);
        } else {
          if (held !== worker.id) continue;
          bucket.delete(key);
        }
        broadcast({
          kind: MSG_PRESENCE_SYNC,
          ownKind: kind,
          key,
          owned: false,
          owner: worker.id,
          shared: held instanceof Set
        });
      }
    }
  });
}

// ---------------------------------------------------------------------------
// Worker side
// ---------------------------------------------------------------------------

/**
 * Join the bus from a worker process. Safe to call when not clustered; it
 * simply leaves the bus inactive and every other export stays a no-op.
 */
export function initWorkerBus() {
  if (!cluster.isWorker || typeof process.send !== 'function') return;
  busActive = true;

  process.on('message', message => {
    if (!message || message[ENVELOPE] !== true) return;
    busType(message.type ?? message.kind).received += 1;

    switch (message.kind) {
      case MSG_PUBLISH: {
        stats.received += 1;
        const handlers = subscribers.get(message.type);
        if (!handlers) return;
        for (const handler of handlers) {
          try {
            handler(message.payload);
          } catch (error) {
            logger.error({
              component: 'ClusterBus',
              message: 'Bus subscriber threw',
              type: message.type,
              error: error.message
            });
          }
        }
        break;
      }

      case MSG_PRESENCE_SYNC: {
        const bucket = remoteBucket(message.ownKind);
        if (message.owned) bucket.set(message.key, message.owner);
        // The primary only retracts a shared key once the last holder has let
        // go, so the message is authoritative whoever it names. The
        // owner-matching guard belongs to exclusive kinds, where it stops a
        // slow delete from erasing a registration that has already moved.
        else if (message.shared || bucket.get(message.key) === message.owner) {
          bucket.delete(message.key);
        }
        break;
      }

      case MSG_PRESENCE_BULK:
        for (const [kind, key, owner] of message.entries || []) {
          remoteBucket(kind).set(key, owner);
        }
        break;

      case MSG_PRESENCE_LOOKUP_REPLY: {
        const settle = pendingLookups.get(message.lookupId);
        if (!settle) break;
        pendingLookups.delete(message.lookupId);
        // Safe to mirror: the primary answered from its table, and anything that
        // changes this entry later (a retraction) reaches this worker after this
        // reply on the same channel, so the entry cannot outlive the stream.
        if (message.owner !== null) remoteBucket(message.ownKind).set(message.key, message.owner);
        settle(message.owner !== null);
        break;
      }

      default:
        break;
    }
  });

  // A replacement worker forked after a crash starts with an empty mirror while
  // the rest of the cluster is mid-flight. Pull the current table so its first
  // requests route correctly instead of falling back to non-streaming.
  sendToPrimary({ kind: MSG_PRESENCE_REQUEST });

  // Re-announce anything already registered locally. Only reachable if a
  // presence map was populated before the bus came up (init order changes,
  // tests), but cheap insurance against a silently invisible worker.
  for (const [kind, map] of presenceMaps) {
    for (const key of map.keys()) {
      sendToPrimary({
        kind: MSG_PRESENCE_SET,
        ownKind: kind,
        key,
        owned: true,
        shared: sharedKinds.has(kind)
      });
    }
  }
}

/**
 * Send a message from the primary to every live worker, where `subscribe`
 * handlers receive it as if a worker had published it. Answers false outside
 * the primary (or before `initPrimaryBus`), where nothing is sent.
 *
 * @param {string} type
 * @param {*} payload - Structured-cloneable
 * @returns {boolean}
 */
export function publishFromPrimary(type, payload) {
  if (!primaryBroadcast) return false;
  primaryBroadcast(type, payload);
  return true;
}

/** Whether cross-worker relaying is available in this process. */
export function isClusterBusActive() {
  return busActive;
}

/**
 * Send a message to the other workers. No-op outside cluster mode.
 *
 * @param {string} type - Subscriber channel.
 * @param {*} payload - Structured-cloneable payload.
 * @param {{kind: string, key: string}} [route] - Presence entry identifying the
 *   intended recipient. When given, the primary delivers only to the worker
 *   owning that entry, falling back to a broadcast if it does not know one.
 *   Omit to fan out to every other worker.
 * @param {object} [options]
 * @param {boolean} [options.primaryOnly=false] - Only the primary's responder
 *   sees the message; it is not repeated to the workers.
 * @param {number} [options.to] - Cluster worker id to deliver to, and only to.
 *   Replies use it to reach the asker; the route is then ignored.
 * @returns {boolean} Whether the message was handed to the primary.
 */
export function publish(type, payload, route, { primaryOnly = false, to } = {}) {
  if (!busActive) return false;
  const message = { kind: MSG_PUBLISH, type, payload, route };
  if (primaryOnly) message.primaryOnly = true;
  if (to !== undefined) message.to = to;
  const sent = sendToPrimary(message);
  if (sent) {
    stats.published += 1;
    busType(type).published += 1;
  }
  return sent;
}

/**
 * Register a handler for messages published by other workers.
 *
 * @param {string} type
 * @param {(payload: *) => void} handler
 * @returns {() => void} Unsubscribe.
 */
export function subscribe(type, handler) {
  let handlers = subscribers.get(type);
  if (!handlers) {
    handlers = new Set();
    subscribers.set(type, handlers);
  }
  handlers.add(handler);
  return () => handlers.delete(handler);
}

// ---------------------------------------------------------------------------
// Request / reply
// ---------------------------------------------------------------------------

/** Reply traffic for channel `t` rides on `t:reply`. */
const REPLY_SUFFIX = ':reply';

/** Correlation id → settle callback, for requests this worker is awaiting. */
const pendingRequests = new Map();

/** Correlation id → collect callback, for gathers this worker is awaiting. */
const pendingGathers = new Map();

/** Channels whose reply subscription has already been installed. */
const replyChannels = new Set();

let nextRequestId = 1;

/**
 * Correlation id. The pid makes it unique across the cluster, so a reply can
 * never settle a different worker's pending request.
 */
function newRequestId() {
  return `${process.pid}:${nextRequestId++}`;
}

function ensureReplyChannel(type) {
  if (replyChannels.has(type)) return;
  replyChannels.add(type);
  subscribe(type + REPLY_SUFFIX, message => {
    const id = message?.requestId;
    if (typeof id !== 'string') return;
    // Replies are addressed to the asker (`replyTo`), so the id is ours.
    const collect = pendingGathers.get(id);
    if (collect) {
      collect(message.reply);
      return;
    }
    const settle = pendingRequests.get(id);
    if (!settle) return;
    pendingRequests.delete(id);
    settle(message.reply);
  });
}

/**
 * Ask another worker a question and await its answer.
 *
 * Resolves with `null` rather than rejecting when no answer arrives — every
 * caller treats "nobody answered" the same as "the thing is not there", and a
 * rejection mid-request would need a try/catch at each call site just to avoid
 * turning a missing entry into a 500.
 *
 * @param {string} type - Channel; the responder must use the same one.
 * @param {*} payload - Structured-cloneable request payload.
 * @param {object} [options]
 * @param {{kind: string, key: string}} [options.route] - Presence entry naming
 *   the worker that should answer. Without it the question is broadcast and any
 *   worker may answer, so the first reply wins.
 * @param {number} [options.timeoutMs=1500] - How long to wait before giving up.
 * @param {boolean} [options.primaryOnly=false] - Ask only the primary's
 *   `respondInPrimary` handler; the workers never see the question.
 * @returns {Promise<*|null>} The responder's reply, or null on timeout / outside
 *   cluster mode, where there is no other worker to ask.
 */
export function request(type, payload, { route, timeoutMs = 1500, primaryOnly = false } = {}) {
  if (!busActive) return Promise.resolve(null);

  ensureReplyChannel(type);
  const requestId = newRequestId();
  const diag = statRecord('busRequests', type, requestRecord);
  diag.count += 1;
  const startedAt = performance.now();

  return new Promise(resolve => {
    const timer = setTimeout(() => {
      pendingRequests.delete(requestId);
      diag.timeouts += 1;
      recordClusterBusTimeout('request');
      logger.warn({
        component: 'ClusterBus',
        message: 'Cross-worker request timed out',
        type,
        timeoutMs
      });
      resolve(null);
    }, timeoutMs);
    // A pending question must never hold the event loop open during shutdown.
    timer.unref?.();

    pendingRequests.set(requestId, reply => {
      clearTimeout(timer);
      diag.latency.record(performance.now() - startedAt);
      if (reply === undefined || reply === null) diag.nullReplies += 1;
      resolve(reply === undefined ? null : reply);
    });

    if (
      !publish(
        type,
        // `trace`: the asker's trace context, so the answering worker's spans join it.
        { requestId, payload, replyTo: cluster.worker?.id, trace: injectContext() },
        route,
        { primaryOnly }
      )
    ) {
      clearTimeout(timer);
      pendingRequests.delete(requestId);
      diag.unsent += 1;
      resolve(null);
    }
  });
}

/**
 * Ask every other process a question and collect all of their answers.
 *
 * Where `request` settles on the first reply, this keeps listening until
 * `expected` replies have arrived or `timeoutMs` has passed, whichever comes
 * first, and resolves with whatever it has. A process that stays silent is
 * simply missing from the result; the caller decides whether that matters.
 * Never rejects.
 *
 * @param {string} type - Channel; responders use `respond` / `respondInPrimary`.
 * @param {*} payload - Structured-cloneable request payload.
 * @param {object} [options]
 * @param {number} [options.expected] - Replies to wait for before resolving
 *   early. Without it the gather always runs for the full timeout.
 * @param {number} [options.timeoutMs=1000] - Upper bound on the wait.
 * @returns {Promise<Array<*>>} Replies in arrival order; empty outside cluster
 *   mode, where there is nobody else to ask.
 */
export function gather(type, payload, { expected, timeoutMs = 1000 } = {}) {
  if (!busActive) return Promise.resolve([]);

  ensureReplyChannel(type);
  const requestId = newRequestId();
  const replies = [];
  const diag = statRecord('busGathers', type, gatherRecord);
  diag.count += 1;
  const startedAt = performance.now();

  return new Promise(resolve => {
    const finish = () => {
      clearTimeout(timer);
      pendingGathers.delete(requestId);
      diag.replies += replies.length;
      diag.latency.record(performance.now() - startedAt);
      resolve(replies);
    };
    const timer = setTimeout(() => {
      diag.fullTimeouts += 1;
      // Without `expected` a gather always runs to its timeout; with it, a
      // timeout means a worker stayed silent.
      if (Number.isFinite(expected)) recordClusterBusTimeout('gather');
      finish();
    }, timeoutMs);
    timer.unref?.();

    pendingGathers.set(requestId, reply => {
      if (reply !== undefined) replies.push(reply);
      if (Number.isFinite(expected) && replies.length >= expected) finish();
    });

    if (
      !publish(type, { requestId, payload, replyTo: cluster.worker?.id, trace: injectContext() })
    ) {
      finish();
    }
  });
}

/**
 * Let the primary answer `gather()` / `request()` calls on a channel about
 * itself. The primary never runs request handlers of its own otherwise, so
 * without this it is invisible to questions like "how much memory does each
 * process use", even though it is one of the processes.
 *
 * Register in the primary process; the repeater started by `initPrimaryBus`
 * consults it. A handler returning `undefined` sends no reply, as with
 * `respond`.
 *
 * @param {string} type - Channel; must match the asker's.
 * @param {(payload: *) => *|Promise<*>} handler
 * @returns {() => void} Unregister.
 */
export function respondInPrimary(type, handler) {
  primaryResponders.set(type, handler);
  return () => {
    if (primaryResponders.get(type) === handler) primaryResponders.delete(type);
  };
}

/**
 * Answer `request()` calls on a channel.
 *
 * A handler returning `undefined` sends **no reply**. That is what makes a
 * broadcast question safe: when the primary does not know who owns the routed
 * key it falls back to a fan-out, and every worker that does not hold the thing
 * stays silent instead of racing a `null` ahead of the real owner's answer.
 * Return an explicit wrapper (e.g. `{ data: null }`) to say "I own this and the
 * answer is nothing".
 *
 * @param {string} type - Channel; must match the requester's.
 * @param {(payload: *) => *|Promise<*>} handler - Returns the reply, or
 *   `undefined` to stay silent.
 * @returns {() => void} Unsubscribe.
 */
export function respond(type, handler) {
  return subscribe(type, async message => {
    const requestId = message?.requestId;
    if (typeof requestId !== 'string') return;

    let reply;
    try {
      reply = await runInCarrierContext(message.trace, () => handler(message.payload));
    } catch (error) {
      logger.error({
        component: 'ClusterBus',
        message: 'Cross-worker request handler threw',
        type,
        error: error?.message || String(error)
      });
      return;
    }

    if (reply === undefined) return;
    // Straight back to the asker; without `replyTo` every other worker would
    // receive, parse and drop the reply.
    publish(type + REPLY_SUFFIX, { requestId, reply }, undefined, { to: message.replyTo });
  });
}

/**
 * A `Map` that publishes its membership to the rest of the cluster.
 *
 * Subclassing rather than hooking the call sites is deliberate: `clients` is
 * mutated from the SSE channel helper, the inactive-client sweep, the stop
 * route and the write-failure teardown in `sse.js`. Any of those missing an
 * announcement would leave a phantom registration, so ownership is derived
 * from the mutation itself and cannot drift.
 *
 * @param {string} kind - Namespace, e.g. `'sse'` or `'request'`.
 */
export function createPresenceMap(kind, { shared = false } = {}) {
  if (shared) sharedKinds.add(kind);
  const announceStats = busType(`presence:${kind}`);
  class PresenceMap extends Map {
    set(key, value) {
      const isNew = !super.has(key);
      const result = super.set(key, value);
      if (isNew && busActive) {
        stats.presenceAnnounced += 1;
        announceStats.published += 1;
        sendToPrimary({ kind: MSG_PRESENCE_SET, ownKind: kind, key, owned: true, shared });
      }
      return result;
    }

    delete(key) {
      const existed = super.delete(key);
      if (existed && busActive) {
        announceStats.published += 1;
        sendToPrimary({ kind: MSG_PRESENCE_SET, ownKind: kind, key, owned: false, shared });
      }
      return existed;
    }

    clear() {
      if (busActive) {
        for (const key of super.keys()) {
          sendToPrimary({ kind: MSG_PRESENCE_SET, ownKind: kind, key, owned: false, shared });
        }
      }
      return super.clear();
    }
  }

  const map = new PresenceMap();
  presenceMaps.set(kind, map);
  return map;
}

/**
 * Whether another worker holds `key` for `kind`. Always false outside cluster
 * mode, where "another worker" does not exist.
 */
export function hasRemote(kind, key) {
  if (!busActive) return false;
  return remoteOwnership.get(kind)?.has(key) === true;
}

/** Lookup id → settle callback, for `lookupRemote` calls awaiting the primary. */
const pendingLookups = new Map();
let nextLookupId = 1;

/**
 * Whether another worker holds `key` for `kind`, asking the primary when this
 * worker's mirror says no.
 *
 * The mirror lags: an entry another worker registered a moment ago may not
 * have reached this one yet. Where acting on a stale "no" loses something —
 * a chat turn whose stream opened just before its message arrived would send
 * every frame nowhere — ask the primary, which holds the authoritative table.
 * A "yes" is also written to the mirror, so `hasRemote()` and relaying agree
 * with it from the next call on.
 *
 * @param {string} kind
 * @param {string} key
 * @param {object} [options]
 * @param {number} [options.timeoutMs=1000] - How long to wait for the primary;
 *   no answer counts as "not held".
 * @returns {Promise<boolean>} Always false outside cluster mode.
 */
export function lookupRemote(kind, key, { timeoutMs = 1000 } = {}) {
  if (!busActive) return Promise.resolve(false);
  const diag = statRecord('busLookups', kind, lookupRecord);
  diag.count += 1;
  if (hasRemote(kind, key)) {
    diag.mirrorHits += 1;
    return Promise.resolve(true);
  }
  const lookupId = nextLookupId++;
  const startedAt = performance.now();
  return new Promise(resolve => {
    const timer = setTimeout(() => {
      pendingLookups.delete(lookupId);
      diag.timeouts += 1;
      recordClusterBusTimeout('request');
      logger.warn({
        component: 'ClusterBus',
        message: 'Presence lookup timed out',
        kind,
        timeoutMs
      });
      resolve(false);
    }, timeoutMs);
    timer.unref?.();
    pendingLookups.set(lookupId, held => {
      clearTimeout(timer);
      diag.latency.record(performance.now() - startedAt);
      if (held) diag.hits += 1;
      else diag.misses += 1;
      resolve(held);
    });
    if (!sendToPrimary({ kind: MSG_PRESENCE_LOOKUP, ownKind: kind, key, lookupId })) {
      clearTimeout(timer);
      pendingLookups.delete(lookupId);
      resolve(false);
    }
  });
}

/**
 * Relay counters and the presence kinds this process declared shared, for
 * diagnostics — and so a test can assert that a counted concept was actually
 * declared as one. Getting that wrong is invisible at runtime until two
 * workers hold the same key.
 */
export function getBusStats() {
  return { ...stats, active: busActive, sharedKinds: [...sharedKinds].sort() };
}

registerGauge('busPendingRequests', () => pendingRequests.size);
registerGauge('busPendingGathers', () => pendingGathers.size);
registerGauge('busPendingLookups', () => pendingLookups.size);

/** Test seam: drop all bus state so a suite can rebuild it. */
export function resetClusterBusForTests() {
  busActive = false;
  subscribers.clear();
  remoteOwnership.clear();
  presenceMaps.clear();
  pendingRequests.clear();
  pendingGathers.clear();
  primaryResponders.clear();
  primaryBroadcast = null;
  replyChannels.clear();
  stats.published = 0;
  stats.received = 0;
  stats.presenceAnnounced = 0;
}
