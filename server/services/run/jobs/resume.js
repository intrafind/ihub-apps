// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Continuing a run after a restart (#3777).
 *
 * Two questions, answered without a model call:
 *
 * 1. **Is the job picked up?** ({@link pickupVerdict}) A job whose holder
 *    ended (its process stopped, or it put the job back at a shutdown) is
 *    picked up again only when it can be resumed (`head.resumable`: the run
 *    ledger records it), it was written by this format of the job record, it
 *    showed its last sign of life less than `platform.runs.resumeMaxAgeMinutes`
 *    ago (a job from a restored backup is older and starts nothing), and it
 *    was picked up fewer than `platform.runs.maxAttempts` times. Otherwise it
 *    ends, with a code that says why.
 * 2. **Where does it go on?** ({@link planResume}) The transcript is rebuilt
 *    from the run's journal: the messages of the last model call of the loop
 *    (`request/header`, replayed from its first full copy through the deltas),
 *    with the documents and pictures that the journal keeps as references to
 *    chat files read back from the files ({@link rehydrateMessages}), each
 *    checked against the SHA-256 and the length the reference recorded. The
 *    result must hash to what the call recorded ({@link transcriptVerified}):
 *    its `messagesHash`, or, when its messages carried `fileData` (which the
 *    journal leaves out, `ledgerMessages.js`), its `contentHash` over the same
 *    messages without it. A difference, or a file that was deleted or
 *    changed, ends the run as interrupted with that reason. What the model
 *    answered to that call, if the journal has it, is put back, and each of
 *    its tool calls gets a disposition:
 *
 *    | The call | On resume |
 *    |---|---|
 *    | its result is recorded | the tool message the model got is used, nothing runs |
 *    | its result is recorded, but not what the model got (a picture, an unreadable copy) | as started, no result |
 *    | it never started (no `tool/call`) | it runs |
 *    | started, no result, trusted read-only | it runs again |
 *    | started, no result, anything else | the run stops: the outcome is unknown (`UNKNOWN_OUTCOME`), and nothing is repeated; it needs its owner (`needs: [{ kind: 'unknown_outcome', callId, toolId, action }]`, ids only) |
 *
 *    Each call is judged by the tool the run offered under its name, whatever
 *    the name looks like: an `app__<id>` tool of an integration is judged by
 *    its own declaration. (An app called as a tool in-process, judged by the
 *    tools of the app, no longer exists since #4024; `delegate` brings its
 *    own rule.)
 *
 *    A model answer that was streaming (no `message/assistant` yet), or one
 *    that ended without a tool call before the run ended, is discarded, and
 *    the model call is made again.
 *
 * A run whose journal ended already (`run/end`, a pause among them) is not
 * continued: the job only records its end.
 *
 * A run taken over from a holder that showed no sign of life (`takeover`)
 * resumes the same way. The old holder may have gone on writing after the
 * takeover; its records name a lower epoch than the `run/resumed` of the new
 * holder and are left out (`fencing.dropLateRecords`).
 *
 * 3. **Run again** ({@link planRunAgain}): the owner of a run that stopped at a
 *    call whose outcome is unknown may repeat it (`services/run/runAgain.js`).
 *    A new run continues the same rebuilt transcript with that call under a
 *    new id.
 *
 * @module services/run/jobs/resume
 */
import crypto from 'node:crypto';
import { RUN_LOG_EVENTS } from '../../../../shared/runEvents.js';
import {
  documentBlockOfReference,
  findDocumentReferences
} from '../../../../shared/promptContext.js';
import { isTrustedReadOnly } from '../../../utils/toolApproval.js';
import { repairToolArguments } from '../../loop/toolArgs.js';
import { hashPayload } from '../../loop/RunLog.js';
import { JOB_FORMAT_VERSION } from './JobStore.js';
import { releasedByHolder } from './lease.js';
import { dropLateRecords } from './fencing.js';

/** The kind of the need a run records when a call's outcome is unknown. */
export const UNKNOWN_OUTCOME_NEED = 'unknown_outcome';

