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
 *    result must hash to the call's `messagesHash`. That hash also covers the
 *    `fileData` of a message with stored documents, which the journal leaves
 *    out (`ledgerMessages.js`) and a resume cannot rebuild: for a transcript
 *    with document references the check is the one of each document, and the
 *    rest is the journal's copy as recorded ({@link transcriptVerified}). A
 *    difference, or a file that was deleted or changed, ends the run as
 *    interrupted with that reason. What the model answered to that call, if
 *    the journal has it, is put back, and each of its tool calls gets a
 *    disposition:
 *
 *    | The call | On resume |
 *    |---|---|
 *    | its result is recorded | the result is used, nothing runs |
 *    | it never started (no `tool/call`) | it runs |
 *    | started, no result, trusted read-only | it runs again |
 *    | started, no result, an app called as a tool (`app__<id>`) | it runs again when every tool of the app is trusted read-only; otherwise as a write |
 *    | started, no result, anything else | the run stops: the outcome is unknown (`UNKNOWN_OUTCOME`), and nothing is repeated |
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
import configCache from '../../../configCache.js';
import { RUN_LOG_EVENTS } from '../../../../shared/runEvents.js';
import {
  documentBlockOfReference,
  findDocumentReferences
} from '../../../../shared/promptContext.js';
import { isTrustedReadOnly } from '../../../utils/toolApproval.js';
import { repairToolArguments } from '../../loop/toolArgs.js';
import { hashPayload } from '../../loop/RunLog.js';
import { JOB_FORMAT_VERSION } from './JobStore.js';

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
  if (latest?.state === 'released') return Math.max(base, 1);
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
 * reference replaced by the document's block, each picture reference by the
 * picture. A file that is gone, or whose text or bytes no longer match the
 * reference, ends the rebuild with `RESUME_FILE_MISSING`.
 *
 * @param {Array} messages - The journal's copy (`request/header`)
 * @param {{readText: Function, readImage: Function}} files - See {@link chatFileLookup}
 * @returns {Promise<Array>}
 * @throws {Error} With `code` `RESUME_FILE_MISSING`
 */
