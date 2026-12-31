// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * What a chat turn did — the searches it ran, the documents and pages they
 * found, the other tools it called, the workflow steps it went through — kept
 * with the answer, so a user who comes back to the chat can see it.
 *
 * Live, the chat client folds a turn's SSE v2 frames into run state and shows
 * that activity beside the answer; none of it used to reach the store, so a
 * reopened chat showed the answer text and nothing of how it came about. This
 * module folds the same frames on the server, with the same reducer
 * (`shared/run/runReducer.js`) and the same projection
 * (`shared/run/runActivity.js`), and hands the result to the materializer,
 * which stores it on the answer as `activity`.
 *
 * Only runs someone asked to record are folded — the turns of a persisted chat
 * ({@link recordRunActivity}) and the workflow runs a tool starts inside them
 * (their `run/started` names the recorded run as parent). The tap sits on
 * `RunStreamEmitter.emit`, which every frame of a run passes through whether
 * or not a browser is connected, so a turn nobody watched is recorded too.
 *
 * The answer text, reasoning and pictures are not folded — the transcript
 * already stores them — and neither are the frames that only drive a live
 * spinner. What is folded is bounded again before it is stored
 * ({@link boundStoredActivity}): a chat document is read back whole every time
 * the chat opens.
 *
 * A run whose process died never reaches the materializer this way; its
 * activity is rebuilt from the ledger instead ({@link rebuildRunActivity}).
 *
 * @module services/chat/runActivity
 */
import { ACTIVITY_ORIGINS, SKILL_ACTIVATORS, SSE_V2_EVENTS } from '../../../shared/runEvents.js';
import {
  createStreamState,
  reduceRunEvent,
  reduceRunEvents
} from '../../../shared/run/runReducer.js';
import { agentChatRefOf } from '../../../shared/sources/index.js';
import { buildRunActivity } from '../../../shared/run/runActivity.js';
import { normalizePlaces, sharablePlaces } from '../../../shared/run/places.js';
import { observeEmittedEnvelopes, projectLedgerEvent } from '../loop/RunStream.js';
import logger from '../../utils/logger.js';
import { MAX_TODO_ITEMS, MAX_TODO_TEXT, TODO_STATUSES } from '../agents/todoList.js';

const COMPONENT = 'runActivity';

/**
 * Runs recorded at once. A recording is dropped when its answer is stored; the
 * cap only matters for turns that never end in this process, which the
 * oldest-first eviction then forgets.
 */
export const MAX_RECORDINGS = 2000;

/** Tool-progress phases that are provenance rather than a live spinner. */
const RECORDED_PROGRESS_PHASES = new Set(['search.status', 'skill.activation', 'grounding']);

/** Stored bounds — see {@link boundStoredActivity}. */
export const MAX_STORED_TOOL_ITEMS = 100;
export const MAX_STORED_ITEM_SOURCES = 50;
export const MAX_STORED_WORKFLOW_STEPS = 200;
/** Characters of the notes a stored `compaction` row keeps (the live frame's bound). */
export const MAX_STORED_DIGEST_CHARS = 8000;
/** What is left of the notes when the stored activity is over its size. */
const SHORT_DIGEST_CHARS = 1000;
export const MAX_STORED_LIST = 50;
export const MAX_STORED_ACTIVITY_BYTES = 256 * 1024;
const MAX_TEXT_CHARS = 2000;
const MAX_LABEL_CHARS = 500;
/** Length long texts are cut to when the stored activity is still over its size. */
const SHORT_TEXT_CHARS = 200;
const MAX_DETAILS = 20;
const MAX_DETAIL_VALUES = 12;

/**
 * runId → `{ state, children }`: the folded frames of a recorded run and the
 * ids of the workflow runs started inside it.
 * @type {Map<string, {state: Object, children: Set<string>}>}
 */
const recordings = new Map();
/** child runId → the recorded run it belongs to. */
const parentOf = new Map();

let unsubscribe = null;

function ensureTap() {
  if (!unsubscribe) unsubscribe = observeEmittedEnvelopes(observeEnvelope);
}