/** The end codes of a run that could not be continued after a restart. */
export const RESUME_CODES = Object.freeze({
  /** Not resumable: the run ledger did not record it, or its kind never continues. */
  INTERRUPTED: 'INTERRUPTED',
  /** Picked up more often than `maxAttempts` allows. */
  PICKUP_LIMIT: 'PICKUP_LIMIT',
  /** Its last sign of life is older than `resumeMaxAgeMinutes` (a restored backup, a long outage). */
  EXPIRED: 'RESUME_EXPIRED',
  /** Written by an older format of the job record. */
  FORMAT: 'RESUME_FORMAT_OUTDATED',
  /** The transcript rebuilt from the journal is not the one the model got. */
  TRANSCRIPT_CHANGED: 'RESUME_TRANSCRIPT_CHANGED',
  /** A file the transcript names was deleted or changed. */
  FILE_MISSING: 'RESUME_FILE_MISSING',
  /** A call that may change something started and has no result. */
  UNKNOWN_OUTCOME: 'UNKNOWN_OUTCOME'
});

/** The purpose of the loop's own model calls (`AgentLoop`): the calls a resume continues. */
export const LOOP_PURPOSE = 'agent-step';

/** The reason a resume names on `run/resumed`. */
export const PICKUP_REASON = 'pickup';

const DATA_URL_PREFIX = /^data:[^,]*;base64,/;

/** Keys `ledgerMessages.imageRef` adds to a picture it keeps as a reference. */
const IMAGE_REF_KEYS = new Set(['sha256', 'bytes', 'base64At', 'dataUrl']);

function sha256(value) {
  return crypto.createHash('sha256').update(value).digest('hex');
}

/** A failure of the rebuild that ends the run with `code`. */
class ResumeStop extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'ResumeStop';
    this.code = code;
  }
}

// ---------------------------------------------------------------------------
// 1. Is the job picked up?
// ---------------------------------------------------------------------------

/**
 * The attempt a pickup gives a job: a job its holder put back at a shutdown
 * (`released`) keeps its attempt, one whose holder's process ended gets the
 * next. Mirrors `lease.nextAttempt` for the reason `pickup`.
 *
 * @param {Object|null} latest - The highest epoch (data)
 * @returns {number}
 */
export function pickupAttemptOf(latest) {
  const base = Number.isInteger(latest?.attempt) ? latest.attempt : 0;
  if (releasedByHolder(latest)) return Math.max(base, 1);
  return base + 1;
}

/**
 * Whether a job whose holder ended is picked up, or ends.
 *
 * @param {Object} params
 * @param {Object} params.head - The job head
 * @param {Object|null} params.latest - The highest epoch (data)
 * @param {number} params.now - ms
 * @param {{maxAttempts: number, resumeMaxAgeMinutes: number}} params.settings - `runLimitSettings`
 * @param {number|null} [params.ageFloor] - ms: the age is counted from no earlier than this
 *   (the resume of a pause of unattended runs, `unattendedPause.pauseAgeFloor`)
 * @returns {{pickup: true, attempt: number} | {pickup: false, code: string}}
 */
export function pickupVerdict({ head, latest, now, settings, ageFloor = null }) {
  if (head?.resumable !== true) return { pickup: false, code: RESUME_CODES.INTERRUPTED };
  if (head.formatVersion !== JOB_FORMAT_VERSION)
    return { pickup: false, code: RESUME_CODES.FORMAT };
  const attempt = pickupAttemptOf(latest);
  // Every attempt after the first is a pickup.
  const maxAttempts = Number.isFinite(settings?.maxAttempts) ? settings.maxAttempts : 2;
  if (attempt - 1 > maxAttempts) return { pickup: false, code: RESUME_CODES.PICKUP_LIMIT };
  const maxAgeMs = (Number(settings?.resumeMaxAgeMinutes) || 0) * 60_000;
  const seen = Date.parse(latest?.heartbeatAt || head.createdAt || '');
  const lastSign =
    Number.isFinite(seen) && Number.isFinite(ageFloor) ? Math.max(seen, ageFloor) : seen;
  if (!(maxAgeMs > 0) || !Number.isFinite(lastSign) || now - lastSign > maxAgeMs) {
    return { pickup: false, code: RESUME_CODES.EXPIRED };
  }
  return { pickup: true, attempt };
}

