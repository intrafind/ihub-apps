// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The context of a run: who it acts as, where it came from, what it may use.
 *
 * Built once per run by {@link createRunContext} and frozen, all the way down:
 * a seam, a host or a tool that tries to change the principal, its groups or
 * permissions, or the grant of a run throws instead. A change is a new context
 * ({@link withToolGrant}), never an edit.
 *
 * | Field | Meaning |
 * | --- | --- |
 * | `principal` | the identity the run acts as, resolved with its permissions (`principalResolver.js`) |
 * | `principalType` | `user` (a person's account), `client` (an OAuth client or a personal API key acting for its owner), `service` (a service account an admin chose) |
 * | `actor` | who acted: `{ kind, id }` |
 * | `agentId`, `agentVersion` | the agent the run belongs to; `null` until agents exist |
 * | `agentScopeHash` | what the agent could reach as the run was prepared (`agents/consent.js` `consentScopeHash`), so a consent covers the run only for that scope; `null` for a run that is not an agent's |
 * | `origin` | what started the run: `person` (a request of a person or of a program acting for one, inbound `/v1`, MCP and A2A included), `schedule`, or an event no person typed: `followup`, `child_report`, `handoff`, `webhook` |
 * | `schedule` | the scheduled task and its run, for a run with the origin `schedule`: `{ taskId, runId }`; `null` otherwise |
 * | `workflowStep` | whether the run works for a step of a workflow (`RunService.runSegment`): the taint gate holds the calls of such a run on a schedule too |
 * | `unattended` | no person can answer: every origin other than `person`, and every principal other than `user` |
 * | `runId` | the run's own id, set by the run service when it starts the run (`withToolGrant`); `null` before |
 * | `parentRunId`, `depth` | the run or call that started this one (an MCP or A2A caller's id) and how deep it is nested; 0 for a top-level run |
 * | `toolGrant` | the tool ids the run may call; the tool runner refuses any other (`null`: none) |
 * | `integrationGrant` | the installation ids the run may reach, or `null` for what the principal's groups grant |
 * | `approvalRoute` | who answers an approval: `person` (the person in the chat), `owner` (the owner of a scheduled task, later: the run waits), or `deny` where nobody can |
 * | `budget` | limits of the run (`maxToolRounds`, `maxWallClockMs`, `timeoutMs`) |
 * | `taint` | whether the run read untrusted content: true from the step after a tool flagged `untrustedInput` returned (`utils/toolApproval.js` `resolveUntrustedInput`), or from the start for a run started from a tainted one, woken by a report, a handoff or a webhook call, or started in a chat a tainted run wrote into (`chatTaint.js`); never false again |
 *
 * `taint` is the one field that is not frozen data: it is a getter over the
 * run's own state, which only the tool runner sets ({@link markRunTainted})
 * and which never goes back to false. A context derived from it
 * ({@link withToolGrant}) is the same run and reads the same state; a run
 * started from it ({@link childRunContext}) starts with the value it has
 * then. Writing `taint` throws like writing any other field.
 *
 * What the principal carries for the code a run reaches (the request builder,
 * the tools) is derived from these fields here and nowhere else: a scheduled
 * run's principal carries `scheduledRun` (`{ taskId, runId }`, from
 * `schedule`). A caller never sets it on a principal itself, and a value a
 * principal brings along is replaced by the context's.
 *
 * @module services/run/RunContext
 */

import { PRINCIPAL_TYPES, principalTypeOf } from './principalTypes.js';

/**
 * What can start a run: a person, a scheduled task, and the events that wake
 * a run when nobody typed them (#3785): a follow-up, a sub-agent's report, a
 * handoff, a webhook call. Their features start such runs; the taint gate
 * (`seams/taintGate.js`) governs them already.
 */
export const RUN_ORIGINS = Object.freeze([
  'person',
  'schedule',
  'followup',
  'child_report',
  'handoff',
  'webhook'
]);

/**
 * The origins whose runs start tainted: a model or an outside caller wrote
 * what woke them (`events/envelope.js` `TAINTED_ORIGINS`).
 */
export const TAINTED_RUN_ORIGINS = Object.freeze(['child_report', 'handoff', 'webhook']);

/** Who answers an approval of the run. */
export const APPROVAL_ROUTES = Object.freeze(['person', 'owner', 'deny']);

/** How deep a run may be nested. */
export const MAX_RUN_DEPTH = 1;

/** The highest generation a context takes; the wake limits stop a chain long before. */
export const MAX_RUN_GENERATION = 100;

/** Codes of a context that could not be built. */
export const RUN_CONTEXT_ERROR_CODES = Object.freeze({
  /** The principal carries no resolved permissions. */
  PRINCIPAL_UNRESOLVED: 'PRINCIPAL_UNRESOLVED',
  /** A field has a value the context does not know. */
  INVALID: 'RUN_CONTEXT_INVALID'
});

/** A context that could not be built. */
export class RunContextError extends Error {
  /**
   * @param {string} code - one of {@link RUN_CONTEXT_ERROR_CODES}
   * @param {string} message
   */
  constructor(code, message) {
    super(message);
    this.name = 'RunContextError';
    this.code = code;
  }
}

/** The contexts this module built: only these pass {@link isRunContext}. */
const built = new WeakSet();

/**
 * The mutable state of each run, by context: `{ taint, frameDelimiter }`.
 * Contexts of the same run share one state object.
 *
 * @type {WeakMap<Object, {taint: boolean, frameDelimiter: string|null}>}
 */
const runStates = new WeakMap();

/** A fresh run state. */
const newRunState = taint => ({ taint: taint === true, frameDelimiter: null });

/** Sets that are sealed: their `add`, `delete` and `clear` throw. */
const sealedSets = new WeakSet();

/**
 * A `Set` that cannot change once built. It still is a `Set`
 * (`instanceof Set`, `has`, iteration), so the permission checks that read a
 * principal's sets read it unchanged.
 */
class ReadonlySet extends Set {
  constructor(values) {
    super(values);
    sealedSets.add(this);
  }

  add(value) {
    if (sealedSets.has(this)) throw new TypeError('A set of a run context cannot change');
    return super.add(value);
  }

  delete(value) {
    if (sealedSets.has(this)) throw new TypeError('A set of a run context cannot change');
    return super.delete(value);
  }

  clear() {
    if (sealedSets.has(this)) throw new TypeError('A set of a run context cannot change');
    super.clear();
  }
}

const isPlainObject = value => {
  if (!value || typeof value !== 'object') return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
};

/**
 * A frozen copy: plain objects and arrays are copied and frozen, sets become
 * read-only sets. Anything else (a function, an instance of a class) is kept
 * as it is: a context holds data, and the principal of a request is data.
 *
 * @param {unknown} value
 * @returns {unknown}
 */
export function frozenCopy(value) {
  if (Array.isArray(value)) return Object.freeze(value.map(frozenCopy));
  if (value instanceof Set) return new ReadonlySet([...value].map(frozenCopy));
  if (isPlainObject(value)) {
    const copy = {};
    for (const [key, entry] of Object.entries(value)) copy[key] = frozenCopy(entry);
    return Object.freeze(copy);
  }
  return value;
}

/**
 * The scheduled task and run of a run with the origin `schedule` (or
 * `webhook`: a call of the task's webhook started it), or null.
 *
 * @param {unknown} schedule
 * @param {string} origin
 * @returns {{taskId: string, runId: string}|null}
 */
function scheduleOf(schedule, origin) {
  if (schedule === null || schedule === undefined) return null;
  if (origin !== 'schedule' && origin !== 'webhook') {
    throw new RunContextError(
      RUN_CONTEXT_ERROR_CODES.INVALID,
      'Only a run with the origin schedule or webhook names a scheduled task'
    );
  }
  if (!schedule?.taskId || !schedule?.runId) {
    throw new RunContextError(
      RUN_CONTEXT_ERROR_CODES.INVALID,
      'A scheduled run names its task and its run'
    );
  }
  return { taskId: String(schedule.taskId), runId: String(schedule.runId) };
}

/**
 * The principal as the code of the run sees it: the flags the context
 * decides, never the ones the principal brought along.
 *
 * @param {Object} principal
 * @param {{schedule: Object|null}} fields
 * @returns {Object}
 */
function principalWithRunFlags(principal, { schedule }) {
  const { scheduledRun: _scheduledRun, ...rest } = principal;
  return {
    ...rest,
    ...(schedule ? { scheduledRun: { taskId: schedule.taskId, runId: schedule.runId } } : {})
  };
}

const idList = (value, field) => {
  if (value === null || value === undefined) return null;
  if (!Array.isArray(value) && !(value instanceof Set)) {
    throw new RunContextError(RUN_CONTEXT_ERROR_CODES.INVALID, `${field} must be a list of ids`);
  }
  return [...new Set([...value].map(String))];
};

/**
 * Build the frozen context of a run.
 *
 * @param {Object} params
 * @param {Object} params.principal - the resolved principal (`principalResolver.resolvePrincipal`)
 * @param {'user'|'client'|'service'} [params.principalType] - derived from the principal when left out
 * @param {'person'|'schedule'|'followup'|'child_report'|'handoff'|'webhook'} [params.origin='person']
 * @param {{taskId: string, runId: string}|null} [params.schedule] - the scheduled task and its
 *   run; only with the origin `schedule`
 * @param {boolean} [params.workflowStep=false] - the run works for a step of a workflow
 * @param {{kind: string, id: string}} [params.actor]
 * @param {string|null} [params.agentId]
 * @param {string|number|null} [params.agentVersion]
 * @param {string|null} [params.agentScopeHash]
 * @param {string|null} [params.runId] - the run's own id; the run service sets it
 * @param {string|null} [params.parentRunId]
 * @param {number} [params.depth=0]
 * @param {number} [params.generation=0] - how many events no person typed led to this run
 *   (`events/wakeLimits.js`): 0 for a person's run, the waking event's for a woken one
 * @param {Iterable<string>|null} [params.toolGrant]
 * @param {Iterable<string>|null} [params.integrationGrant]
 * @param {'person'|'owner'|'deny'} [params.approvalRoute] - `deny` for an unattended run when
 *   left out
 * @param {Object} [params.budget]
 * @param {boolean} [params.taint=false] - start tainted; always for {@link TAINTED_RUN_ORIGINS}
 * @returns {Readonly<Object>} the context
 * @throws {RunContextError} a principal without resolved permissions, or an unknown value
 */
export function createRunContext(params = {}) {
  const taint = params?.taint === true || TAINTED_RUN_ORIGINS.includes(params?.origin);
  return buildContext(params, newRunState(taint));
}

/**
 * {@link createRunContext} with the run state it reads `taint` from.
 *
 * @private
 */
function buildContext(
  {
    principal,
    principalType,
    origin = 'person',
    schedule = null,
    workflowStep = false,
    actor,
    agentId = null,
    agentVersion = null,
    agentScopeHash = null,
    runId = null,
    parentRunId = null,
    depth = 0,
    generation = 0,
    toolGrant = null,
    integrationGrant = null,
    approvalRoute,
    budget = {}
  } = {},
  state
) {
  if (!principal?.permissions || typeof principal.permissions !== 'object') {
    throw new RunContextError(
      RUN_CONTEXT_ERROR_CODES.PRINCIPAL_UNRESOLVED,
      'A run needs a principal with resolved permissions'
    );
  }
  const type = principalType ?? principalTypeOf(principal);
  if (!PRINCIPAL_TYPES.includes(type)) {
    throw new RunContextError(RUN_CONTEXT_ERROR_CODES.INVALID, `Unknown principal type: ${type}`);
  }
  if (!RUN_ORIGINS.includes(origin)) {
    throw new RunContextError(RUN_CONTEXT_ERROR_CODES.INVALID, `Unknown run origin: ${origin}`);
  }
  if (!Number.isInteger(depth) || depth < 0 || depth > MAX_RUN_DEPTH) {
    throw new RunContextError(
      RUN_CONTEXT_ERROR_CODES.INVALID,
      `A run is nested at most ${MAX_RUN_DEPTH} deep`
    );
  }
  if (!Number.isInteger(generation) || generation < 0 || generation > MAX_RUN_GENERATION) {
    throw new RunContextError(
      RUN_CONTEXT_ERROR_CODES.INVALID,
      `A run's generation is a whole number up to ${MAX_RUN_GENERATION}`
    );
  }
  const scheduled = scheduleOf(schedule, origin);
  const unattended = origin !== 'person' || type !== 'user';
  const route = approvalRoute ?? (unattended ? 'deny' : 'person');
  if (!APPROVAL_ROUTES.includes(route)) {
    throw new RunContextError(RUN_CONTEXT_ERROR_CODES.INVALID, `Unknown approval route: ${route}`);
  }
  const data = {
    principal: principalWithRunFlags(principal, { schedule: scheduled }),
    principalType: type,
    actor: actor ?? { kind: origin === 'person' ? type : origin, id: String(principal.id ?? '') },
    agentId,
    agentVersion,
    agentScopeHash: typeof agentScopeHash === 'string' ? agentScopeHash : null,
    origin,
    schedule: scheduled,
    workflowStep: workflowStep === true,
    unattended,
    runId: runId ? String(runId) : null,
    parentRunId: parentRunId ? String(parentRunId) : null,
    depth,
    generation,
    toolGrant: idList(toolGrant, 'toolGrant'),
    integrationGrant: idList(integrationGrant, 'integrationGrant'),
    approvalRoute: route,
    budget: budget && typeof budget === 'object' ? budget : {}
  };
  const context = {};
  for (const [key, value] of Object.entries(data)) context[key] = frozenCopy(value);
  Object.defineProperty(context, 'taint', {
    enumerable: true,
    get: () => state.taint
  });
  Object.freeze(context);
  runStates.set(context, state);
  built.add(context);
  return context;
}

/**
 * Whether a value is a context {@link createRunContext} built. A copy, or an
 * object of the same shape made elsewhere, is not one.
 *
 * @param {unknown} value
 * @returns {boolean}
 */
export function isRunContext(value) {
  return Boolean(value && typeof value === 'object' && built.has(value));
}

/** The fields {@link createRunContext} takes, read from a context (`taint` is its state's). */
function fieldsOf(context) {
  const { unattended: _unattended, taint: _taint, ...fields } = context;
  return fields;
}

const assertContext = context => {
  if (!isRunContext(context)) {
    throw new RunContextError(RUN_CONTEXT_ERROR_CODES.INVALID, 'Not a run context');
  }
};

/**
 * Mark the run tainted: it read content from outside iHub's control. From
 * now on `taint` reads true on every context of the run, and it never goes
 * back. Only the tool runner calls this (`ToolRunner.js`, once a tool flagged
 * `untrustedInput` returned); `server/tests/architecture/trustRules.test.js`
 * fails for any other caller.
 *
 * @param {Readonly<Object>} context - a run context
 * @returns {boolean} whether the run was clean before
 */
export function markRunTainted(context) {
  assertContext(context);
  const state = runStates.get(context);
  const wasClean = state.taint !== true;
  state.taint = true;
  return wasClean;
}

/**
 * The delimiter of the data frames of a run (`assemble/dataFrame.js`):
 * random, made the first time it is asked for and the same for the whole
 * run, so text stored elsewhere cannot know it.
 *
 * @param {Readonly<Object>} context - a run context
 * @param {() => string} mint - makes a new delimiter
 * @returns {string}
 */
export function frameDelimiterOf(context, mint) {
  assertContext(context);
  const state = runStates.get(context);
  state.frameDelimiter ??= mint();
  return state.frameDelimiter;
}

/**
 * The context of a run that a run starts (a sub-agent): the same principal,
 * origin and approval route, nested one deeper under the run, and tainted if
 * the run is tainted now. A later taint of either run does not reach the
 * other: each has its own state.
 *
 * @param {Readonly<Object>} parent - a run context with its `runId`
 * @param {Object} [fields]
 * @param {Iterable<string>|null} [fields.toolGrant]
 * @param {Iterable<string>|null} [fields.integrationGrant]
 * @param {Object} [fields.budget]
 * @returns {Readonly<Object>}
 * @throws {RunContextError} deeper than {@link MAX_RUN_DEPTH}
 */
export function childRunContext(parent, { toolGrant = null, integrationGrant, budget } = {}) {
  assertContext(parent);
  const fields = fieldsOf(parent);
  return createRunContext({
    ...fields,
    runId: null,
    parentRunId: parent.runId,
    depth: parent.depth + 1,
    toolGrant,
    integrationGrant: integrationGrant === undefined ? fields.integrationGrant : integrationGrant,
    budget: budget === undefined ? fields.budget : budget,
    taint: parent.taint
  });
}

/**
 * The same context with another tool grant and, when given, the run's own id.
 * It is the same run: a taint of one reads on the other.
 *
 * @param {Object} context - a run context
 * @param {Iterable<string>} toolIds
 * @param {Object} [options]
 * @param {string} [options.runId] - the id of the run the context belongs to
 * @returns {Readonly<Object>}
 */
export function withToolGrant(context, toolIds, { runId } = {}) {
  assertContext(context);
  // The same run: the new context reads the run's state, its taint included.
  return buildContext(
    { ...fieldsOf(context), toolGrant: toolIds, runId: runId ?? context.runId },
    runStates.get(context)
  );
}

export default createRunContext;