/**
 * Start recording a run. Idempotent; a run is recorded until its activity is
 * taken or discarded.
 *
 * @param {string} runId
 */
export function recordRunActivity(runId) {
  if (typeof runId !== 'string' || !runId || recordings.has(runId)) return;
  ensureTap();
  recordings.set(runId, { state: createStreamState(runId), children: new Set() });
  while (recordings.size > MAX_RECORDINGS) forget(recordings.keys().next().value);
}

/** Whether a run is being recorded (tests / diagnostics). */
export function isRecordingRunActivity(runId) {
  return recordings.has(runId);
}

function forget(runId) {
  const recording = recordings.get(runId);
  if (!recording) return;
  for (const child of recording.children) parentOf.delete(child);
  recordings.delete(runId);
}

/**
 * The part of a frame the activity needs, or null to skip it. Text, reasoning
 * and pictures are the transcript's; the preview of a tool result and the data
 * of an MCP App view are large and not shown in the activity.
 */
function slim(envelope) {
  const { type, data } = envelope;
  switch (type) {
    case SSE_V2_EVENTS.STEP_DELTA:
      return null;
    case SSE_V2_EVENTS.STEP_COMPLETED: {
      if (!data?.groundingMetadata && !data?.sources) return null;
      return {
        ...envelope,
        data: {
          step: data.step,
          ...(data.groundingMetadata ? { groundingMetadata: data.groundingMetadata } : {}),
          ...(data.sources ? { sources: data.sources } : {})
        }
      };
    }
    case SSE_V2_EVENTS.TOOL_STARTED: {
      const { mcpApp: _view, ...rest } = data || {};
      return { ...envelope, data: rest };
    }
    case SSE_V2_EVENTS.TOOL_COMPLETED: {
      const {
        mcpApp: _view,
        resultPreview: _preview,
        scheduledTaskProposal: _proposal,
        authRequired: _auth,
        // The bytes of a generated file; the stored answer keeps the file as
        // a `document` artifact instead.
        files: _files,
        ...rest
      } = data || {};
      return { ...envelope, data: rest };
    }
    case SSE_V2_EVENTS.TOOL_PROGRESS:
      return RECORDED_PROGRESS_PHASES.has(data?.phase) ? envelope : null;
    // A tool call's sources, which its activity row lists. The answer's whole
    // set is stored as the message's `sources`, not here.
    case SSE_V2_EVENTS.SOURCES_ADDED:
      return data?.callId ? envelope : null;
    // Which projects the turn reached and how: shown with the stored answer.
    case SSE_V2_EVENTS.KNOWLEDGE_SCOPE:
      return envelope;
    // A guardrail's notice on the answer: shown with the stored answer too.
    case SSE_V2_EVENTS.GUARDRAIL_NOTICE:
      return envelope;
    // Earlier results condensed or shortened (#3819): a row of its own.
    case SSE_V2_EVENTS.CONTEXT_COMPACTED:
      return envelope;
    // The goal checks of a run that works until done: a row each.
    case SSE_V2_EVENTS.GOAL_CHECKED:
      return envelope;
    // An agent's to-do list: shown with the call that set it.
    case SSE_V2_EVENTS.TODO_UPDATED:
      return envelope;
    case SSE_V2_EVENTS.PROGRESS_NODE:
      // A reconnecting client is sent the steps again (`replayChatWorkflowProgress`);
      // folding the replay would list every running step twice.
      return data?.progress?.replay ? null : envelope;
    case SSE_V2_EVENTS.META:
      return envelope;
    // A message the person sent that the turn read at a step: the stored
    // activity then keeps the step of each call, so the chat places the stored
    // message among the rows as it did live. The text is stored as the message.
    case SSE_V2_EVENTS.STEER_APPLIED:
      return Number.isInteger(data?.step) && typeof data?.id === 'string'
        ? { ...envelope, data: { id: data.id, kind: 'steer', step: data.step } }
        : null;
    case SSE_V2_EVENTS.RUN_STARTED:
    case SSE_V2_EVENTS.RUN_ENDED:
    case SSE_V2_EVENTS.RUN_PAUSED:
    case SSE_V2_EVENTS.RUN_RESUMED:
      return envelope;
    default:
      return null;
  }
}

