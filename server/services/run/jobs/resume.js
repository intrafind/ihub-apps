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
 *    | started, no result, anything else | the run stops: the outcome is unknown (`UNKNOWN_OUTCOME`), and nothing is repeated |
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
 * @returns {{pickup: true, attempt: number} | {pickup: false, code: string}}
 */
export function pickupVerdict({ head, latest, now, settings }) {
  if (head?.resumable !== true) return { pickup: false, code: RESUME_CODES.INTERRUPTED };
  if (head.formatVersion !== JOB_FORMAT_VERSION)
    return { pickup: false, code: RESUME_CODES.FORMAT };
  const attempt = pickupAttemptOf(latest);
  // Every attempt after the first is a pickup.
  const maxAttempts = Number.isFinite(settings?.maxAttempts) ? settings.maxAttempts : 2;
  if (attempt - 1 > maxAttempts) return { pickup: false, code: RESUME_CODES.PICKUP_LIMIT };
  const maxAgeMs = (Number(settings?.resumeMaxAgeMinutes) || 0) * 60_000;
  const lastSign = Date.parse(latest?.heartbeatAt || head.createdAt || '');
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
  const list = Array.isArray(events) ? events : [];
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
      pendingCalls.push({ call, disposition: 'result', result: recorded });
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
    return {
      pendingCalls,
      unknown: { callId: String(id), toolId: String(started.toolId || name) }
    };
  }
  return { pendingCalls, unknown: null };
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
  return { role: 'assistant', content: assistant.content || null, tool_calls: toolCalls };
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
      needs: [{ kind: 'unknown_outcome', id: unknown.callId }],
      call: unknown
    };
  }
  return { kind: 'continue', messages: [...messages, message], pendingCalls };
}

export default planResume;
