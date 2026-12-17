// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Which run a chat has: one run per chat, decided by a create-only write
 * (claim by create, section 2.8 of the implementation plan; #3777).
 *
 * A claim is a small document in `chat-run-claims`, keyed `<chatId>__<seq>`
 * (zero-padded) and filed under the chat's owner:
 *
 *     { v, chatId, seq, runId, workerId, origin, inMemory?, eventKey?, at, ended? }
 *
 * It holds ids only, never message text. Whoever created the highest claim
 * may start a turn in the chat; nobody acts under a claim another process
 * created.
 *
 * - **Claim.** A post lists the chat's claims and reads the highest, n. When n
 *   has not ended, the chat is busy (`CHAT_BUSY`). Otherwise the post creates
 *   n+1 create-only and lists again: `EtagMismatchError`, or a higher seq in
 *   the second listing (the post then removes its own document), is busy as
 *   well, and such a post stores nothing. The creator of n+1 deletes the
 *   claims below n, so a chat keeps two small documents; a key pruned that way
 *   can be created again by a post that stalled for long, and the second
 *   listing covers that.
 * - **End.** A claim has ended when it carries `ended`. (a) When a job head
 *   exists under its run id, the claim ends with the job: the settle adds the
 *   mark, and a reader that finds the job final adds it too. An in-memory
 *   claim never reads a head: retargeted to a paused job it continues, the
 *   final head of that job is not its end. (b) Without a
 *   head (an in-memory job, a refused admission, a stop before the head was
 *   created) the creating process writes the mark itself; another process
 *   writes it only on the ground `exited` for the claim's `workerId` (the
 *   creator's process ended), never for its age. That is safe because only the
 *   creator could have created the head. A creator that is alive and stalled
 *   keeps the chat busy until it continues. The creating process knows which
 *   of its claims it still holds: one it let go of has ended for every reader
 *   in it, also when the write of the mark failed (the reader writes it).
 * - **An event's claim.** A turn an event starts (a follow-up) claims the chat
 *   with the event's key (`eventKey`): the claim belongs to the event, and
 *   whoever completes the event acts under it, whatever run id the attempt
 *   that runs has (`followups/followUpFire.js`). It ends when the event ended
 *   cancelled, or when the event names the run that consumed it and that job
 *   is final; until the event is claimed, it ends as a claim without a head.
 * - **Delete.** A chat's claims are deleted after the chat document (by its
 *   owner, by chat retention, by user deletion). A post reads the chat again
 *   after its create and removes a claim whose chat is gone.
 *
 * Adding `ended` is a plain write of the document with the mark added: the
 * mark is never taken away, so a write that is lost or repeated is harmless.
 *
 * `chat.activeRunId` stays as a derived field for lists and the client; no
 * decision reads it.
 *
 * @module services/chat/chatRunClaim
 */
import { RUNTIME_NAMESPACES } from '../../storage/namespaces.js';
import { EtagMismatchError } from '../../storage/errors.js';
import { getStorage } from '../../storage/bootstrap.js';
import logger from '../../utils/logger.js';
import { isValidId } from '../../utils/pathSecurity.js';

const COMPONENT = 'ChatRunClaim';

/** Where the claims live. */
export const CHAT_RUN_CLAIMS_NAMESPACE = RUNTIME_NAMESPACES.chatRunClaims;

/** Version of the claim document. */
export const CHAT_RUN_CLAIM_VERSION = 1;

/** The code of a post to a chat that has a run (`shared/apiErrors.js`). */
export const CHAT_BUSY = 'CHAT_BUSY';

/** Digits of a seq in its key: sorts as a number does. */
const SEQ_DIGITS = 8;

const SEQ_SUFFIX = new RegExp(`^\\d{${SEQ_DIGITS}}$`);

/**
 * The claims this process created and has not ended yet, as `<workerId> <runId>`.
 * A claim without a job head whose creator is this process has ended when it
 * is not here: the creator let go of it, even when the write of the mark
 * failed or never came (see {@link ChatRunClaims#hasEnded}).
 *
 * @type {Set<string>}
 */