/**
 * The tap: fold one emitted frame into the recording it belongs to. Runs on
 * every frame of every stream, so anything unrecorded leaves at once.
 *
 * @param {Object} envelope - SSE v2 envelope as `RunStreamEmitter.emit` built it
 */
export function observeEnvelope(envelope) {
  if (recordings.size === 0 || !envelope || typeof envelope.runId !== 'string') return;
  const { runId, type, data } = envelope;
  let owner = recordings.has(runId) ? runId : parentOf.get(runId);
  if (!owner && type === SSE_V2_EVENTS.RUN_STARTED && recordings.has(data?.parentRunId)) {
    owner = data.parentRunId;
    parentOf.set(runId, owner);
    recordings.get(owner).children.add(runId);
  }
  if (!owner) return;
  const frame = slim(envelope);
  if (!frame) return;
  const recording = recordings.get(owner);
  try {
    recording.state = reduceRunEvent(recording.state, frame);
  } catch (error) {
    logger.warn('Run activity frame not recorded', {
      component: COMPONENT,
      runId,
      type,
      error: error.message
    });
  }
}

/**
 * The activity of a finished run, and the end of its recording. Null when the
 * run was not recorded or did nothing worth showing.
 *
 * @param {string} runId
 * @returns {Object|null}
 */
export function takeRunActivity(runId) {
  const recording = recordings.get(runId);
  if (!recording) return null;
  forget(runId);
  const run = recording.state.runs[runId];
  if (!run) return null;
  const children = [...recording.children]
    .map(childId => recording.state.runs[childId])
    .filter(Boolean);
  return buildRunActivity(finished(run), children.map(finished));
}

/** Stop recording without storing anything (a turn that will never be materialized). */
export function discardRunActivity(runId) {
  forget(runId);
}

/**
 * A run the materializer settles is over, whatever its last frame said: a
 * turn whose `run/ended` went out after this point, or never did, must not
 * read as still running in the stored activity.
 */
function finished(run) {
  return ['completed', 'aborted', 'error', 'budget_exhausted'].includes(run.status)
    ? run
    : { ...run, status: 'aborted' };
}

/**
 * Rebuild a run's activity from its ledger — for a turn whose process died
 * before the answer was stored, so nothing recorded it. The ledger holds the
 * tool calls, their results and the grounding of each step; the live-only
 * frames (iAssistant search status, workflow steps) are not in it.
 *
 * @param {Object} runLog - the RunLog (`readEvents(runId)`)
 * @param {string} runId
 * @returns {Promise<Object|null>}
 */
export async function rebuildRunActivity(runLog, runId) {
  try {
    // A holder's records after it was taken over are not part of the run.
    return activityOfLedger(runId, await runLog.readEvents(runId, { dropLate: true }));
  } catch (error) {
    logger.warn('Run activity not rebuilt from the ledger', {
      component: COMPONENT,
      runId,
      error: error.message
    });
    return null;
  }
}

/** The ledger events of a run as the frames its activity folds. */
function ledgerFrames(events) {
  return (Array.isArray(events) ? events : [])
    .flatMap(ev => projectLedgerEvent(ev))
    .map(slim)
    .filter(Boolean);
}

/**
 * A run's activity from ledger events already read (a run continued after a
 * restart has its journal in hand). Null when they hold nothing to show.
 *
 * @param {string} runId
 * @param {Object[]} events - The run's ledger events, oldest first
 * @returns {Object|null}
 */
export function activityOfLedger(runId, events) {
  const frames = ledgerFrames(events);
  if (frames.length === 0) return null;
  const state = reduceRunEvents(createStreamState(runId), frames);
  const run = state.runs[runId];
  return run ? buildRunActivity(finished(run)) : null;
}

/**
 * Fold a run's journal into its recording before its live frames: a run
 * continued after a restart stores the calls the process before made as well
 * as its own (and the live-only frames of its own, which the ledger lacks).
 * Does nothing when the run is not recorded.
 *
 * @param {string} runId
 * @param {Object[]} events - The journal of the process before, oldest first
 */
