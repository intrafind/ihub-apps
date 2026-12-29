// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The job store: the records of runs that wait to start or to continue, and
 * who holds each of them (#3777).
 *
 * A job is a **head** and its **epochs** (claim by create, section 2.8 of the
 * implementation plan):
 *
 * - The head (`run-jobs`, key: the run id, filed under the owner) is created
 *   once, create-only, at submit and never changed. It says what to run (the
 *   recipe), whom it runs as (the principal reference), its limits and
 *   whether it can be resumed. It holds ids only: never a message, a tool
 *   argument, a token or a key.
 * - An epoch (`run-claims`, key `<runId>__<epoch>`, filed under the owner) is
 *   one claim. The worker that claims the job creates the next epoch
 *   create-only; the create decides who won, and nothing else does. After
 *   that the claimer alone writes that document: heartbeat, cursor, waiting
 *   and the end state are plain writes into its own epoch. Nobody writes
 *   another holder's epoch, and a reader takes the highest one, so the late
 *   write of a stalled holder lands where nobody reads any more.
 *
 * No state of a job is changed by a `put` with an etag string: such a put is
 * compared under an advisory lease that a stalled writer can outlive. A
 * worker that does not hold the job and wants to change it (stop a queued or
 * waiting job, settle it at boot, fence it in the sweep) claims the next epoch
 * first. A test fails on such a put under this directory.
 *
 * Both records are sealed (`jobSeal.js`); a record that does not verify ends
 * the job as failed with `JOB_INTEGRITY`. The seal grants nothing: the claim
 * rebuilds the principal and re-authorises the recipe (`claim.js`).
 *
 * The store has no caller in the product yet; the run executor is the first.
 *
 * @module services/run/jobs/JobStore
 */
import { RUNTIME_NAMESPACES } from '../../../storage/namespaces.js';
import { EtagMismatchError } from '../../../storage/errors.js';
import { getStorage } from '../../../storage/bootstrap.js';
import { isValidId } from '../../../utils/pathSecurity.js';
import logger from '../../../utils/logger.js';
import { BOOT_ID } from '../../../utils/processRestart.js';
import { principalTypeOf, PRINCIPAL_TYPES } from '../principalTypes.js';
import {
  CLAIM_INITIAL_STATES,
  REFUSALS,
  answerKey,
  decideHolderWrite,
  epochKey,
  epochOfKey,
  isFinalState,
  jobStateOf,
  planClaim as planFromListing,
  stopKey
} from './lease.js';
import { JOB_INTEGRITY, JobIntegrityError, getJobSeal } from './jobSeal.js';

const COMPONENT = 'JobStore';

/** The abort code of a holder that was taken over (`fencing.js`): never the end of a run. */
const LEASE_LOST_CODE = 'LEASE_LOST';

/** Where job heads live. */
export const RUN_JOBS_NAMESPACE = RUNTIME_NAMESPACES.runJobs;

/** Where the epochs and stop markers of jobs live. */
export const RUN_CLAIMS_NAMESPACE = RUNTIME_NAMESPACES.runClaims;

/** Version of the record shape. */
export const JOB_RECORD_VERSION = 1;

/** Version of what a head means for the executor (bumped when a recipe changes meaning). */
export const JOB_FORMAT_VERSION = 1;

/**
 * A holder write into a job that is gone (deleted, for example with its
 * user): nothing is written, and the holder stops.
 */
export class JobGoneError extends Error {
  constructor(runId) {
    super('The job is gone; its holder stops');
    this.name = 'JobGoneError';
    this.code = REFUSALS.HEAD_MISSING;
    this.runId = runId;
  }
}

/** A record the store refuses to write: a field that is not an id, or one it does not know. */
export class JobRecordError extends TypeError {
  constructor(message) {
    super(message);
    this.name = 'JobRecordError';
    this.code = 'JOB_RECORD_INVALID';
  }
}

// ---------------------------------------------------------------------------
// What a record may hold: ids, numbers and flags.
// ---------------------------------------------------------------------------

/** An id a recipe, a need or a cursor names: no spaces, no text. */
const ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:@+-]{0,199}$/;
/** A name from a closed vocabulary (`kind`, `source`, a need's kind). */
const TOKEN_PATTERN = /^[A-Za-z][A-Za-z0-9_-]{0,39}$/;
/** An auth mode or provider name. */
const AUTH_NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/;
/** A code an end state carries. */
const CODE_PATTERN = /^[A-Z][A-Z0-9_]{0,63}$/;
/** `<bootId>:<workerIndex>:<pid>`. */
const WORKER_ID_PATTERN = /^[A-Za-z0-9._-]{1,64}:\d{1,4}:\d{1,10}$/;
const CONTROL_CHARS = /[\u0000-\u001f\u007f]/;

/** The fields a recipe may name. */
export const RECIPE_FIELDS = Object.freeze([
  'source',
  'appId',
  'chatId',
  'messageId',
  'taskId',
  'taskRunId',
  'eventId',
  'executionId',
  'parent',
  'modelId',
  'integrationIds',
  'agentProfileId',
  'translationId',
  'exportId',
  'investigationId'
]);

const MAX_LIST = 50;
const MAX_GROUPS = 200;
const MAX_CURSOR_FIELDS = 20;
const MAX_LIMIT_FIELDS = 40;

function fail(message) {
  throw new JobRecordError(message);
}

/** Whether a run id can name a job: a safe key without the `__` separator. */
export function isJobRunId(runId) {
  return (
    typeof runId === 'string' && isValidId(runId) && runId.length <= 80 && !runId.includes('__')
  );
}

function assertRunId(runId) {
  if (!isJobRunId(runId)) fail('A job needs a run id that is a safe key without "__"');
  return runId;
}

/** Whether a worker id has the shape `<bootId>:<workerIndex>:<pid>`. */
export function isWorkerId(workerId) {
  return typeof workerId === 'string' && WORKER_ID_PATTERN.test(workerId);
}

function assertWorkerId(workerId) {
  if (!isWorkerId(workerId)) fail('A worker id is <bootId>:<workerIndex>:<pid>');
  return workerId;
}