const liveClaims = new Set();

function liveKey(workerId, runId) {
  return `${workerId} ${runId}`;
}

/** The key of claim `seq` of a chat. */
export function claimKey(chatId, seq) {
  return `${chatId}__${String(seq).padStart(SEQ_DIGITS, '0')}`;
}

/** The seq of a key of the chat, or null for a key of another chat. */
export function seqOfKey(chatId, key) {
  const prefix = `${chatId}__`;
  if (typeof key !== 'string' || !key.startsWith(prefix)) return null;
  const suffix = key.slice(prefix.length);
  return SEQ_SUFFIX.test(suffix) ? Number(suffix) : null;
}

/**
 * A chat that can hold claims: an id without the separator whose claim keys
 * the store accepts (the key adds the separator and the seq to the id).
 */
export function isClaimableChatId(chatId) {
  return (
    typeof chatId === 'string' &&
    chatId.length > 0 &&
    !chatId.includes('__') &&
    isValidId(claimKey(chatId, 0))
  );
}

/**
 * The claims of one installation.
 */
export class ChatRunClaims {
  /**
   * @param {Object} [options]
   * @param {Object} [options.documents] - The document facet; default the process-wide one
   * @param {string|(() => string)} [options.workerId] - This process (`<bootId>:<index>:<pid>`)
   * @param {(workerId: string) => Promise<'exited'|null>} [options.groundOf] - Whether the
   *   process of a worker id ended; default the run executor's answer
   * @param {(runId: string) => Promise<Object|null>} [options.readJob] - The job of a run id
   *   (`JobStore.read`); default the process-wide job store
   * @param {(eventKey: string) => Promise<Object|null>} [options.readEventClaim] - The claim of
   *   an event (`EventQueue.readClaim`); default the process-wide event queue
   * @param {() => number} [options.now]
   * @param {(point: string, info: Object) => (void|Promise<void>)} [options.pause] - Called at
   *   `chatClaim.afterList` (between the listing and the create) and `chatClaim.afterCreate`;
   *   tests stall a post there (`tests/helpers/stalledWriter.js`)
   */
  constructor({
    documents,
    workerId,
    groundOf,
    readJob,
    readEventClaim,
    now = Date.now,
    pause
  } = {}) {
    this._documents = documents || null;
    this._workerId = workerId || null;
    this._groundOf = groundOf || null;
    this._readJob = readJob || null;
    this._readEventClaim = readEventClaim || null;
    this._now = now;
    this._pause = typeof pause === 'function' ? pause : null;
  }

  get documents() {
    const documents = this._documents || getStorage()?.documents;
    if (!documents) throw new Error('Chat run claims need the storage provider');
    return documents;
  }

  /** This process. */
  async workerId() {
    if (typeof this._workerId === 'function') return this._workerId();
    if (this._workerId) return this._workerId;
    const { workerIdOf } = await import('../run/jobs/JobStore.js');
    return workerIdOf();
  }

  async _stall(point, info) {
    if (this._pause) await this._pause(point, info);
  }

  async _ground(workerId) {
    if (this._groundOf) return this._groundOf(workerId);
    const { getRunExecutor } = await import('../run/jobs/RunExecutor.js');
    const executor = getRunExecutor();
    return executor ? executor.groundOf(workerId) : null;
  }

  async _job(runId) {
    if (this._readJob) return this._readJob(runId);
    const { getJobStore, isJobRunId } = await import('../run/jobs/JobStore.js');
    if (!isJobRunId(runId)) return null;
    return getJobStore().read(runId);
  }

  async _eventClaim(eventKey) {
    if (this._readEventClaim) return this._readEventClaim(eventKey);
    const { getEventQueue } = await import('../run/events/EventQueue.js');
    return getEventQueue().readClaim({ key: eventKey });
  }