export function seedRunActivity(runId, events) {
  const recording = recordings.get(runId);
  if (!recording) return;
  try {
    recording.state = reduceRunEvents(recording.state, ledgerFrames(events));
  } catch (error) {
    logger.warn('Run activity not seeded from the ledger', {
      component: COMPONENT,
      runId,
      error: error.message
    });
  }
}

// ── storage bounds ──────────────────────────────────────────────────────────

function text(value, max = MAX_TEXT_CHARS) {
  if (typeof value !== 'string') return undefined;
  return value.length > max ? `${value.slice(0, max)}…` : value;
}

function strings(list, max = MAX_STORED_LIST, chars = MAX_LABEL_CHARS) {
  if (!Array.isArray(list)) return [];
  return list
    .filter(value => typeof value === 'string' && value)
    .slice(0, max)
    .map(value => text(value, chars));
}

function integer(value) {
  return Number.isInteger(value) ? value : undefined;
}

const SCOPE_MODES = new Set(['loaded', 'searched', 'unavailable']);

/** One project of a stored `knowledge/scope`, bounded. */
function boundScopeProject(project) {
  return compact({
    id: text(project?.id, 100),
    name: text(project?.name, MAX_LABEL_CHARS),
    ownership:
      project?.ownership === 'user' || project?.ownership === 'admin'
        ? project.ownership
        : undefined,
    origin: text(project?.origin, 20),
    mode: SCOPE_MODES.has(project?.mode) ? project.mode : 'unavailable',
    documents: integer(project?.documents),
    tokens: integer(project?.tokens),
    pinned: integer(project?.pinned),
    contributed: typeof project?.contributed === 'boolean' ? project.contributed : undefined,
    overBudget: project?.overBudget === true ? true : undefined,
    excerpted: project?.excerpted === true ? true : undefined,
    cut: integer(project?.cut),
    unavailable: integer(project?.unavailable)
  });
}

function compact(object) {
  return Object.fromEntries(
    Object.entries(object).filter(([, value]) => value !== undefined && value !== null)
  );
}

/** A tool call's source as its activity row shows it: what it is, and whether it was read. */
function boundSource(source) {
  if (!source || typeof source !== 'object' || typeof source.id !== 'string') return null;
  return compact({
    id: text(source.id, MAX_LABEL_CHARS),
    provider: text(source.provider, 100),
    kind: text(source.kind, 20),
    url: text(source.url),
    title: text(source.title, MAX_LABEL_CHARS),
    ref:
      typeof source.ref?.id === 'string'
        ? compact({ id: text(source.ref.id, MAX_LABEL_CHARS), scope: text(source.ref.scope, 256) })
        : undefined,
    origin: ACTIVITY_ORIGINS.includes(source.origin?.kind)
      ? compact({
          kind: source.origin.kind,
          label: source.origin.kind === 'integration' ? text(source.origin.label, 100) : undefined
        })
      : undefined,
    chat: agentChatRefOf(source.chat) ?? undefined,
    read:
      typeof source.read?.ok === 'boolean'
        ? compact({
            ok: source.read.ok,
            words: Number.isInteger(source.read.words) ? source.read.words : undefined,
            truncated: source.read.truncated === true ? true : undefined
          })
        : undefined,
    private: source.private === true
  });
}

function boundDetails(details) {
  if (!Array.isArray(details)) return [];
  return details.slice(0, MAX_DETAILS).map(detail => ({
    name: text(detail?.name, MAX_LABEL_CHARS) || '',
    values: (Array.isArray(detail?.values) ? detail.values : [])
      .slice(0, MAX_DETAIL_VALUES)
      .map(value => ({ text: text(value?.text) || '' })),
    more: Number.isInteger(detail?.more) ? detail.more : 0
  }));
}