export async function rehydrateMessages(messages, files) {
  const out = [];
  for (const message of messages) {
    if (!message || typeof message !== 'object') {
      out.push(message);
      continue;
    }
    const copy = { ...message };
    if (typeof copy.content === 'string') {
      for (const reference of findDocumentReferences(copy.content)) {
        const text = reference.fileId ? await files.readText(reference.fileId) : null;
        if (
          typeof text !== 'string' ||
          text.length !== reference.chars ||
          sha256(text) !== reference.textSha256
        ) {
          throw new ResumeStop(RESUME_CODES.FILE_MISSING, 'A document of the run is gone');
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
  return out;
}

// ---------------------------------------------------------------------------
// 4. Dispositions
// ---------------------------------------------------------------------------

/** The app an `app__<appId>` tool calls, or null. */
export function appOfTool(name) {
  return typeof name === 'string' && name.startsWith('app__') && name.length > 5
    ? name.slice(5)
    : null;
}

/**
 * Whether every tool of an app is a trusted read (so a call of the app as a
 * tool may run again): the tools the app offers (`getToolsForApp`). An app
 * without tools only asks its model. An app that cannot be found, or whose
 * tools cannot be read, counts as one that may write.
 *
 * @param {string} appId
 * @param {Object} [context] - `{ user, language }` the tools are resolved for
 * @returns {Promise<boolean>}
 */
export async function appToolsTrusted(appId, { user = null, language = null } = {}) {
  const apps = configCache.getApps?.()?.data || [];
  const app = apps.find(entry => entry?.id === appId);
  if (!app) return false;
  try {
    const { getToolsForApp } = await import('../../tools/appTools.js');
    const tools = await getToolsForApp(app, language, { user });
    return (tools || []).every(tool => isTrustedReadOnly(tool));
  } catch {
    return false;
  }
}

/** What the model gets for a call whose result the journal recorded. */
async function recordedResult(result, readSpill) {
  if (result.spillRef && typeof readSpill === 'function') {
    try {
      return await readSpill(result.spillRef);
    } catch {
      /* the preview below */
    }
  }
  if (result.error) {
    return {
      error: result.error.message,
      ...(result.error.code ? { code: result.error.code } : {})
    };
  }
  return result.resultPreview;
}

/**
 * The disposition of each call of the model's last answer.
 *
 * @returns {Promise<{pendingCalls: Array, unknown: Object|null}>}
 */
async function dispositionsOf(calls, journal, { toolOf, appTrusted, readSpill }) {
  const pendingCalls = [];
  for (const call of calls) {
    const id = call.id;
    const name = call.function.name;
    const result = journal.results.get(id);
    if (result) {
      pendingCalls.push({
        call,
        disposition: 'result',
        result: await recordedResult(result, readSpill)
      });
      continue;
    }
    const started = journal.calls.get(id);
    // Never started: a call that may change something is on disk before it
    // runs (the flush rule), so this one did not run.
    if (!started) {
      pendingCalls.push({ call, disposition: 'run' });
      continue;
    }
    const appId = appOfTool(name);
    const again = appId ? await appTrusted(appId) : isTrustedReadOnly(toolOf(name));
    if (again) {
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
 * call's `messagesHash`. A transcript whose journal copy holds document
 * references had `fileData` on those messages, which the hash covers and the
 * journal does not keep: it is accepted on the check of every document and
 * picture ({@link rehydrateMessages}), which the rebuild did already.
 *
 * @param {Array} messages - The rebuilt messages
 * @param {Object} journal - {@link readJournal}
 * @returns {boolean}
 */
export function transcriptVerified(messages, journal) {
  if (hashPayload(messages) === journal.header.messagesHash) return true;
  return journal.messages.some(
    message =>
      typeof message?.content === 'string' && findDocumentReferences(message.content).length > 0
  );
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
 * @param {(appId: string) => Promise<boolean>} [params.appTrusted] - {@link appToolsTrusted}
 * @param {(ref: Object) => Promise<string>} [params.readSpill] - A spilled result of the run
 * @returns {Promise<Object>} One of
 *   - `{ kind: 'fresh' }`: the journal holds no model call; the turn runs from its start
 *   - `{ kind: 'ended', status }`: the journal ended; nothing continues
 *   - `{ kind: 'continue', messages, pendingCalls }`: the loop's resume
 *   - `{ kind: 'stop', code, needs? , call? }`: the run ends with `code`
 */
export async function planResume({
  events,
  files,
  toolOf,
  appTrusted = appToolsTrusted,
  readSpill
}) {
  const journal = readJournal(events);
  if (journal.ended) return { kind: 'ended', status: journal.ended.data?.status ?? null };
  if (!journal.header) return { kind: 'fresh' };
  if (!journal.messages) return { kind: 'stop', code: RESUME_CODES.TRANSCRIPT_CHANGED };
  let messages;
  try {
    messages = await rehydrateMessages(journal.messages, files);
  } catch (error) {
    if (error instanceof ResumeStop) return { kind: 'stop', code: error.code };
    throw error;
  }
  if (!transcriptVerified(messages, journal)) {
    return { kind: 'stop', code: RESUME_CODES.TRANSCRIPT_CHANGED };
  }
  const assistant = journal.assistant;
  // The answer streamed, or ended without a call: the model is asked again.
  if (!assistant || !Array.isArray(assistant.toolCalls) || assistant.toolCalls.length === 0) {
    return { kind: 'continue', messages, pendingCalls: [] };
  }
  const message = assistantMessageOf(assistant);
  const { pendingCalls, unknown } = await dispositionsOf(message.tool_calls, journal, {
    toolOf: typeof toolOf === 'function' ? toolOf : () => null,
    appTrusted,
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