// ---------------------------------------------------------------------------
// 2. The journal
// ---------------------------------------------------------------------------

const LIFECYCLE = new Set([
  RUN_LOG_EVENTS.RUN_START,
  RUN_LOG_EVENTS.RUN_END,
  RUN_LOG_EVENTS.RUN_RESUMED
]);

/**
 * What a run's journal says about where it stands: whether it started and
 * ended, the last model call of its loop with the messages it was given (as
 * the journal keeps them), and what came after that call.
 *
 * @param {Object[]} events - The journal, oldest first
 * @returns {{started: boolean, ended: Object|null, header: Object|null, messages: Array|null,
 *   assistant: Object|null, calls: Map<string, Object>, results: Map<string, Object>}}
 */
export function readJournal(events) {
  // What a holder wrote after it was taken over is not part of the run.
  const list = dropLateRecords(events).events;
  let started = false;
  let lastLifecycle = null;
  let messages = null;
  let header = null;
  let headerMessages = null;
  let headerIndex = -1;
  for (const [index, event] of list.entries()) {
    if (event?.type === RUN_LOG_EVENTS.RUN_START) started = true;
    if (LIFECYCLE.has(event?.type)) lastLifecycle = event;
    if (event?.type !== RUN_LOG_EVENTS.REQUEST_HEADER) continue;
    const data = event.data || {};
    // Every model call of the run moves the copy on, whatever its purpose:
    // the deltas are against the call before, of any purpose.
    if (data.reason === 'initial' || data.reason === 'change') {
      messages = Array.isArray(data.messages) ? [...data.messages] : null;
    } else if (data.reason === 'append') {
      messages =
        messages && Array.isArray(data.messagesDelta) ? [...messages, ...data.messagesDelta] : null;
    }
    if (messages && messages.length !== data.messageCount) messages = null;
    if ((data.purpose ?? LOOP_PURPOSE) === LOOP_PURPOSE) {
      header = data;
      headerMessages = messages;
      headerIndex = index;
    }
  }
  const ended = lastLifecycle?.type === RUN_LOG_EVENTS.RUN_END ? lastLifecycle : null;
  let assistant = null;
  const calls = new Map();
  const results = new Map();
  for (const event of headerIndex >= 0 ? list.slice(headerIndex + 1) : []) {
    const data = event?.data || {};
    if (event.type === RUN_LOG_EVENTS.MESSAGE_ASSISTANT && !assistant) assistant = data;
    else if (event.type === RUN_LOG_EVENTS.TOOL_CALL && data.callId) calls.set(data.callId, data);
    else if (event.type === RUN_LOG_EVENTS.TOOL_RESULT && data.callId) {
      results.set(data.callId, data);
    }
  }
  return { started, ended, header, messages: headerMessages, assistant, calls, results };
}

/**
 * The answer a journal record holds, as `{ seq, epoch, content, finishReason,
 * knowledgeSources?, answerBasis?, provenance?, sources?, output? }`: the
 * `run/end` of a completed run that carries its `answer` (every step's text,
 * the sources and the structured output as the chat stores them, with the
 * basis and provenance of the end), or, in a journal written before
 * the end carried it, the last model answer (`message/assistant`) with the
 * sources of the `run/end` after it. Null for any other record.
 *
 * @param {Object} record - The record an answer claim names
 * @param {Object|null} [end] - The `run/end` of the run (for a `message/assistant`)
 * @returns {Object|null}
 */