  /**
   * Whether the claim of a turn an event starts has ended, by what became of
   * the event: null when the event has no claim yet (the claim then ends as
   * one without a head).
   *
   * @returns {Promise<boolean|null>}
   */
  async _eventEnded(claim) {
    const eventClaim = await this._eventClaim(claim.data.eventKey);
    if (!eventClaim) return null;
    if (eventClaim.outcome !== 'fire') return true;
    if (eventClaim.endedAs?.state === 'cancelled') return true;
    if (!eventClaim.done) return false;
    const runId = eventClaim.doneRunId || eventClaim.runId;
    const job = runId ? await this._job(runId) : null;
    if (!job || job.headMissing) return false;
    const { isFinalState } = await import('../run/jobs/lease.js');
    return isFinalState(job.state);
  }

  /**
   * The claims of a chat, ascending by seq.
   *
   * @param {string} chatId
   * @returns {Promise<Array<{seq: number, key: string, data: Object|null, etag: string|null, ownerId: string|null}>>}
   */
  async list(chatId) {
    const out = [];
    let cursor = null;
    do {
      const page = await this.documents.list(CHAT_RUN_CLAIMS_NAMESPACE, {
        prefix: `${chatId}__`,
        limit: 1000,
        includeData: true,
        ...(cursor ? { cursor } : {})
      });
      for (const doc of page.items) {
        const seq = seqOfKey(chatId, doc.key);
        if (seq !== null) {
          out.push({
            seq,
            key: doc.key,
            data: doc.data ?? null,
            etag: doc.etag ?? null,
            ownerId: doc.ownerId ?? null
          });
        }
      }
      cursor = page.nextCursor;
    } while (cursor);
    return out.sort((a, b) => a.seq - b.seq);
  }

  /**
   * The highest claim of a chat, or null when it has none.
   *
   * @param {string} chatId
   * @returns {Promise<Object|null>}
   */
  async highest(chatId) {
    const claims = await this.list(chatId);
    return claims.length > 0 ? claims[claims.length - 1] : null;
  }

  /**
   * Whether a claim has ended, adding the mark where that can be decided now:
   * the job under its run id is final, or (without a job) its creator's
   * process ended.
   *
   * @param {Object} claim - From {@link list}
   * @returns {Promise<boolean>}
   */
  async hasEnded(claim) {
    if (!claim?.data) return true;
    if (claim.data.ended) return true;
    if (typeof claim.data.eventKey === 'string' && claim.data.eventKey) {
      let ended;
      try {
        ended = await this._eventEnded(claim);
      } catch (error) {
        logger.warn('The event of a chat run claim could not be read', {
          component: COMPONENT,
          chatId: claim.data.chatId,
          error: error.code || error.message
        });
        return false;
      }
      if (ended === true) {
        await this._markEnded(claim, { reason: 'event-ended' });
        return true;
      }
      if (ended === false) return false;
    }
    let job = null;
    try {
      if (!claim.data.inMemory) job = await this._job(claim.data.runId);
    } catch (error) {
      // A job that cannot be read says nothing: the chat stays busy.
      logger.warn('The job of a chat run claim could not be read', {
        component: COMPONENT,
        chatId: claim.data.chatId,
        runId: claim.data.runId,
        error: error.code || error.message
      });
      return false;
    }
    // An in-memory claim never has a head of its own: the head under its run
    // id is that of a paused job the turn continues, and it says nothing of
    // the turn that runs now.
    if (job && !job.headMissing && !claim.data.inMemory) {
      const { isFinalState } = await import('../run/jobs/lease.js');
      if (!isFinalState(job.state)) return false;
      liveClaims.delete(liveKey(await this.workerId(), claim.data.runId));
      await this._markEnded(claim, { reason: 'job-final' });
      return true;
    }
    // No head: only the creator could have created one. Its own process
    // knows; another one acts only on the ground `exited`.
    const workerId = await this.workerId();
    if (claim.data.workerId === workerId) {
      if (liveClaims.has(liveKey(workerId, claim.data.runId))) return false;
      // This process let go of the claim, but its mark was never written (the
      // write failed, or the turn ended on a path that did not reach it).
      await this._markEndedQuietly(claim, { reason: 'settled' });
      return true;
    }
    const ground = await this._ground(claim.data.workerId);
    if (ground !== 'exited') return false;
    await this._markEnded(claim, { reason: 'exited' });
    return true;
  }