function boundToolItem(item) {
  return compact({
    id: text(item.id, MAX_LABEL_CHARS),
    kind: item.kind,
    native: item.native === true ? true : undefined,
    // The server said the hits are on the open web (a shipped engine): a share keeps them.
    publicHits: item.publicHits === true ? true : undefined,
    toolId: text(item.toolId, MAX_LABEL_CHARS),
    name: text(item.name, MAX_LABEL_CHARS),
    // A `skill` row: which skill, and who brought it in (`SKILL_ACTIVATORS`).
    skillId: text(item.skillId, MAX_LABEL_CHARS),
    activatedBy: SKILL_ACTIVATORS.includes(item.activatedBy) ? item.activatedBy : undefined,
    // The system a call ran against ("Brave Search"): kept, so a reopened chat
    // names the provider as the live one did.
    integration: text(item.integration, MAX_LABEL_CHARS),
    status: item.status,
    // The review model let the call run without a card (#4485).
    approvedBy: item.approvedBy === 'review' ? 'review' : undefined,
    // Where the server said the call looked, and what it declared the call
    // came to (hits of a search, 0 included; whether a read delivered text).
    origin: ACTIVITY_ORIGINS.includes(item.origin) ? item.origin : undefined,
    resultCount:
      Number.isInteger(item.resultCount) && item.resultCount >= 0 ? item.resultCount : undefined,
    readOutcome:
      item.readOutcome === 'opened' || item.readOutcome === 'empty' ? item.readOutcome : undefined,
    // Where the call looked (a project, a search profile), by name, with who owns it.
    places: normalizePlaces(item.places).length ? normalizePlaces(item.places) : undefined,
    query: text(item.query),
    queries: item.queries ? strings(item.queries) : undefined,
    url: text(item.url),
    documentId: text(item.documentId, MAX_LABEL_CHARS),
    title: text(item.title, MAX_LABEL_CHARS),
    details: boundDetails(item.details),
    sources: (Array.isArray(item.sources) ? item.sources : [])
      .slice(0, MAX_STORED_ITEM_SOURCES)
      .map(boundSource)
      .filter(Boolean),
    error: text(item.error),
    durationMs: Number.isFinite(item.durationMs) ? item.durationMs : null,
    // The step of the call, kept only for a turn that read a message at a step
    // (see `shared/run/toolActivity`): where the chat places that message.
    // (A compaction row keeps its step among its own fields.)
    step: item.kind === 'compaction' ? undefined : integer(item.step),
    ...(item.kind === 'compaction' ? boundCompactionFields(item) : {}),
    // A `delegate` row: its sub-agent, how it ended and its report.
    child: item.kind === 'delegate' ? boundChild(item.child) : undefined,
    // The to-do list a `todo_write` call set (`todo/updated`): a reopened chat
    // shows the same checklist.
    todo: boundTodo(item.todo)
  });
}

/** The to-do list of a row as it is stored: see `agents/todoList.js`. */
function boundTodo(todo) {
  if (!Array.isArray(todo)) return undefined;
  return todo
    .slice(0, MAX_TODO_ITEMS)
    .map(entry => ({
      text: text(entry?.text, MAX_TODO_TEXT) || '',
      status: TODO_STATUSES.includes(entry?.status) ? entry.status : 'pending'
    }))
    .filter(entry => entry.text);
}

/** The sub-agent of a `delegate` row as it is stored: see `shared/run/toolActivity`. */
function boundChild(child) {
  if (!child || typeof child !== 'object') return undefined;
  const report =
    child.report && typeof child.report === 'object' && text(child.report.id, MAX_LABEL_CHARS)
      ? compact({
          id: text(child.report.id, MAX_LABEL_CHARS),
          name: text(child.report.name, MAX_LABEL_CHARS),
          mimeType: text(child.report.mimeType, 100)
        })
      : undefined;
  const refusal =
    child.refusal && typeof child.refusal === 'object'
      ? compact({
          code: text(child.refusal.code, 100),
          title: text(child.refusal.title, MAX_LABEL_CHARS),
          reason: text(child.refusal.reason, 50)
        })
      : undefined;
  return compact({
    runId: text(child.runId, MAX_LABEL_CHARS),
    title: text(child.title, MAX_LABEL_CHARS),
    state: text(child.state, 50),
    reason: text(child.reason, 50),
    report,
    openQuestions: integer(child.openQuestions),
    unanswered: integer(child.unanswered) > 0 ? integer(child.unanswered) : undefined,
    refusal,
    tokens:
      child.tokens && typeof child.tokens === 'object'
        ? compact({
            inputTokens: integer(child.tokens.inputTokens),
            outputTokens: integer(child.tokens.outputTokens)
          })
        : undefined
  });
}