/**
 * The boot part of a worker id: the boot id of the server start's boot record
 * (`processRegister.js`, which the primary hands to its workers as
 * `BOOT_ID`), else the start's `BOOT_ID` (`utils/processRestart.js`,
 * `IHUB_BOOT_ID`), reduced to the characters a worker id allows. The primary
 * names its workers and the takeover finds a start's record by the first, so
 * both must agree. Every start has its own, so a process that comes back with
 * the pid of an earlier one (a container, workers forked in order) is another
 * owner, not the holder of what that one left running.
 */
function defaultBootPart() {
  const boot = String(process.env.BOOT_ID || BOOT_ID || '')
    .replace(/[^A-Za-z0-9._-]/g, '')
    .slice(0, 64);
  return boot || 'local';
}

/**
 * The id of a worker process: the boot id of the server start, the worker
 * number and the process id. A restarted worker is another owner.
 *
 * @param {Object} [parts]
 * @param {string} [parts.bootId] - Default the boot record's `BOOT_ID`, else `IHUB_BOOT_ID`
 * @param {number|string} [parts.workerIndex] - Default `WORKER_INDEX`, else 0
 * @param {number} [parts.pid] - Default this process
 * @returns {string}
 */
export function workerIdOf({ bootId, workerIndex, pid } = {}) {
  const boot = String(bootId ?? defaultBootPart());
  const index = Number(workerIndex ?? process.env.WORKER_INDEX ?? 0) || 0;
  return assertWorkerId(`${boot}:${index}:${pid ?? process.pid}`);
}

function id(value, what) {
  if (typeof value !== 'string' || !ID_PATTERN.test(value)) fail(`${what} must be an id`);
  return value;
}

function token(value, what) {
  if (typeof value !== 'string' || !TOKEN_PATTERN.test(value)) fail(`${what} must be a name`);
  return value;
}

function optional(value, check, what) {
  return value === undefined || value === null ? undefined : check(value, what);
}

function idList(value, what) {
  if (!Array.isArray(value) || value.length > MAX_LIST) fail(`${what} must be a short list`);
  return value.map((item, index) => id(item, `${what}[${index}]`));
}

/** Drop the fields that are undefined, so the sealed form is the stored form. */
function compact(object) {
  return Object.fromEntries(Object.entries(object).filter(([, value]) => value !== undefined));
}

/**
 * A recipe: what the executor builds the run from. Ids only; an unknown
 * field is refused rather than dropped, so a caller that hands over a request
 * body learns it at once.
 */
export function recipeOf(recipe) {
  if (!recipe || typeof recipe !== 'object' || Array.isArray(recipe)) {
    fail('A job needs a recipe');
  }
  for (const key of Object.keys(recipe)) {
    if (!RECIPE_FIELDS.includes(key)) fail(`A recipe does not hold "${key.slice(0, 40)}"`);
  }
  return compact({
    source: token(recipe.source, 'recipe.source'),
    appId: optional(recipe.appId, id, 'recipe.appId'),
    chatId: optional(recipe.chatId, id, 'recipe.chatId'),
    messageId: optional(recipe.messageId, id, 'recipe.messageId'),
    taskId: optional(recipe.taskId, id, 'recipe.taskId'),
    taskRunId: optional(recipe.taskRunId, id, 'recipe.taskRunId'),
    eventId: optional(recipe.eventId, id, 'recipe.eventId'),
    executionId: optional(recipe.executionId, id, 'recipe.executionId'),
    parent: optional(recipe.parent, id, 'recipe.parent'),
    modelId: optional(recipe.modelId, id, 'recipe.modelId'),
    integrationIds: optional(recipe.integrationIds, idList, 'recipe.integrationIds'),
    agentProfileId: optional(recipe.agentProfileId, id, 'recipe.agentProfileId'),
    translationId: optional(recipe.translationId, id, 'recipe.translationId'),
    exportId: optional(recipe.exportId, id, 'recipe.exportId'),
    investigationId: optional(recipe.investigationId, id, 'recipe.investigationId')
  });
}

function principalName(value, what, max = 256) {
  if (typeof value !== 'string' || !value || value.length > max || CONTROL_CHARS.test(value)) {
    fail(`${what} must be a name without control characters`);
  }
  return value;
}

function authName(value, what) {
  if (value === undefined || value === null || value === '') return null;
  if (typeof value !== 'string' || !AUTH_NAME_PATTERN.test(value)) fail(`${what} is not a name`);
  return value;
}

function isoTime(value, what) {
  const time = value instanceof Date ? value.getTime() : Date.parse(value);
  if (!Number.isFinite(time)) fail(`${what} must be a time`);
  return new Date(time).toISOString();
}

/**
 * The reference to whom a job runs as: enough to rebuild the principal at
 * claim, nothing that grants anything by itself. Name, email, tokens and keys
 * of the principal are not kept.
 *
 * @param {Object} principal - The resolved principal (`req.user`, a task owner)
 * @param {Object} [options]
 * @param {string} [options.type] - `user`, `client` or `service` (default: from the principal)
 * @param {string|Date} options.capturedAt - When the groups were taken from the identity provider
 * @param {boolean} [options.recorded] - Whether `users.json` held the user then
 * @returns {Object}
 */
export function principalRefOf(principal, { type, capturedAt, recorded } = {}) {
  if (!principal || typeof principal !== 'object') fail('A job needs a principal');
  const kind = type ?? principalTypeOf(principal);
  if (!PRINCIPAL_TYPES.includes(kind)) fail('Unknown principal type');
  const groups = Array.isArray(principal.groups) ? principal.groups : [];
  if (groups.length > MAX_GROUPS) fail('A principal has too many groups');
  return compact({
    type: kind,
    id: principalName(String(principal.id ?? ''), 'principal.id'),
    authMode: authName(principal.authMode, 'principal.authMode'),
    provider: authName(principal.provider, 'principal.provider'),
    groups: groups.map((group, index) => principalName(String(group), `groups[${index}]`, 200)),
    recorded: typeof recorded === 'boolean' ? recorded : undefined,
    capturedAt: isoTime(capturedAt, 'principal.capturedAt')
  });
}

/** The reference to a signed-in person who starts a job now. */
export function personPrincipalRefOf(user, now = Date.now()) {
  return {
    type: 'user',
    id: String(user.id),
    authMode: user.authMode || null,
    provider: user.provider || null,
    groups: Array.isArray(user.groups) ? user.groups.map(String) : [],
    capturedAt: new Date(now).toISOString()
  };
}