  /**
   * Whether the chat has a run: its highest claim has not ended.
   *
   * @param {string} chatId
   * @returns {Promise<{busy: boolean, claim: Object|null}>}
   */
  async state(chatId) {
    const claim = await this.highest(chatId);
    if (!claim) return { busy: false, claim: null };
    return { busy: !(await this.hasEnded(claim)), claim };
  }

  /**
   * The run a chat has, and where it stands: `{ runId, state }` for the run of
   * the highest claim while it has not ended, else null. The state is the
   * job's (`queued`, `running`, `waiting`); an in-memory job runs from its
   * claim on, and a stored one whose job is not written yet is `queued`.
   *
   * @param {string} chatId
   * @returns {Promise<{runId: string, state: string}|null>}
   */
  async activeRun(chatId) {
    const { busy, claim } = await this.state(chatId);
    const runId = claim?.data?.runId;
    if (!busy || typeof runId !== 'string') return null;
    if (claim.data.inMemory) return { runId, state: 'running' };
    let job = null;
    try {
      job = await this._job(runId);
    } catch {
      job = null;
    }
    if (!job || job.headMissing || !job.state) return { runId, state: 'queued' };
    return { runId, state: job.state };
  }

  /**
   * Claim the chat for a run.
   *
   * @param {Object} params
   * @param {string} params.chatId
   * @param {string} params.runId
   * @param {string} params.ownerId - The chat's owner (the claims are filed under it)
   * @param {string} [params.origin='person'] - What starts the turn
   * @param {boolean} [params.inMemory] - The turn runs as an in-memory job (no job head)
   * @param {string} [params.eventKey] - The event that starts the turn: the claim is the event's
   * @returns {Promise<{ok: true, claim: {chatId: string, seq: number, runId: string, key: string}} |
   *   {ok: false, code: 'CHAT_BUSY', holder: Object|null}>}
   */
  async claim({ chatId, runId, ownerId, origin = 'person', inMemory = false, eventKey = null }) {
    if (!isClaimableChatId(chatId)) throw new TypeError('A chat run claim needs a chat id');
    const workerId = await this.workerId();
    const claims = await this.list(chatId);
    const top = claims.length > 0 ? claims[claims.length - 1] : null;
    if (top && !(await this.hasEnded(top))) return busy(top);
    const seq = (top?.seq ?? 0) + 1;
    await this._stall('chatClaim.afterList', { chatId, runId, seq });
    const key = claimKey(chatId, seq);
    const record = {
      v: CHAT_RUN_CLAIM_VERSION,
      chatId,
      seq,
      runId,
      workerId,
      origin,
      ...(inMemory ? { inMemory: true } : {}),
      ...(typeof eventKey === 'string' && eventKey ? { eventKey } : {}),
      at: new Date(this._now()).toISOString()
    };
    // Live before its create: a reader in this process must never take it for
    // a claim this process let go of.
    liveClaims.add(liveKey(workerId, runId));
    try {
      await this.documents.put(CHAT_RUN_CLAIMS_NAMESPACE, key, record, {
        etag: null,
        ...(ownerId ? { ownerId: String(ownerId) } : {})
      });
    } catch (error) {
      liveClaims.delete(liveKey(workerId, runId));
      if (error instanceof EtagMismatchError) return busy(await this.highest(chatId));
      throw error;
    }
    await this._stall('chatClaim.afterCreate', { chatId, runId, seq });
    let after;
    try {
      after = await this.list(chatId);
    } catch (error) {
      liveClaims.delete(liveKey(workerId, runId));
      await this._delete(key);
      throw error;
    }
    const highest = after.length > 0 ? after[after.length - 1] : null;
    if (highest && highest.seq > seq) {
      // A key pruned while this post stood still: a later claim exists.
      liveClaims.delete(liveKey(workerId, runId));
      await this._delete(key);
      return busy(highest);
    }
    // A chat keeps two small documents: this claim and the one before it.
    for (const old of after) {
      if (old.seq >= seq - 1) break;
      await this._delete(old.key);
    }
    return { ok: true, claim: { chatId, seq, runId, key } };
  }