export function answerOfRecord(record, end = null) {
  if (!record || !Number.isInteger(record.seq)) return null;
  let content;
  let endData;
  let stored = {};
  if (record.type === RUN_LOG_EVENTS.RUN_END) {
    if (typeof record.data?.answer?.content !== 'string') return null;
    content = record.data.answer.content;
    endData = record.data;
    stored = record.data.answer;
  } else if (record.type === RUN_LOG_EVENTS.MESSAGE_ASSISTANT) {
    content = typeof record.data?.content === 'string' ? record.data.content : '';
    endData = end?.type === RUN_LOG_EVENTS.RUN_END ? end.data || {} : {};
  } else {
    return null;
  }
  return {
    seq: record.seq,
    epoch: Number.isInteger(record.epoch) ? record.epoch : null,
    content,
    finishReason: endData.finishReason ?? record.data?.finishReason ?? null,
    ...(Array.isArray(endData.knowledgeSources)
      ? { knowledgeSources: endData.knowledgeSources }
      : {}),
    ...(Array.isArray(endData.answerBasis) ? { answerBasis: endData.answerBasis } : {}),
    ...(endData.provenance ? { provenance: endData.provenance } : {}),
    ...(stored.sources ? { sources: stored.sources } : {}),
    ...(stored.output === undefined ? {} : { output: stored.output }),
    ...(stored.tainted === true ? { tainted: true } : {})
  };
}

/**
 * The answer of a run whose journal ended with a completed run, or null when
 * the journal did not end, or ended otherwise (see {@link answerOfRecord}).
 * Late records of a holder that was taken over are left out. This is the
 * record an answer claim names (`JobStore.claimAnswer`).
 *
 * @param {Object[]} events - The journal, oldest first
 * @returns {Object|null}
 */
export function finalAnswerRecord(events) {
  const list = dropLateRecords(events).events;
  let end = -1;
  for (let index = list.length - 1; index >= 0; index -= 1) {
    if (LIFECYCLE.has(list[index]?.type)) {
      end = list[index].type === RUN_LOG_EVENTS.RUN_END ? index : -1;
      break;
    }
  }
  if (end === -1 || list[end].data?.status !== 'completed') return null;
  const own = answerOfRecord(list[end]);
  if (own) return own;
  for (let index = end - 1; index >= 0; index -= 1) {
    const event = list[index];
    if (LIFECYCLE.has(event?.type)) return null;
    if (event?.type !== RUN_LOG_EVENTS.MESSAGE_ASSISTANT) continue;
    return answerOfRecord(event, list[end]);
  }
  return null;
}

// ---------------------------------------------------------------------------
// 3. Files
// ---------------------------------------------------------------------------

/**
 * The lookups that read back what the journal keeps as references: a stored
 * document's text, and a stored picture or scanned page as base64.
 *
 * @param {Object} params
 * @param {Array<{type: string, id: string}>} params.scopes - Where the files are (the chat, a task)
 * @param {Object} [params.repository] - `ChatFileRepository` (default the process-wide one)
 * @returns {{readText: (fileId: string) => Promise<string|null>,
 *   readImage: (fileId: string, page?: number) => Promise<string|null>}}
 */
export function chatFileLookup({ scopes, repository } = {}) {
  const repo = async () =>
    repository || (await import('../../chatFiles/ChatFileRepository.js')).getChatFileRepository();
  const inScopes = async read => {
    const files = await repo();
    if (!files?.isAvailable?.()) return null;
    for (const scope of scopes || []) {
      const found = await read(files, scope);
      if (found) return found;
    }
    return null;
  };
  return {
    async readText(fileId) {
      const stored = await inScopes((files, scope) => files.getText(scope, fileId));
      return typeof stored?.text === 'string' ? stored.text : null;
    },
    async readImage(fileId, page) {
      if (Number.isInteger(page)) {
        const stored = await inScopes((files, scope) => files.getText(scope, fileId));
        const image = stored?.pageImages?.[page];
        return typeof image === 'string' ? image.replace(DATA_URL_PREFIX, '') : null;
      }
      const original = await inScopes((files, scope) => files.getOriginal(scope, fileId));
      return Buffer.isBuffer(original?.data) ? original.data.toString('base64') : null;
    }
  };
}