const COMPACTION_TRIGGERS = new Set(['proactive', 'overflow', 'manual']);

/** What a `compaction` row keeps beyond the common fields: see `shared/run/toolActivity`. */
function boundCompactionFields(item) {
  const kinds = item.kinds && typeof item.kinds === 'object' ? item.kinds : null;
  return compact({
    trigger: COMPACTION_TRIGGERS.has(item.trigger) ? item.trigger : undefined,
    strategy: item.strategy === 'digest' || item.strategy === 'elide' ? item.strategy : undefined,
    lossy: item.lossy === true ? true : undefined,
    fallbackReason: text(item.fallbackReason, 100),
    wrapUp: item.wrapUp === true ? true : undefined,
    itemsSummarised: integer(item.itemsSummarised),
    kinds: kinds
      ? {
          search: integer(kinds.search) ?? 0,
          fetch: integer(kinds.fetch) ?? 0,
          tool: integer(kinds.tool) ?? 0
        }
      : undefined,
    tokensBefore: integer(item.tokensBefore),
    tokensAfter: integer(item.tokensAfter),
    facts: integer(item.facts),
    step: integer(item.step),
    // The notes, as the live row showed them (bounded by the frame already).
    digest: text(item.digest, MAX_STORED_DIGEST_CHARS),
    digestTruncated: item.digestTruncated === true ? true : undefined
  });
}

function boundStep(step) {
  return compact({
    nodeName: text(step?.nodeName, MAX_LABEL_CHARS),
    nodeType: text(step?.nodeType, 100),
    status: text(step?.status, 50),
    workflowName:
      typeof step?.workflowName === 'object' ? step.workflowName : text(step?.workflowName, 300),
    chatVisible: typeof step?.chatVisible === 'boolean' ? step.chatVisible : undefined
  });
}

function jsonBytes(value) {
  return Buffer.byteLength(JSON.stringify(value), 'utf8');
}

/**
 * The activity as it is stored with an answer: known fields only, each list
 * and string bounded, and the whole under {@link MAX_STORED_ACTIVITY_BYTES}.
 * Past that, the sources of each call go first, then the length of the
 * compaction notes, then the argument lists, then the length of queries and errors —
 * the calls themselves stay. An activity still over keeps only its answer
 * source and workflow result.
 *
 * @param {unknown} activity - see `shared/run/runActivity.buildRunActivity`
 * @returns {Object|null}
 */