  /**
   * Mark the claim of a run as ended (the creator at the settle of an
   * in-memory job or a refused admission, or the settle of its job).
   *
   * @param {string} chatId
   * @param {string} runId
   * @param {Object} [options]
   * @param {string} [options.reason]
   * @param {string} [options.eventKey] - Also end the claim of this event, whatever run it names
   * @returns {Promise<boolean>} Whether a claim of the run was found
   */
  async end(chatId, runId, { reason = 'settled', eventKey = null } = {}) {
    if (!isClaimableChatId(chatId) || (!runId && !eventKey)) return false;
    // Let go of first: should the mark not be written, a reader in this
    // process still finds the claim ended (and writes the mark).
    if (runId) liveClaims.delete(liveKey(await this.workerId(), runId));
    const claims = await this.list(chatId);
    const own = claims.filter(
      claim =>
        (runId && claim.data?.runId === runId) || (eventKey && claim.data?.eventKey === eventKey)
    );
    for (const claim of own) await this._markEnded(claim, { reason });
    return own.length > 0;
  }

  /**
   * Point a claim this process holds at another run id: a turn that continues
   * a paused run runs as that run, and a busy answer names the run that runs.
   *
   * @param {{chatId: string, key: string, runId: string}} claim - From {@link claim}
   * @param {string} runId
   * @returns {Promise<boolean>} Whether the claim was changed
   */
  async retarget(claim, runId) {
    if (!claim?.key || !runId || claim.runId === runId) return false;
    const workerId = await this.workerId();
    const doc = await this.documents.get(CHAT_RUN_CLAIMS_NAMESPACE, claim.key);
    if (!doc?.data || doc.data.ended || doc.data.runId !== claim.runId) return false;
    liveClaims.add(liveKey(workerId, runId));
    try {
      await this.documents.put(
        CHAT_RUN_CLAIMS_NAMESPACE,
        claim.key,
        { ...doc.data, runId },
        {
          ...(doc.etag ? { etag: doc.etag } : {}),
          ...(doc.ownerId ? { ownerId: doc.ownerId } : {})
        }
      );
    } catch (error) {
      liveClaims.delete(liveKey(workerId, runId));
      if (error instanceof EtagMismatchError) return false;
      throw error;
    }
    liveClaims.delete(liveKey(workerId, claim.runId));
    claim.runId = runId;
    return true;
  }

  /**
   * Remove a claim this process created and gives up before anything ran
   * under it (the chat was deleted under the post).
   *
   * @param {{key: string}} claim
   */
  async release(claim) {
    if (claim?.runId) liveClaims.delete(liveKey(await this.workerId(), claim.runId));
    if (claim?.key) await this._delete(claim.key);
  }

  /**
   * Delete every claim of a chat (after the chat document was deleted).
   *
   * @param {string} chatId
   * @returns {Promise<number>}
   */
  async deleteAll(chatId) {
    if (!isClaimableChatId(chatId)) return 0;
    const claims = await this.list(chatId);
    for (const claim of claims) await this._delete(claim.key);
    return claims.length;
  }