/** A principal reference as stored, checked again (the record may come from a caller). */
function storedPrincipalRef(ref) {
  if (!ref || typeof ref !== 'object') fail('A job needs a principal');
  return principalRefOf(
    { id: ref.id, authMode: ref.authMode, provider: ref.provider, groups: ref.groups },
    { type: ref.type, capturedAt: ref.capturedAt, recorded: ref.recorded }
  );
}

/**
 * The groups of a principal as taken again at a later sign-in, which a claim
 * carries in its epoch: a job whose groups grew old continues on these.
 *
 * @param {Object} snapshot - `{ groups, capturedAt }`
 * @returns {{groups: string[], capturedAt: string}}
 */
export function principalSnapshotOf(snapshot) {
  if (!snapshot || typeof snapshot !== 'object') fail('A principal snapshot is an object');
  const groups = Array.isArray(snapshot.groups) ? snapshot.groups : fail('A snapshot has groups');
  if (groups.length > MAX_GROUPS) fail('A principal has too many groups');
  return {
    groups: groups.map((group, index) => principalName(String(group), `groups[${index}]`, 200)),
    capturedAt: isoTime(snapshot.capturedAt, 'principal.capturedAt')
  };
}

/** The limits of a run: numbers and flags only, the rest of `limits.resolve` is not kept. */
export function limitsOf(limits) {
  if (limits === undefined || limits === null) return {};
  if (typeof limits !== 'object' || Array.isArray(limits)) fail('limits must be an object');
  const out = {};
  for (const [key, value] of Object.entries(limits)) {
    if (!TOKEN_PATTERN.test(key)) continue;
    if ((typeof value === 'number' && Number.isFinite(value)) || typeof value === 'boolean') {
      out[key] = value;
    }
  }
  if (Object.keys(out).length > MAX_LIMIT_FIELDS) fail('limits has too many fields');
  return out;
}

/** Where a run stands: step numbers and ids. */
function cursorOf(cursor) {
  if (cursor === undefined || cursor === null) return null;
  if (typeof cursor !== 'object' || Array.isArray(cursor)) fail('cursor must be an object');
  const entries = Object.entries(cursor);
  if (entries.length > MAX_CURSOR_FIELDS) fail('cursor has too many fields');
  const out = {};
  for (const [key, value] of entries) {
    token(key, 'a cursor field');
    if (value === null || typeof value === 'boolean') out[key] = value;
    else if (typeof value === 'number' && Number.isFinite(value)) out[key] = value;
    else out[key] = id(value, `cursor.${key}`);
  }
  return out;
}

/** What a waiting job waits on: a kind and an id. */
function waitingOnOf(waitingOn) {
  if (waitingOn === undefined || waitingOn === null) return null;
  if (typeof waitingOn !== 'object') fail('waitingOn must be an object');
  return compact({
    kind: token(waitingOn.kind, 'waitingOn.kind'),
    id: optional(waitingOn.id, id, 'waitingOn.id')
  });
}

/** The ids a need may name beside its kind; nothing else is kept. */
const NEED_ID_FIELDS = Object.freeze(['id', 'callId', 'toolId', 'action']);

/**
 * What a job needs to continue: references, never their content. A need is
 * a kind and at least one id (`id`, or for a call whose outcome is unknown
 * `callId`, `toolId` and `action`); a call's arguments are never kept here,
 * they stay in the run's journal.
 */
function needsOf(needs) {
  if (needs === undefined || needs === null) return [];
  if (!Array.isArray(needs) || needs.length > MAX_LIST) fail('needs must be a short list');
  return needs.map((need, index) => {
    const out = { kind: token(need?.kind, `needs[${index}].kind`) };
    for (const field of NEED_ID_FIELDS) {
      if (need?.[field] !== undefined && need[field] !== null) {
        out[field] = id(need[field], `needs[${index}].${field}`);
      }
    }
    if (Object.keys(out).length === 1) fail(`needs[${index}] names no id`);
    return out;
  });
}

/** How a job ended: a code; the text a person reads is derived from it. */
function endStateOf(endState, at) {
  if (endState === undefined || endState === null) return null;
  const code = typeof endState === 'string' ? endState : endState.code;
  if (typeof code !== 'string' || !CODE_PATTERN.test(code)) fail('An end state needs a code');
  return { code, at };
}

// ---------------------------------------------------------------------------
// The store.
// ---------------------------------------------------------------------------

/**
 * The job store over a document store.
 */
export class JobStore {
  /**
   * @param {Object} [options]
   * @param {Object} [options.documents] - The document facet; default the process-wide one
   * @param {Object} [options.seal] - From `createJobSeal`; default the installation's
   * @param {() => number} [options.now] - The clock (ms)
   * @param {(point: string, info: Object) => (void|Promise<void>)} [options.pause] - Called at
   *   `claim.beforeCreate`, `claim.afterCreate` and `holder.beforeWrite`; tests stall a writer
   *   there (`tests/helpers/stalledWriter.js`)
   * @param {(event: Object) => (void|Promise<void>)} [options.onIntegrity] - Told when a job
   *   ended for `JOB_INTEGRITY`; default: audit entry (and the security counter it feeds)
   */
  constructor({ documents, seal, now, pause, onIntegrity } = {}) {
    this._documents = documents || null;
    this._seal = seal || null;
    this._now = typeof now === 'function' ? now : Date.now;
    this._pause = typeof pause === 'function' ? pause : null;
    this._onIntegrity = typeof onIntegrity === 'function' ? onIntegrity : auditIntegrity;
  }

  /** The document facet. */
  get documents() {
    const documents = this._documents || getStorage()?.documents;
    if (!documents) throw new Error('The job store needs the storage provider');
    return documents;
  }

  get seal() {
    return this._seal || getJobSeal();
  }

  _nowIso() {
    return new Date(this._now()).toISOString();
  }

  async _stall(point, info) {
    if (this._pause) await this._pause(point, info);
  }