export function boundStoredActivity(activity) {
  if (!activity || typeof activity !== 'object') return null;
  const out = {};

  const items = activity.toolActivity?.items;
  if (Array.isArray(items) && items.length > 0) {
    out.toolActivity = {
      items: items.slice(0, MAX_STORED_TOOL_ITEMS).map(boundToolItem),
      reading: null
    };
  }
  const summary = activity.searchSummary;
  if (summary && typeof summary === 'object') {
    out.searchSummary = {
      queries: strings(summary.queries),
      applications: strings(summary.applications),
      sources: strings(summary.sources),
      totalHits: Number.isFinite(summary.totalHits) ? summary.totalHits : 0,
      rounds: Number.isInteger(summary.rounds) ? summary.rounds : 0,
      searching: false
    };
  }
  if (Array.isArray(activity.activeSkills) && activity.activeSkills.length > 0) {
    out.activeSkills = activity.activeSkills.slice(0, MAX_STORED_LIST).map(skill =>
      compact({
        name: text(skill?.name, MAX_LABEL_CHARS) || '',
        description: text(skill?.description, MAX_LABEL_CHARS) || '',
        id: text(skill?.id, MAX_LABEL_CHARS),
        activatedBy: SKILL_ACTIVATORS.includes(skill?.activatedBy) ? skill.activatedBy : undefined
      })
    );
  }
  if (Array.isArray(activity.workflowSteps) && activity.workflowSteps.length > 0) {
    // The end of a long run is what led to the answer; the execution page has
    // the whole history.
    out.workflowSteps = activity.workflowSteps.slice(-MAX_STORED_WORKFLOW_STEPS).map(boundStep);
  }
  if (activity.workflowResult && typeof activity.workflowResult === 'object') {
    out.workflowResult = compact({
      status: text(activity.workflowResult.status, 50),
      executionId: text(activity.workflowResult.executionId, 200),
      workflowName:
        typeof activity.workflowResult.workflowName === 'object'
          ? activity.workflowResult.workflowName
          : text(activity.workflowResult.workflowName, 300)
    });
  }
  if (typeof activity.outputFormat === 'string' && activity.outputFormat) {
    out.outputFormat = text(activity.outputFormat, 50);
  }
  // The run of a planned agent the answer shows the plan of (its plan card).
  if (typeof activity.planRunId === 'string' && activity.planRunId) {
    out.planRunId = text(activity.planRunId, 200);
  }
  // Which projects the turn reached and how (#1036): the badge of the stored
  // answer. Counts and modes only; the names are what the badge shows.
  const scopeProjects = activity.knowledgeScope?.projects;
  if (Array.isArray(scopeProjects) && scopeProjects.length > 0) {
    out.knowledgeScope = compact({
      budgetTokens: integer(activity.knowledgeScope.budgetTokens),
      projects: scopeProjects.slice(0, MAX_STORED_LIST).map(boundScopeProject)
    });
  }

  if (out.toolActivity && jsonBytes(out) > MAX_STORED_ACTIVITY_BYTES) {
    const trims = [
      item => ({ ...item, sources: item.sources.slice(0, 5) }),
      item =>
        item.digest && item.digest.length > SHORT_DIGEST_CHARS
          ? { ...item, digest: text(item.digest, SHORT_DIGEST_CHARS), digestTruncated: true }
          : item,
      item => ({ ...item, details: [], sources: [], digest: undefined })
    ];
    for (const trim of trims) {
      out.toolActivity.items = out.toolActivity.items.map(trim);
      if (jsonBytes(out) <= MAX_STORED_ACTIVITY_BYTES) break;
    }
  }
  if (jsonBytes(out) > MAX_STORED_ACTIVITY_BYTES && out.workflowSteps) {
    out.workflowSteps = out.workflowSteps.slice(-20);
  }
  // Still over: what is left is the long text the trims above keep — queries
  // and error messages. Shorten it; the calls and their order stay.
  if (jsonBytes(out) > MAX_STORED_ACTIVITY_BYTES) {
    if (out.toolActivity) {
      out.toolActivity.items = out.toolActivity.items.map(item =>
        compact({
          ...item,
          query: text(item.query, SHORT_TEXT_CHARS),
          queries: item.queries ? strings(item.queries, 5, SHORT_TEXT_CHARS) : undefined,
          error: text(item.error, SHORT_TEXT_CHARS)
        })
      );
    }
    if (out.searchSummary) {
      out.searchSummary.queries = strings(out.searchSummary.queries, 5, SHORT_TEXT_CHARS);
    }
  }
  // Still over: the older to-do lists go, the latest one stays (a run can
  // send many lists of up to 30 items each).
  if (jsonBytes(out) > MAX_STORED_ACTIVITY_BYTES && out.toolActivity) {
    const items = out.toolActivity.items;
    let latest = -1;
    for (let i = items.length - 1; i >= 0 && latest < 0; i -= 1) if (items[i].todo) latest = i;
    out.toolActivity.items = items.map((item, i) =>
      item.todo && i !== latest ? { ...item, todo: undefined } : item
    );
  }
  // The ceiling holds whatever the run did. Past it only what the answer badge,
  // the execution link and the plan card read is kept, and nothing when even that is over.
  if (jsonBytes(out) > MAX_STORED_ACTIVITY_BYTES) {
    const minimal = compact({
      workflowResult: out.workflowResult,
      outputFormat: out.outputFormat,
      planRunId: out.planRunId
    });
    return Object.keys(minimal).length > 0 && jsonBytes(minimal) <= MAX_STORED_ACTIVITY_BYTES
      ? minimal
      : null;
  }

  return Object.keys(out).length > 0 ? out : null;
}