  async _markEnded(claim, { reason }) {
    for (let tries = 0; tries < 3; tries += 1) {
      const doc = await this.documents.get(CHAT_RUN_CLAIMS_NAMESPACE, claim.key);
      if (!doc || doc.data?.ended) return;
      try {
        await this.documents.put(
          CHAT_RUN_CLAIMS_NAMESPACE,
          claim.key,
          { ...doc.data, ended: { at: new Date(this._now()).toISOString(), reason } },
          {
            ...(doc.etag ? { etag: doc.etag } : {}),
            ...(doc.ownerId ? { ownerId: doc.ownerId } : {})
          }
        );
        return;
      } catch (error) {
        // Somebody else wrote the mark (or the claim went): read again.
        if (!(error instanceof EtagMismatchError)) throw error;
      }
    }
  }

  async _markEndedQuietly(claim, options) {
    try {
      await this._markEnded(claim, options);
    } catch (error) {
      logger.warn('The run claim of a chat could not be ended', {
        component: COMPONENT,
        chatId: claim.data?.chatId,
        error: error.code || error.message
      });
    }
  }

  async _delete(key) {
    try {
      await this.documents.delete(CHAT_RUN_CLAIMS_NAMESPACE, key);
    } catch (error) {
      logger.warn('A chat run claim could not be deleted', {
        component: COMPONENT,
        error: error.code || error.message
      });
    }
  }
}

function busy(holder) {
  return {
    ok: false,
    code: CHAT_BUSY,
    holder: holder?.data
      ? {
          seq: holder.seq,
          runId: holder.data.runId,
          inMemory: holder.data.inMemory === true,
          ownerId: holder.ownerId ?? null,
          at: typeof holder.data.at === 'string' ? holder.data.at : null
        }
      : null
  };
}

let defaultClaims = null;

/** The claims of this process. */
export function getChatRunClaims() {
  if (!defaultClaims) defaultClaims = new ChatRunClaims();
  return defaultClaims;
}

/** Tests: use these claims (null resets to the default). */
export function setChatRunClaimsForTests(claims) {
  defaultClaims = claims;
}

/**
 * Delete a chat's claims, after its document; a failure is logged, not thrown.
 *
 * @param {string} chatId
 */
export async function deleteChatRunClaims(chatId) {
  try {
    await getChatRunClaims().deleteAll(chatId);
  } catch (error) {
    logger.warn('The run claims of a deleted chat could not be deleted', {
      component: COMPONENT,
      chatId,
      error: error.code || error.message
    });
  }
}

/**
 * The `activeRun` of a chat in the chat list: its run and where it stands,
 * read from the chat's highest run claim and its job (`ChatRunClaims.activeRun`).
 * A chat that is not running has none. A running chat whose highest claim is
 * not of the run it names (no claim at all, or an ended claim of an earlier
 * turn) holds a turn of the app chat POST with `platform.runs.chatJobs` off,
 * which takes none (the v5.7.2 path): its run is the one the chat names, running.
 *
 * @param {Object} chat - A chat document of the list
 * @param {Object} [options]
 * @param {ChatRunClaims} [options.claims]
 * @returns {Promise<{runId: string, state: string}|null>}
 */
export async function chatActiveRun(chat, { claims } = {}) {
  if (!chat?.id || chat.status !== 'running' || !chat.activeRunId) return null;
  if (!isClaimableChatId(chat.id)) return { runId: chat.activeRunId, state: 'running' };
  try {
    const source = claims || getChatRunClaims();
    const active = await source.activeRun(chat.id);
    if (active) return active;
    // A claim of the run the chat names that has ended: the run is settling
    // (or recovery ends it). An ended claim of an earlier run, or none, leaves
    // a turn that took no claim.
    const top = await source.highest(chat.id);
    if (top && top.data?.runId === chat.activeRunId) return null;
    return { runId: chat.activeRunId, state: 'running' };
  } catch (error) {
    logger.warn('The run of a chat could not be read', {
      component: COMPONENT,
      chatId: chat.id,
      error: error.code || error.message
    });
    return null;
  }
}

export default getChatRunClaims;