  /**
   * Create a job, create-only. A second create of the same run id stores
   * nothing and answers with the head that is there (a submit that was made
   * twice is one job).
   *
   * @param {Object} spec
   * @param {string} spec.runId
   * @param {string} spec.kind - What kind of run (`scheduled`, `chat-turn`, …)
   * @param {string} spec.origin - Who started it (`person`, `schedule`, …)
   * @param {Object} spec.recipe - See {@link recipeOf}
   * @param {Object} [spec.principal] - The resolved principal, with `capturedAt` and
   *   `recorded`, or a ready `principalRef`
   * @param {Object} [spec.principalRef]
   * @param {string|Date} [spec.capturedAt]
   * @param {boolean} [spec.recorded]
   * @param {string} [spec.chatId]
   * @param {string} [spec.agentId] - The agent the run belongs to
   * @param {string} [spec.actsAs] - `agent` when it acts as the agent's own identity
   * @param {string} [spec.parentRunId]
   * @param {Object} [spec.limits]
   * @param {boolean} [spec.resumable=false]
   * @param {string} [spec.ownerId] - The id the job is filed under (default the principal's)
   * @returns {Promise<{created: boolean, head: Object}>}
   */
  async create(spec) {
    if (!spec || typeof spec !== 'object') fail('A job needs a spec');
    const runId = assertRunId(spec.runId);
    const principalRef = spec.principalRef
      ? storedPrincipalRef(spec.principalRef)
      : principalRefOf(spec.principal, {
          capturedAt: spec.capturedAt ?? this._nowIso(),
          recorded: spec.recorded
        });
    const recipe = recipeOf(spec.recipe);
    // A service account is an agent's: the claim reads its groups from the
    // agent profile of today, so the job names the profile.
    if (principalRef.type === 'service' && !recipe.agentProfileId) {
      fail('A job that runs as a service account names its agent profile (recipe.agentProfileId)');
    }
    const ownerId =
      spec.ownerId === undefined ? principalRef.id : principalName(String(spec.ownerId), 'ownerId');
    const head = this.seal.seal(
      'head',
      compact({
        v: JOB_RECORD_VERSION,
        runId,
        kind: token(spec.kind, 'kind'),
        origin: token(spec.origin, 'origin'),
        recipe,
        principalRef,
        chatId: optional(spec.chatId, id, 'chatId'),
        agentId: optional(spec.agentId, id, 'agentId'),
        actsAs: optional(spec.actsAs, token, 'actsAs'),
        parentRunId: optional(spec.parentRunId, id, 'parentRunId'),
        limits: limitsOf(spec.limits),
        resumable: spec.resumable === true,
        formatVersion: JOB_FORMAT_VERSION,
        createdAt: this._nowIso()
      })
    );
    try {
      await this.documents.put(RUN_JOBS_NAMESPACE, runId, head, { etag: null, ownerId });
      return { created: true, head };
    } catch (error) {
      if (!(error instanceof EtagMismatchError)) throw error;
      const existing = await this.readHead(runId);
      return { created: false, head: existing?.head ?? null };
    }
  }

  /**
   * The head of a job, verified.
   *
   * @param {string} runId
   * @returns {Promise<{head: Object, ownerId: string|null}|null>}
   * @throws {JobIntegrityError} When it does not verify
   */
  async readHead(runId) {
    assertRunId(runId);
    const doc = await this.documents.get(RUN_JOBS_NAMESPACE, runId);
    if (!doc) return null;
    if (!this._headValid(runId, doc.data)) {
      throw new JobIntegrityError('The job head does not verify', { runId, record: 'head' });
    }
    return { head: doc.data, ownerId: doc.ownerId ?? null };
  }

  _headValid(runId, head) {
    return Boolean(head) && head.runId === runId && this.seal.verify('head', head);
  }

  _epochValid(runId, epoch, record) {
    return (
      Boolean(record) &&
      record.runId === runId &&
      record.epoch === epoch &&
      this.seal.verify('epoch', record)
    );
  }

  /**
   * The epochs of a job as stored, in ascending order, not verified.
   *
   * @param {string} runId
   * @param {Object} [options]
   * @param {Set<string>} [options.markers] - Filled with the other keys of the job (stop, answer)
   * @returns {Promise<Array<{epoch: number, record: Object, ownerId: string|null}>>}
   */
  async _listEpochs(runId, { markers } = {}) {
    const out = [];
    let cursor = null;
    do {
      const page = await this.documents.list(RUN_CLAIMS_NAMESPACE, {
        prefix: `${runId}__`,
        limit: 1000,
        includeData: true,
        ...(cursor ? { cursor } : {})
      });
      for (const doc of page.items) {
        const epoch = epochOfKey(runId, doc.key);
        if (epoch !== null) out.push({ epoch, record: doc.data, ownerId: doc.ownerId ?? null });
        else if (markers && (doc.key === stopKey(runId) || doc.key === answerKey(runId))) {
          markers.add(doc.key);
        }
      }
      cursor = page.nextCursor;
    } while (cursor);
    return out.sort((a, b) => a.epoch - b.epoch);
  }

  /**
   * One page of the run ids that have a job (their heads), in the order the
   * storage lists keys. The admin's run list walks it (`routes/admin/runs.js`).
   *
   * @param {Object} [options]
   * @param {string|null} [options.cursor] - The storage's cursor of the page
   * @param {number} [options.limit=100]
   * @returns {Promise<{runIds: string[], nextCursor: string|null}>}
   */
  async listRunIds({ cursor = null, limit = 100 } = {}) {
    const page = await this.documents.list(RUN_JOBS_NAMESPACE, {
      limit,
      includeData: false,
      ...(cursor ? { cursor } : {})
    });
    return {
      runIds: page.items.map(doc => doc.key).filter(isJobRunId),
      nextCursor: page.nextCursor ?? null
    };
  }

  /** The highest epoch number of a job, 0 when there is none. */
  async highestEpoch(runId) {
    assertRunId(runId);
    const epochs = await this._listEpochs(runId);
    return epochs.length > 0 ? epochs[epochs.length - 1].epoch : 0;
  }