/**
 * Calls whose hits are public pages: what they found is on the open web, not
 * behind the owner's permissions. The server says so (`publicHits`, a shipped
 * web search engine), never the tool id; provider-run web search (`native`) is
 * too. The page reader is not: hosts on the SSL whitelist bypass its
 * private-address guard, so a page it read may be an intranet one.
 */
function isPublicWebItem(item) {
  return item?.native === true || item?.publicHits === true;
}

/**
 * The activity as a share carries it. What the turn did stays — which tools
 * it called, what it searched for, whether each call succeeded, the workflow
 * steps — but nothing a call found or read with the owner's permissions or
 * from the owner's network: iFinder and configured sources, MCP and intranet
 * tools, metadata lookups, pages read by the page reader. That is also why a
 * share drops `citations` (see `ChatShareRepository.MESSAGE_FIELDS_DROPPED`).
 * Only the public web search tools keep their hits, arguments and errors;
 * every other call keeps its name, query and status. The iAssistant summary keeps its queries and counts and
 * loses the application and source names of its hits, and the workflow
 * result loses the link to an execution a viewer cannot open.
 *
 * @param {Object|null} activity - stored activity
 * @returns {Object|null}
 */
export function shareableActivity(activity) {
  if (!activity || typeof activity !== 'object') return null;
  const out = { ...activity };
  if (Array.isArray(activity.toolActivity?.items)) {
    out.toolActivity = {
      ...activity.toolActivity,
      items: activity.toolActivity.items.map(item =>
        isPublicWebItem(item)
          ? item
          : compact({
              id: item?.id,
              kind: item?.kind,
              toolId: item?.toolId,
              name: item?.name,
              activatedBy: item?.activatedBy,
              status: item?.status,
              approvedBy: item?.approvedBy === 'review' ? 'review' : undefined,
              // The kind of system and what the call came to are the viewer's
              // to read; the integration's name and a user's project never leave
              // the owner's share (see the public web items above). Only the
              // names of what an admin owns (`places`) do.
              origin: item?.origin,
              resultCount: item?.resultCount,
              readOutcome: item?.readOutcome,
              // What an admin owns may be named; a user's project is the owner's.
              places: sharablePlaces(item?.places).length
                ? sharablePlaces(item?.places)
                : undefined,
              query: item?.query,
              queries: item?.queries,
              // A sub-agent: its task and how it ended; its report and run stay the owner's.
              child: item?.child
                ? compact({ title: item.child.title, state: item.child.state })
                : undefined,
              // A compaction row says that results were condensed, and how
              // many; the notes hold what the calls found, and stay out.
              ...(item?.kind === 'compaction'
                ? {
                    trigger: item.trigger,
                    strategy: item.strategy,
                    lossy: item.lossy,
                    itemsSummarised: item.itemsSummarised,
                    kinds: item.kinds
                  }
                : {}),
              details: [],
              sources: [],
              error: null,
              durationMs: item?.durationMs ?? null,
              // Where the chat places a message the turn read at a step; not sensitive.
              step: item?.step
            })
      )
    };
  }
  if (activity.searchSummary) {
    out.searchSummary = { ...activity.searchSummary, applications: [], sources: [] };
  }
  if (activity.workflowResult) {
    const { executionId: _execution, ...result } = activity.workflowResult;
    out.workflowResult = result;
  }
  // The plan is read from the owner's run, which a viewer cannot open.
  delete out.planRunId;
  // A user project's id and name are the owner's; a viewer of the shared
  // chat learns that a project was used and how, not which one.
  if (Array.isArray(activity.knowledgeScope?.projects)) {
    out.knowledgeScope = {
      ...activity.knowledgeScope,
      projects: activity.knowledgeScope.projects.map(project =>
        project?.ownership === 'user' ? { ...project, id: null, name: null } : project
      )
    };
  }
  return out;
}

/** Test hook: forget every recording. */
export function _resetRunActivity() {
  recordings.clear();
  parentOf.clear();
}