/** A picture the journal keeps as a reference, back as the model got it. */
async function rehydrateImage(entry, files) {
  if (
    !entry ||
    typeof entry !== 'object' ||
    entry.base64 !== undefined ||
    !entry.fileId ||
    typeof entry.sha256 !== 'string' ||
    !Number.isInteger(entry.base64At)
  ) {
    return entry;
  }
  const raw = await files.readImage(entry.fileId, entry.page);
  if (typeof raw !== 'string') {
    throw new ResumeStop(RESUME_CODES.FILE_MISSING, 'A picture of the run is gone');
  }
  if (sha256(Buffer.from(raw, 'base64')) !== entry.sha256) {
    throw new ResumeStop(RESUME_CODES.FILE_MISSING, 'A picture of the run changed');
  }
  const keys = Object.keys(entry).filter(key => !IMAGE_REF_KEYS.has(key));
  keys.splice(Math.min(entry.base64At, keys.length), 0, 'base64');
  const base64 = `${entry.dataUrl || ''}${raw}`;
  return Object.fromEntries(keys.map(key => [key, key === 'base64' ? base64 : entry[key]]));
}

/**
 * The messages as the model got them, from the journal's copy: each document
 * reference in a user message replaced by the document's block, each picture
 * reference by the picture. A picture that is gone or changed ends the rebuild
 * with `RESUME_FILE_MISSING`. A document reference that cannot be read back
 * (the file is gone, or its text no longer matches the SHA-256 and length the
 * reference recorded) is left as it stands and counted in `missing`: the
 * journal writes references only into the messages that carried documents,
 * and text a person typed or a tool returned can look like one. Whether the
 * result is the transcript the model got is the hash's to say
 * ({@link transcriptVerified}); a mismatch with a reference missing ends the
 * run as `RESUME_FILE_MISSING`.
 *
 * @param {Array} messages - The journal's copy (`request/header`)
 * @param {{readText: Function, readImage: Function}} files - See {@link chatFileLookup}
 * @returns {Promise<{messages: Array, missing: number}>}
 * @throws {Error} With `code` `RESUME_FILE_MISSING` (a picture)
 */
export async function rehydrateMessages(messages, files) {
  const out = [];
  let missing = 0;
  for (const message of messages) {
    if (!message || typeof message !== 'object') {
      out.push(message);
      continue;
    }
    const copy = { ...message };
    if (copy.role === 'user' && typeof copy.content === 'string') {
      for (const reference of findDocumentReferences(copy.content)) {
        const text = reference.fileId ? await files.readText(reference.fileId) : null;
        if (
          typeof text !== 'string' ||
          text.length !== reference.chars ||
          sha256(text) !== reference.textSha256
        ) {
          missing += 1;
          continue;
        }
        const block = documentBlockOfReference(reference.tag, text);
        copy.content = copy.content.replace(reference.tag, () => block);
      }
    }
    if (Array.isArray(copy.imageData)) {
      const images = [];
      for (const image of copy.imageData) images.push(await rehydrateImage(image, files));
      copy.imageData = images;
    } else if (copy.imageData !== undefined) {
      copy.imageData = await rehydrateImage(copy.imageData, files);
    }
    out.push(copy);
  }
  return { messages: out, missing };
}

// ---------------------------------------------------------------------------
// 4. Dispositions
// ---------------------------------------------------------------------------

/** The mark `AgentLoop.previewValue` puts at the end of a preview it cut. */
const PREVIEW_CUT = /…\[truncated \d+ chars\]$/;

/**
 * The tool message's content the model got for a call whose result the
 * journal recorded, exactly: the preview when it holds the whole content,
 * else the copy the loop stored beside it (`contentSpill`: the bounded wrapper
 * of a spilled result, the full text otherwise). Never the spilled original
 * (the model saw the wrapper) and never a text made up here (a failed call's
 * content says it failed). Null when that content cannot be had: a result
 * with a picture (the journal keeps none of it), a copy that cannot be read
 * back, or a cut preview without a copy. The call then counts as one without
 * a result.
 *
 * @returns {Promise<string|null>}
 */