  /**
   * A job as it stands: its head, its highest epoch and the state that says.
   * Does not throw for a record that does not verify; `integrity` names it
   * (`head` or `epoch`) and `state` is null when the highest epoch is the one.
   *
   * @param {string} runId
   * @returns {Promise<Object|null>} Null when there is neither head nor epoch
   */
  async read(runId) {
    assertRunId(runId);
    const markers = new Set();
    const [headDoc, epochs] = await Promise.all([
      this.documents.get(RUN_JOBS_NAMESPACE, runId),
      this._listEpochs(runId, { markers })
    ]);
    if (!headDoc && epochs.length === 0) return null;
    const top = epochs[epochs.length - 1] || null;
    const latestValid = top ? this._epochValid(runId, top.epoch, top.record) : true;
    const headValid = headDoc ? this._headValid(runId, headDoc.data) : true;
    let integrity = null;
    if (!latestValid) integrity = 'epoch';
    else if (!headValid) integrity = 'head';
    const latest = top && latestValid ? top.record : null;
    return {
      runId,
      head: headDoc && headValid ? headDoc.data : null,
      headMissing: !headDoc,
      ownerId: headDoc?.ownerId ?? top?.ownerId ?? null,
      latest,
      latestEpoch: top?.epoch ?? 0,
      state: top && !latestValid ? null : jobStateOf(latest),
      // A stop was requested (the marker of `requestStop`); the holder ends the run at its next step.
      cancelRequested: markers.has(stopKey(runId)),
      integrity
    };
  }

  /**
   * Plan a claim: the epoch the caller will create and what it carries. The
   * epoch is fixed here, so a caller can record it before the create, and the
   * sweep can create the same key as a fence.
   *
   * @param {string} runId
   * @param {Object} params
   * @param {string} params.reason - A claim reason (`lease.js`)
   * @param {string} params.workerId - The claimer
   * @param {string} [params.ground] - For a job another worker holds as running
   * @returns {Promise<{ok: true, plan: Object} | {ok: false, code: string}>}
   * @throws {JobIntegrityError} When the head or the highest epoch does not verify
   *   (and the job is not final)
   */
  async planClaim(runId, { reason, workerId, ground } = {}) {
    assertWorkerId(workerId);
    const job = await this.read(runId);
    if (!job) return { ok: false, code: REFUSALS.NOT_FOUND };
    if (job.latest && isFinalState(job.latest.state)) return { ok: false, code: REFUSALS.FINAL };
    if (job.integrity) {
      throw new JobIntegrityError(`The job ${job.integrity} does not verify`, {
        runId,
        record: job.integrity
      });
    }
    // Settling (and fencing) a job whose head is gone is allowed: a worker
    // ends what is left. Nothing runs without its head.
    if (job.headMissing && reason !== 'settle' && reason !== 'recovered') {
      return { ok: false, code: REFUSALS.HEAD_MISSING };
    }
    const planned = planFromListing({
      latest: job.latest,
      latestEpoch: job.latestEpoch,
      reason,
      workerId,
      ground
    });
    if (!planned.ok) return { ok: false, code: planned.code };
    return {
      ok: true,
      plan: {
        runId,
        epoch: planned.epoch,
        reason,
        workerId,
        ...(ground ? { ground } : {}),
        attempt: planned.attempt,
        ...(planned.coversRelease ? { coversRelease: true } : {}),
        ownerId: job.ownerId,
        head: job.head,
        previous: job.latest
          ? compact({
              epoch: job.latestEpoch,
              state: job.latest.state,
              workerId: job.latest.workerId,
              attempt: job.latest.attempt,
              waitingOn: job.latest.waitingOn ?? undefined,
              principal: job.latest.principal ?? undefined
            })
          : null
      }
    };
  }

  /**
   * Create the planned epoch. The create decides: `EtagMismatchError` means
   * another worker created that key first, and the claim is lost.
   *
   * After the create of a claim that runs the job, the claimer checks that
   * the head is still there (a missing one voids the claim: its document is
   * removed) and that no higher epoch exists (a higher one voids it), and,
   * when the epoch it claimed over became final in between, it copies that
   * end and does nothing else.
   *
   * @param {Object} plan - From {@link planClaim}
   * @param {Object} [initial]
   * @param {string} [initial.state] - Default: the first of `CLAIM_INITIAL_STATES[reason]`
   * @param {Object} [initial.waitingOn]
   * @param {Object[]} [initial.needs]
   * @param {Object|string} [initial.endState] - For a settle
   * @param {Object} [initial.principal] - Groups taken again at a sign-in
   *   ({@link principalSnapshotOf}); default: those of the epoch claimed over
   * @returns {Promise<{ok: true, handle: Object} | {ok: false, code: string}>}
   */
  async claim(plan, { state, waitingOn, needs, endState, principal } = {}) {
    const { runId, epoch, reason, workerId } = plan || {};
    assertRunId(runId);
    assertWorkerId(workerId);
    const allowed = CLAIM_INITIAL_STATES[reason];
    if (!allowed) fail(`Unknown claim reason: ${reason}`);
    const initialState = state ?? allowed[0];
    if (!allowed.includes(initialState)) fail(`A ${reason} cannot create a ${initialState} epoch`);
    if (isFinalState(initialState) && !endState) fail('A settle needs an end state');

    const snapshot = principal ?? plan.previous?.principal;
    await this._stall('claim.beforeCreate', { runId, epoch, workerId, reason });
    const at = this._nowIso();
    const record = this.seal.seal('epoch', {
      v: JOB_RECORD_VERSION,
      runId,
      epoch,
      workerId,
      reason,
      state: initialState,
      attempt: plan.attempt,
      heartbeatSeq: 0,
      heartbeatAt: at,
      cursor: null,
      waitingOn: initialState === 'waiting' ? waitingOnOf(waitingOn) : null,
      endState: isFinalState(initialState) ? endStateOf(endState, at) : null,
      needs: needsOf(needs),
      ...(snapshot ? { principal: principalSnapshotOf(snapshot) } : {}),
      // A fence over a holder's release (`lease.releasedByHolder`).
      ...(reason === 'recovered' && plan.coversRelease === true ? { coversRelease: true } : {}),
      createdAt: at
    });
    const key = epochKey(runId, epoch);
    const ownerId = plan.ownerId ?? null;
    try {
      await this.documents.put(RUN_CLAIMS_NAMESPACE, key, record, {
        etag: null,
        ...(ownerId ? { ownerId } : {})
      });
    } catch (error) {
      if (error instanceof EtagMismatchError) return { ok: false, code: REFUSALS.LOST };
      throw error;
    }
    const handle = { runId, epoch, workerId, ownerId, record };
    await this._stall('claim.afterCreate', { runId, epoch, workerId, reason });
    if (reason === 'settle' || reason === 'recovered') return { ok: true, handle };

    // A claim without its head is void: the head is deleted first when a job
    // goes, and this claim could otherwise outlive it.
    if (!(await this.documents.get(RUN_JOBS_NAMESPACE, runId))) {
      await this.documents.delete(RUN_CLAIMS_NAMESPACE, key);
      return { ok: false, code: REFUSALS.HEAD_MISSING };
    }
    // A higher epoch: somebody claimed after this one; the reader takes theirs.
    if ((await this.highestEpoch(runId)) > epoch) return { ok: false, code: REFUSALS.SUPERSEDED };
    // The epoch claimed over ended, or started to wait, in between (its
    // holder was only stalled, and wrote before it learnt of this claim).
    if (plan.previous && !isFinalState(plan.previous.state)) {
      const before = await this.documents.get(
        RUN_CLAIMS_NAMESPACE,
        epochKey(runId, plan.previous.epoch)
      );
      const meanwhile = this._meanwhile(runId, plan.previous, before?.data);
      if (meanwhile) {
        try {
          await this._write(handle, {
            ...record,
            ...meanwhile.copy,
            heartbeatSeq: record.heartbeatSeq + 1,
            heartbeatAt: this._nowIso()
          });
        } catch (error) {
          if (error instanceof JobGoneError) return { ok: false, code: REFUSALS.HEAD_MISSING };
          throw error;
        }
        return { ok: false, code: meanwhile.code };
      }
    }
    return { ok: true, handle };
  }