async function recordedResult(result, readSpill) {
  if (result.hasImage) return null;
  if (result.contentSpill) {
    if (typeof readSpill !== 'function') return null;
    try {
      const content = await readSpill(result.contentSpill);
      return typeof content === 'string' ? content : null;
    } catch {
      return null;
    }
  }
  const preview = result.resultPreview;
  if (typeof preview !== 'string' || PREVIEW_CUT.test(preview)) return null;
  return preview;
}

/**
 * The disposition of each call of the model's last answer. A started call
 * without a result is judged by the tool the run offered under its name
 * (`toolOf`), never by the name alone.
 *
 * @returns {Promise<{pendingCalls: Array, unknown: Object|null}>}
 */
async function dispositionsOf(calls, journal, { toolOf, readSpill }) {
  const pendingCalls = [];
  for (const call of calls) {
    const id = call.id;
    const name = call.function.name;
    const result = journal.results.get(id);
    const recorded = result ? await recordedResult(result, readSpill) : null;
    if (recorded !== null) {
      pendingCalls.push({
        call,
        disposition: 'result',
        result: recorded,
        // Masked on its way to the model, as when the tool ran (#4434).
        ...(Array.isArray(result.guardrailMask) && result.guardrailMask.length
          ? { guardrailMask: result.guardrailMask }
          : {})
      });
      continue;
    }
    // A result whose content cannot be handed back counts as none: the call
    // started.
    const started = journal.calls.get(id) || (result ? { toolId: result.toolId } : null);
    // Never started: a call that may change something is on disk before it
    // runs (the flush rule), so this one did not run.
    if (!started) {
      pendingCalls.push({ call, disposition: 'run' });
      continue;
    }
    if (isTrustedReadOnly(toolOf(name))) {
      pendingCalls.push({ call, disposition: 'run' });
      continue;
    }
    const toolId = String(started.toolId || name);
    return {
      pendingCalls,
      unknown: { callId: String(id), toolId, action: actionOf(toolOf(name), toolId) }
    };
  }
  return { pendingCalls, unknown: null };
}

/**
 * The action a call ran, as an id: the action of an integration
 * (`_integration.action`), or the tool's id. Never its arguments.
 *
 * @param {Object|null} tool - The tool the run offered under the call's name
 * @param {string} toolId
 * @returns {string}
 */
function actionOf(tool, toolId) {
  const action = tool?._integration?.action;
  return typeof action === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:@+-]{0,199}$/.test(action)
    ? action
    : toolId;
}

/** The need a run that stopped at `unknown` records: ids only, never arguments. */
export function unknownOutcomeNeed(unknown) {
  return {
    kind: UNKNOWN_OUTCOME_NEED,
    callId: unknown.callId,
    toolId: unknown.toolId,
    action: unknown.action
  };
}

/**
 * Whether the rebuilt transcript is the one the model got: it hashes to the
 * call's `contentHash` (recorded when its messages carried `fileData`, which
 * the journal leaves out) or else to its `messagesHash`. Never skipped: a
 * changed, added or reordered message, a delta replayed against the wrong
 * base, or a reference resolved where the model saw plain text fails it.
 *
 * @param {Array} messages - The rebuilt messages
 * @param {Object} journal - {@link readJournal}
 * @returns {boolean}
 */
export function transcriptVerified(messages, journal) {
  const expected = journal.header?.contentHash ?? journal.header?.messagesHash;
  return typeof expected === 'string' && hashPayload(messages) === expected;
}

/** The model's last answer as the loop put it into the transcript. */
function assistantMessageOf(assistant) {
  const toolCalls = assistant.toolCalls.map(call => ({
    id: call.id,
    ...(Number.isInteger(call.index) ? { index: call.index } : {}),
    type: call.type || 'function',
    function: {
      name: call.name,
      // The loop replays the arguments the tools run with, as JSON.
      arguments: JSON.stringify(repairToolArguments(call.arguments).args)
    },
    ...(call.metadata ? { metadata: call.metadata } : {})
  }));
  return {
    role: 'assistant',
    content: assistant.content || null,
    tool_calls: toolCalls,
    ...(assistant.providerContent ? { providerContent: assistant.providerContent } : {})
  };
}