  /**
   * What a claim copies from the epoch it was planned over when that epoch
   * changed after the plan: its end (`ENDED_MEANWHILE`), or, for an epoch
   * that was running, its wait (`WAITING_MEANWHILE`). Null when nothing is to
   * be copied. An end with the code `LEASE_LOST` is not an end of the run (a
   * holder that was taken over never writes one; an older one may have) and
   * is not copied.
   *
   * @private
   */
  _meanwhile(runId, previous, doc) {
    if (!doc || !this._epochValid(runId, previous.epoch, doc)) return null;
    if (isFinalState(doc.state)) {
      if (doc.endState?.code === LEASE_LOST_CODE) return null;
      return {
        code: REFUSALS.ENDED_MEANWHILE,
        copy: {
          state: doc.state,
          endState: doc.endState ?? { code: 'ENDED_BY_PREVIOUS_HOLDER', at: this._nowIso() }
        }
      };
    }
    if (previous.state === 'running' && doc.state === 'waiting') {
      return {
        code: REFUSALS.WAITING_MEANWHILE,
        copy: {
          state: 'waiting',
          waitingOn: doc.waitingOn ?? null,
          needs: doc.needs ?? null,
          endState: null
        }
      };
    }
    return null;
  }

  /**
   * Plan and claim in one go.
   *
   * @param {string} runId
   * @param {Object} params - As {@link planClaim}, plus the `initial` of {@link claim}
   * @returns {Promise<{ok: true, handle: Object} | {ok: false, code: string}>}
   */
  async claimNext(runId, { reason, workerId, ground, ...initial } = {}) {
    const planned = await this.planClaim(runId, { reason, workerId, ground });
    if (!planned.ok) return planned;
    return this.claim(planned.plan, initial);
  }

  /**
   * Write the holder's own epoch document: a plain write, the holder is its
   * only writer. A job whose head is gone (deleted, also with its user) is not
   * written again: the head is checked before the write, and after it, since
   * a delete removes the head before the epochs; a write that lands after the
   * head went removes itself. Either way the holder gets {@link JobGoneError}.
   */
  async _write(handle, next) {
    await this._stall('holder.beforeWrite', {
      runId: handle.runId,
      epoch: handle.epoch,
      workerId: handle.workerId,
      state: next.state
    });
    const key = epochKey(handle.runId, handle.epoch);
    if (!(await this.documents.get(RUN_JOBS_NAMESPACE, handle.runId))) {
      throw new JobGoneError(handle.runId);
    }
    const record = this.seal.seal('epoch', next);
    await this.documents.put(RUN_CLAIMS_NAMESPACE, key, record, {
      ...(handle.ownerId ? { ownerId: handle.ownerId } : {})
    });
    if (!(await this.documents.get(RUN_JOBS_NAMESPACE, handle.runId))) {
      await this.documents.delete(RUN_CLAIMS_NAMESPACE, key);
      throw new JobGoneError(handle.runId);
    }
    handle.record = record;
    return record;
  }

  /**
   * A heartbeat of the holder: the sequence goes up by one. The time is shown;
   * the sequence is what an observer compares.
   *
   * @param {Object} handle - From {@link claim}
   * @param {Object} [update]
   * @param {Object} [update.cursor] - Where the run stands
   * @returns {Promise<Object>} The record as stored
   */
  async heartbeat(handle, { cursor } = {}) {
    return this.transition(handle, 'heartbeat', { cursor });
  }

  /**
   * A holder write into its own epoch (`lease.js`, `HOLDER_TABLE`):
   * `heartbeat`, `wait` (with `waitingOn` and `needs`), `release` (back to
   * queued), `finish` (with `state` done, failed or cancelled and `endState`).
   *
   * A holder that was superseded still writes into its own document; the job
   * reads as the highest epoch says.
   *
   * @param {Object} handle - From {@link claim}
   * @param {string} event
   * @param {Object} [update]
   * @returns {Promise<Object>} The record as stored
   * @throws {JobRecordError} When the table refuses the write
   * @throws {JobGoneError} When the job was deleted; the holder stops
   */
  async transition(handle, event, { state, cursor, waitingOn, needs, endState } = {}) {
    if (!handle?.record) fail('A holder write needs the handle of its claim');
    const decision = decideHolderWrite(handle.record.state, event, state);
    if (!decision.ok) {
      const error = new JobRecordError(`A ${event} is not allowed: ${decision.code}`);
      error.code = decision.code;
      throw error;
    }
    if (isFinalState(decision.state) && !endState) {
      fail('A finish needs an end state');
    }
    const at = this._nowIso();
    return this._write(handle, {
      ...handle.record,
      state: decision.state,
      heartbeatSeq: handle.record.heartbeatSeq + 1,
      heartbeatAt: at,
      cursor: cursor === undefined ? handle.record.cursor : cursorOf(cursor),
      waitingOn: decision.state === 'waiting' ? waitingOnOf(waitingOn) : null,
      needs: needs === undefined ? handle.record.needs : needsOf(needs),
      endState: isFinalState(decision.state) ? endStateOf(endState, at) : null
    });
  }

  /**
   * End a job this worker does not hold: claim the next epoch with the reason
   * `settle`, created in its final state. A queued or waiting job needs no
   * ground; one another worker holds as running needs one (`lease.js`).
   *
   * @param {string} runId
   * @param {Object} params
   * @param {string} params.workerId
   * @param {'failed'|'cancelled'|'done'} [params.state='failed']
   * @param {Object|string} params.endState - `{ code }`
   * @param {string} [params.ground]
   * @returns {Promise<{ok: true, handle: Object} | {ok: false, code: string}>}
   */
  async settle(runId, { workerId, state = 'failed', endState, ground } = {}) {
    return this.claimNext(runId, { reason: 'settle', workerId, ground, state, endState });
  }

  /**
   * The sweep's fence: create exactly the epoch a claimer planned, with the
   * reason `recovered`, in the state `released` and with the attempt
   * unchanged. A claimer that resumes afterwards finds its key taken.
   *
   * @param {string} runId
   * @param {number} epoch - The epoch the claimer planned
   * @param {Object} params
   * @param {string} params.workerId
   * @returns {Promise<{ok: true, handle: Object} | {ok: false, code: string}>}
   */
  async recover(runId, epoch, { workerId } = {}) {
    const planned = await this.planClaim(runId, { reason: 'recovered', workerId });
    if (!planned.ok) return planned;
    // The claimer's create already happened (it took the key planned): the
    // fence would land above it, which it must not.
    if (planned.plan.epoch !== epoch) return { ok: false, code: REFUSALS.SUPERSEDED };
    return this.claim(planned.plan);
  }

  /**
   * Ask the holder of a running job to stop: a create-only marker beside the
   * epochs, which the holder reads at every step. The message on the bus is
   * only the hint.
   *
   * @param {string} runId
   * @param {Object} [params]
   * @param {'owner'|'admin'|'system'} [params.by='owner']
   * @returns {Promise<boolean>} False when a stop was requested before
   */
  async requestStop(runId, { by = 'owner' } = {}) {
    assertRunId(runId);
    const head = await this.documents.get(RUN_JOBS_NAMESPACE, runId);
    const marker = this.seal.seal('stop', {
      v: JOB_RECORD_VERSION,
      runId,
      by: token(by, 'by'),
      requestedAt: this._nowIso()
    });
    try {
      await this.documents.put(RUN_CLAIMS_NAMESPACE, stopKey(runId), marker, {
        etag: null,
        ...(head?.ownerId ? { ownerId: head.ownerId } : {})
      });
      return true;
    } catch (error) {
      if (error instanceof EtagMismatchError) return false;
      throw error;
    }
  }

  /**
   * Whether a stop was requested. A marker that does not verify counts as a
   * request, and so does a job whose head is gone (deleted, also with its
   * user): stopping is never the harmful direction.
   *
   * @param {string} runId
   * @returns {Promise<boolean>}
   */
  async isStopRequested(runId) {
    assertRunId(runId);
    if (!(await this.documents.get(RUN_JOBS_NAMESPACE, runId))) return true;
    const doc = await this.documents.get(RUN_CLAIMS_NAMESPACE, stopKey(runId));
    if (!doc) return false;
    if (doc.data?.runId !== runId || !this.seal.verify('stop', doc.data)) {
      logger.warn('A stop marker of a job does not verify; treating it as a stop', {
        component: COMPONENT,
        runId
      });
    }
    return true;
  }

  /**
   * Claim the answer of a run: create `<runId>__answer` create-only with the
   * epoch of the claimer and the ledger record that is the answer (its `seq`
   * and the epoch it was written under), no text. The create decides which
   * record is the answer; a claimer that loses it reads the winner's claim.
   * A holder creates it only after it flushed the answer to the ledger and
   * passed `assertHolder` (`fencing.js`).
   *
   * @param {string} runId
   * @param {Object} params
   * @param {number} params.epoch - The claimer's epoch
   * @param {number|null} params.recordSeq - The answer's ledger record, null for none
   * @param {number|null} [params.recordEpoch] - The epoch that record was written under
   * @param {string|null} [params.ownerId] - Filed under the job's owner
   * @returns {Promise<{won: boolean, claim: Object|null}>} `claim`: the claim that holds
   */
  async claimAnswer(runId, { epoch, recordSeq, recordEpoch = null, ownerId = null } = {}) {
    assertRunId(runId);
    if (!Number.isInteger(epoch) || epoch < 1)
      fail('An answer claim names the epoch of its holder');
    const seq = Number.isInteger(recordSeq) && recordSeq > 0 ? recordSeq : null;
    const claim = this.seal.seal('answer', {
      v: JOB_RECORD_VERSION,
      runId,
      epoch,
      recordSeq: seq,
      recordEpoch: seq !== null && Number.isInteger(recordEpoch) ? recordEpoch : null,
      claimedAt: this._nowIso()
    });
    try {
      await this.documents.put(RUN_CLAIMS_NAMESPACE, answerKey(runId), claim, {
        etag: null,
        ...(ownerId ? { ownerId } : {})
      });
      return { won: true, claim };
    } catch (error) {
      if (!(error instanceof EtagMismatchError)) throw error;
      return { won: false, claim: await this.readAnswerClaim(runId) };
    }
  }