/**
 * Where a run goes on after a restart.
 *
 * @param {Object} params
 * @param {Object[]} params.events - The run's journal, oldest first
 * @param {{readText: Function, readImage: Function}} params.files - See {@link chatFileLookup}
 * @param {(name: string) => Object|null} params.toolOf - The tool a call names, as the run offers it
 * @param {(ref: Object) => Promise<string>} [params.readSpill] - A payload the run stored (`contentSpill`)
 * @returns {Promise<Object>} One of
 *   - `{ kind: 'fresh' }`: the journal holds no model call; the turn runs from its start
 *   - `{ kind: 'ended', status }`: the journal ended; nothing continues
 *   - `{ kind: 'continue', messages, pendingCalls }`: the loop's resume
 *   - `{ kind: 'stop', code, needs? , call? }`: the run ends with `code`
 */
export async function planResume({ events, files, toolOf, readSpill }) {
  const journal = readJournal(events);
  if (journal.ended) return { kind: 'ended', status: journal.ended.data?.status ?? null };
  if (!journal.header) return { kind: 'fresh' };
  if (!journal.messages) return { kind: 'stop', code: RESUME_CODES.TRANSCRIPT_CHANGED };
  let rebuilt;
  try {
    rebuilt = await rehydrateMessages(journal.messages, files);
  } catch (error) {
    if (error instanceof ResumeStop) return { kind: 'stop', code: error.code };
    throw error;
  }
  const { messages } = rebuilt;
  if (!transcriptVerified(messages, journal)) {
    // A document the transcript named could not be read back: that is why.
    const code = rebuilt.missing > 0 ? RESUME_CODES.FILE_MISSING : RESUME_CODES.TRANSCRIPT_CHANGED;
    return { kind: 'stop', code };
  }
  const assistant = journal.assistant;
  // The answer streamed, or ended without a call: the model is asked again.
  if (!assistant || !Array.isArray(assistant.toolCalls) || assistant.toolCalls.length === 0) {
    return { kind: 'continue', messages, pendingCalls: [] };
  }
  const message = assistantMessageOf(assistant);
  const { pendingCalls, unknown } = await dispositionsOf(message.tool_calls, journal, {
    toolOf: typeof toolOf === 'function' ? toolOf : () => null,
    readSpill
  });
  if (unknown) {
    return {
      kind: 'stop',
      code: RESUME_CODES.UNKNOWN_OUTCOME,
      needs: [unknownOutcomeNeed(unknown)],
      call: unknown
    };
  }
  return { kind: 'continue', messages: [...messages, message], pendingCalls };
}

/** The provider's own parts of a turn, with one call under its new id. */
function withCallId(providerContent, from, to) {
  if (!Array.isArray(providerContent?.blocks)) return providerContent;
  return {
    ...providerContent,
    blocks: providerContent.blocks.map(part =>
      part?.functionCall && String(part.functionCall.id) === from
        ? { ...part, functionCall: { ...part.functionCall, id: to } }
        : part
    )
  };
}

/** Why "Run again" cannot start from a run's journal. */
export const RUN_AGAIN_CODES = Object.freeze({
  /** The journal names no call without a result under this id. */
  NOT_PENDING: 'RUN_AGAIN_NOT_PENDING',
  /** The new run does not offer the tool the call names (the app no longer has it). */
  TOOL_GONE: 'RUN_AGAIN_TOOL_GONE'
});