  /**
   * The answer claim of a run, verified, or null (none, or one that does not
   * verify: such a claim names nothing).
   *
   * @param {string} runId
   * @returns {Promise<Object|null>}
   */
  async readAnswerClaim(runId) {
    assertRunId(runId);
    const doc = await this.documents.get(RUN_CLAIMS_NAMESPACE, answerKey(runId));
    if (!doc?.data) return null;
    if (doc.data.runId !== runId || !this.seal.verify('answer', doc.data)) {
      logger.warn('The answer claim of a run does not verify; it names no answer', {
        component: COMPONENT,
        runId
      });
      return null;
    }
    return doc.data;
  }

  /**
   * End a job whose record does not verify: failed with `JOB_INTEGRITY`,
   * audited, never retried. The epoch is created over the highest one as
   * stored (whatever it says), filed under the owner the store recorded.
   *
   * A highest epoch that verifies and runs under another worker is not
   * settled over (that needs a ground, `lease.js`): its holder is asked to
   * stop instead and ends the job itself.
   *
   * @param {string} runId
   * @param {Object} params
   * @param {string} params.workerId
   * @param {string} [params.record] - Which record did not verify
   * @returns {Promise<{ok: boolean, epoch?: number, stopRequested?: boolean}>}
   */
  async failIntegrity(runId, { workerId, record } = {}) {
    assertRunId(runId);
    assertWorkerId(workerId);
    let outcome = { ok: false };
    for (let tries = 0; tries < 3 && !outcome.ok; tries += 1) {
      const [headDoc, epochs] = await Promise.all([
        this.documents.get(RUN_JOBS_NAMESPACE, runId),
        this._listEpochs(runId)
      ]);
      const top = epochs[epochs.length - 1] || null;
      // Already ended by a valid epoch (another worker got here first).
      if (
        top &&
        isFinalState(top.record?.state) &&
        this._epochValid(runId, top.epoch, top.record)
      ) {
        return { ok: true, epoch: top.epoch, already: true };
      }
      if (
        top?.record?.state === 'running' &&
        top.record.workerId !== workerId &&
        this._epochValid(runId, top.epoch, top.record)
      ) {
        await this.requestStop(runId, { by: 'system' });
        outcome = { ok: false, stopRequested: true };
        break;
      }
      const result = await this.claim(
        {
          runId,
          epoch: (top?.epoch ?? 0) + 1,
          reason: 'settle',
          workerId,
          attempt: Number.isInteger(top?.record?.attempt) ? top.record.attempt : 0,
          ownerId: headDoc?.ownerId ?? top?.ownerId ?? null
        },
        { state: 'failed', endState: { code: JOB_INTEGRITY } }
      );
      if (result.ok) outcome = { ok: true, epoch: result.handle.epoch };
    }
    if (outcome.ok || outcome.stopRequested) {
      try {
        await this._onIntegrity({ runId, record: record ?? null, epoch: outcome.epoch ?? null });
      } catch (error) {
        logger.error('Could not report a job that failed its integrity check', {
          component: COMPONENT,
          runId,
          error: error.message
        });
      }
    }
    return outcome;
  }

  /**
   * Cancel a job and remove it (a user deletion): a holder that runs it is
   * asked to stop, a queued or waiting job is settled as cancelled with
   * `code`, then the job goes ({@link delete}). The holder also stops because
   * the head is gone ({@link isStopRequested}), and its writes are refused
   * from then on, so it cannot file a record under the owner again. The stop
   * and the settle are best effort: a job whose records do not verify is
   * still removed.
   *
   * @param {string} runId
   * @param {Object} params
   * @param {string} params.workerId - The worker that settles
   * @param {string} [params.code='PRINCIPAL_DELETED']
   * @returns {Promise<{head: boolean, claims: number}>}
   */
  async cancelAndDelete(runId, { workerId, code = 'PRINCIPAL_DELETED' } = {}) {
    assertRunId(runId);
    try {
      const job = await this.read(runId);
      if (job && !job.integrity && !isFinalState(job.state)) {
        await this.requestStop(runId, { by: 'system' });
        if (job.state === 'queued' || job.state === 'waiting') {
          await this.settle(runId, { workerId, state: 'cancelled', endState: { code } });
        }
      }
    } catch (error) {
      logger.warn('A job was removed without being cancelled first', {
        component: COMPONENT,
        runId,
        error: error.code || error.name
      });
    }
    return this.delete(runId);
  }

  /**
   * Remove a job: the head first, so nothing can claim it any more, then its
   * epochs, its stop marker and its answer claim.
   *
   * @param {string} runId
   * @returns {Promise<{head: boolean, claims: number}>}
   */
  async delete(runId) {
    assertRunId(runId);
    const head = await this.documents.delete(RUN_JOBS_NAMESPACE, runId);
    let claims = 0;
    const keys = [];
    let cursor = null;
    do {
      const page = await this.documents.list(RUN_CLAIMS_NAMESPACE, {
        prefix: `${runId}__`,
        limit: 1000,
        includeData: false,
        ...(cursor ? { cursor } : {})
      });
      for (const doc of page.items) {
        if (
          epochOfKey(runId, doc.key) !== null ||
          doc.key === stopKey(runId) ||
          doc.key === answerKey(runId)
        ) {
          keys.push(doc.key);
        }
      }
      cursor = page.nextCursor;
    } while (cursor);
    for (const key of keys) {
      if (await this.documents.delete(RUN_CLAIMS_NAMESPACE, key)) claims += 1;
    }
    return { head, claims };
  }
}

/**
 * The default report of a job that failed its integrity check: an audit entry
 * (resource `runJob`, result `failure`), which also counts the security event
 * `job_integrity`. No content: the run id and which record.
 */
async function auditIntegrity({ runId, record, epoch }) {
  const { logAudit } = await import('../../AuditLogService.js');
  logger.error('A job record does not verify; the job ends as failed', {
    component: COMPONENT,
    runId,
    record
  });
  logAudit({
    action: 'verify',
    resource: 'runJob',
    resourceId: runId,
    summary: 'A run record did not verify; the run was ended and is not retried',
    result: 'failure',
    source: 'schedule',
    actor: { id: 'system', name: 'run executor', groups: [], authenticated: false },
    details: { code: JOB_INTEGRITY, ...(record ? { record } : {}), epoch }
  });
}

let defaultStore = null;

/** The process-wide job store. */
export function getJobStore() {
  defaultStore ??= new JobStore();
  return defaultStore;
}

export default JobStore;