/**
 * Where "Run again" starts: a new run continues the transcript of a run that
 * stopped at a call whose outcome is unknown, with that call again. The call
 * gets a new id (`newCallId`), so it is a call of its own: it passes the
 * approval like any call, and the journal of the new run names both ids.
 * Every other call of the same model answer keeps its disposition
 * ({@link planResume}): a recorded result is used, a call that never started
 * runs, a trusted read runs again, and a second call that may have changed
 * something and has no result stops the plan, because only its own choice
 * may repeat it.
 *
 * The transcript is rebuilt and checked exactly as for a resume: a changed
 * transcript or a file that is gone stops the plan with that code. When
 * `toolOf` is given, the call must name a tool the new run offers: a call
 * that would only answer "tool not registered" is not run again
 * (`RUN_AGAIN_TOOL_GONE`), so the owner's choice is taken back instead of
 * being recorded for a call that never ran. Without `toolOf` (the route's
 * early check, which does not know the run's tools) this is not checked.
 *
 * @param {Object} params
 * @param {Object[]} params.events - The journal of the run that stopped, oldest first
 * @param {{readText: Function, readImage: Function}} params.files - See {@link chatFileLookup}
 * @param {(name: string) => Object|null} [params.toolOf] - The tool a call names, as the new run offers it
 * @param {(ref: Object) => Promise<string>} [params.readSpill] - A spilled result of the run that stopped
 * @param {string} params.callId - The call whose outcome is unknown
 * @param {string} params.newCallId - The id the call runs under now
 * @returns {Promise<Object>} `{ kind: 'continue', messages, pendingCalls, call }` (`call`:
 *   `{ callId, newCallId, toolId }`), or `{ kind: 'stop', code }`
 */
export async function planRunAgain({ events, files, toolOf, readSpill, callId, newCallId }) {
  const journal = readJournal(events);
  const wanted = String(callId ?? '');
  const assistant = journal.assistant;
  const started = journal.calls.get(wanted);
  if (
    !wanted ||
    !started ||
    journal.results.has(wanted) ||
    !Array.isArray(assistant?.toolCalls) ||
    !assistant.toolCalls.some(call => String(call.id) === wanted)
  ) {
    return { kind: 'stop', code: RUN_AGAIN_CODES.NOT_PENDING };
  }
  if (!journal.messages) return { kind: 'stop', code: RESUME_CODES.TRANSCRIPT_CHANGED };
  let rebuilt;
  try {
    rebuilt = await rehydrateMessages(journal.messages, files);
  } catch (error) {
    if (error instanceof ResumeStop) return { kind: 'stop', code: error.code };
    throw error;
  }
  if (!transcriptVerified(rebuilt.messages, journal)) {
    const code = rebuilt.missing > 0 ? RESUME_CODES.FILE_MISSING : RESUME_CODES.TRANSCRIPT_CHANGED;
    return { kind: 'stop', code };
  }
  const judge = typeof toolOf === 'function' ? toolOf : () => null;
  const message = assistantMessageOf(assistant);
  if (typeof toolOf === 'function') {
    const repeated = message.tool_calls.find(call => String(call.id) === wanted);
    if (!judge(repeated.function.name)) return { kind: 'stop', code: RUN_AGAIN_CODES.TOOL_GONE };
  }
  const pendingCalls = [];
  for (const call of message.tool_calls) {
    const id = String(call.id);
    if (id === wanted) {
      call.id = String(newCallId);
      message.providerContent = withCallId(message.providerContent, wanted, call.id);
      pendingCalls.push({ call, disposition: 'run' });
      continue;
    }
    const result = journal.results.get(id);
    if (result) {
      pendingCalls.push({
        call,
        disposition: 'result',
        result: await recordedResult(result, readSpill),
        // Masked on its way to the model, as when the tool ran (#4434).
        ...(Array.isArray(result.guardrailMask) && result.guardrailMask.length
          ? { guardrailMask: result.guardrailMask }
          : {})
      });
      continue;
    }
    if (!journal.calls.has(id) || isTrustedReadOnly(judge(call.function.name))) {
      pendingCalls.push({ call, disposition: 'run' });
      continue;
    }
    return { kind: 'stop', code: RESUME_CODES.UNKNOWN_OUTCOME };
  }
  return {
    kind: 'continue',
    messages: [...rebuilt.messages, message],
    pendingCalls,
    call: {
      callId: wanted,
      newCallId: String(newCallId),
      toolId: String(started.toolId || started.name || '')
    }
  };
}

export default planResume;
