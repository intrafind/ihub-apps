// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * A case file: one run as one JSON file that can be handed to somebody who has
 * no access to this server, to find out why an answer went wrong (`docs/case-files.md`).
 *
 * Built from the evidence record of the answer or run (`chat/evidenceRecord.js`),
 * so a chat, an agent and a workflow give the same format.
 *
 * Two levels:
 *
 * - `none` (default): what happened, without what was said. Steps, tools,
 *   times, tokens, error codes, and of every text only its size.
 * - `masked`: the texts too, with personal data and secrets replaced
 *   (`masker.js`). Only the person whose run it is can get it.
 *
 * The file is built field by field from what is named here: a new field of the
 * evidence record never gets into it on its own.
 *
 * @module services/caseFile/caseFile
 */
import { setImmediate } from 'node:timers/promises';

import { ServiceError } from '../../utils/ServiceError.js';
import { getAppVersion } from '../../utils/versionHelper.js';
import { getRunSummaryRepository } from '../runtime/RunSummaryRepository.js';
import { answerOfRun, getChatRepository } from '../chat/ChatRepository.js';
import { getChatEvidenceRepository } from '../chat/ChatEvidenceRepository.js';
import { readEvidenceRecord } from '../chat/evidenceRecord.js';
import { getInstallationSecrets } from '../guardrails/detectors/secrets.js';
import { feedbackOfRun } from '../../feedbackStorage.js';
import { MAX_TEXT_CHARS, createCaseMasker } from './masker.js';

export const CASE_FILE_FORMAT = 'ihub-case-file';
export const CASE_FILE_VERSION = 1;

/** The two levels, by what the file says of the texts. */
export const CASE_FILE_CONTENTS = Object.freeze(['none', 'masked']);

/** The most characters of all texts together; what comes after is left out and says so. */
export const MAX_CASE_CHARS = 2_000_000;

const CODE = /^[\w.:/-]{1,128}$/u;

/** An id, a code or a name of ours: never a sentence. */
const code = value => (typeof value === 'string' && CODE.test(value) ? value : undefined);

const whole = value => (Number.isFinite(value) ? value : undefined);

const compact = object =>
  Object.fromEntries(Object.entries(object).filter(([, value]) => value !== undefined));

/** The numbers of an object, one level of nesting deep (`usage`). */
function numbersOf(object, depth = 1) {
  if (!object || typeof object !== 'object') return undefined;
  const entries = Object.entries(object).flatMap(([key, value]) => {
    if (Number.isFinite(value)) return [[key, value]];
    const nested = depth > 0 && !Array.isArray(value) ? numbersOf(value, depth - 1) : undefined;
    return nested ? [[key, nested]] : [];
  });
  return entries.length > 0 ? Object.fromEntries(entries) : undefined;
}

function durationMs(from, to) {
  const ms = Date.parse(to) - Date.parse(from);
  return Number.isFinite(ms) && ms >= 0 ? ms : undefined;
}

/** Of the settings only what cannot hold a text: numbers, switches and short words. */
function settingsOf(settings) {
  const entries = Object.entries(settings || {}).filter(
    ([, value]) =>
      Number.isFinite(value) || typeof value === 'boolean' || /^[a-z_]{1,24}$/u.test(value ?? '')
  );
  return entries.length > 0 ? Object.fromEntries(entries) : undefined;
}

const typeOf = value => {
  if (Array.isArray(value)) return 'array';
  return value === null ? 'null' : typeof value;
};

const lengthOf = value =>
  typeof value === 'string' ? value.length : (JSON.stringify(value) ?? '').length;

/** The text of a message: a string, or the text parts of a list. */
function textOfMessage(message) {
  if (typeof message?.content === 'string') return message.content;
  if (!Array.isArray(message?.content)) return '';
  return message.content
    .map(part => part?.text)
    .filter(text => typeof text === 'string')
    .join('\n');
}

/** What a tool definition calls itself, in any of the shapes the adapters use. */
const nameOfTool = tool => tool?.function?.name ?? tool?.name ?? tool?.id;

const parametersOfTool = tool =>
  tool?.function?.parameters?.properties ??
  tool?.parameters?.properties ??
  tool?.inputSchema?.properties;

/** Collects the texts of a file, each once, under a number instead of its hash. */
class Texts {
  /**
   * @param {Map<string, any>} items - The items of the record, by hash
   * @param {ReturnType<typeof createCaseMasker>|null} masker - Null: sizes only
   */
  constructor(items, masker) {
    this.items = items;
    this.masker = masker;
    this.content = {};
    this.left = MAX_CASE_CHARS;
    /** The entries whose text is not added yet. */
    this.pending = [];
    /** By reference: the number, and whether the text was cut. */
    this.numbers = new Map();
    /** Masked text → its number. */
    this.written = new Map();
    /** Text as recorded → what its entry says, so it is masked and counted once. */
    this.sources = new Map();
  }

  /** The item a `sha256:<hex>` reference names; undefined when it was not kept. */
  item(ref) {
    return typeof ref === 'string' ? this.items.get(ref.replace(/^sha256:/u, '')) : undefined;
  }

  /**
   * What the file says of one text or value. With a masker the entry gets its
   * text number later, in `fill()`.
   *
   * @param {any} value
   * @param {string} [ref] - Its reference, so the same item is written once
   * @returns {{type: string, chars: number, text?: string, cut?: true, omitted?: true}|undefined}
   */
  describe(value, ref) {
    if (value === undefined) return undefined;
    const entry = { type: typeOf(value), chars: lengthOf(value) };
    if (this.masker) this.pending.push({ entry, value, ref });
    return entry;
  }

  /**
   * Mask and add the texts of all entries. Other requests get their turn
   * between two texts: masking a long document takes a while.
   */
  async fill() {
    for (const { entry, value, ref } of this.pending.splice(0)) {
      let written = ref && this.numbers.get(ref);
      if (!written) {
        await setImmediate();
        written = this._add(value, entry.chars);
        if (ref) this.numbers.set(ref, written);
      }
      Object.assign(entry, written);
    }
  }

  _add(value, chars) {
    const isText = typeof value === 'string';
    // A value that is not a text cannot be cut and stay valid. Asked before the
    // masking: what does not fit is not read at all.
    if (!isText && chars > MAX_TEXT_CHARS) return { omitted: true };
    // The same text costs nothing the second time, so it is looked up first.
    const source = isText ? value : JSON.stringify(value);
    const known = this.sources.get(source);
    if (known) return known;
    if (Math.min(chars, MAX_TEXT_CHARS) > this.left) return { omitted: true };
    const before = this.masker.cuts();
    const masked = isText ? this.masker.text(value).text : this.masker.value(value);
    const cut = this.masker.cuts() > before;
    // A tool result is also the message the model read: written once.
    const key = typeof masked === 'string' ? masked : JSON.stringify(masked);
    let number = this.written.get(key);
    if (!number) {
      // Placeholders can be longer than what they replace.
      if (key.length > this.left) return { omitted: true };
      number = `t${this.written.size + 1}`;
      this.written.set(key, number);
      this.content[number] = masked;
      this.left -= key.length;
    }
    const entry = { text: number, ...(cut ? { cut: true } : {}) };
    this.sources.set(source, entry);
    return entry;
  }
}

/** One message as a call lists it. */
function messageOf(texts, entry) {
  const message = texts.item(entry.message);
  const calls = Array.isArray(message?.tool_calls) ? message.tool_calls : [];
  return compact({
    role: code(entry.role),
    files: entry.files?.length || undefined,
    toolCalls: calls.length > 0 ? calls.map(call => code(call?.function?.name) ?? null) : undefined,
    content: message ? texts.describe(textOfMessage(message), entry.message) : undefined
  });
}

/** The arguments of a call: the names its tool declares, and of each value its type and size. */
function argumentsOf(texts, args, declared) {
  if (!args || typeof args !== 'object' || Array.isArray(args)) return undefined;
  const known = Object.keys(args).filter(name => declared && Object.hasOwn(declared, name));
  const described = known.map(name => [
    name,
    { type: typeOf(args[name]), chars: lengthOf(args[name]) }
  ]);
  const others = Object.keys(args).length - known.length;
  return compact({
    named: described.length > 0 ? Object.fromEntries(described) : undefined,
    undeclared: others || undefined
  });
}

function errorOf(texts, error) {
  if (!error) return undefined;
  if (typeof error === 'string') return compact({ message: texts.describe(error) });
  return compact({
    step: whole(error.step),
    code: code(error.code),
    providerCode: code(error.providerCode),
    status: whole(error.status),
    message: typeof error.message === 'string' ? texts.describe(error.message) : undefined
  });
}

function callOf(texts, call) {
  const output = texts.item(call.output);
  const full = texts.item(call.outputContent);
  const answer = typeof full === 'string' ? full : output?.content;
  return compact({
    step: whole(call.step),
    purpose: code(call.purpose),
    segment: code(call.segment),
    model: code(call.model),
    status: code(call.status),
    durationMs: durationMs(call.startedAt, call.endedAt),
    retries: call.retries?.map(retry =>
      compact({
        attempt: whole(retry.attempt),
        code: code(retry.code),
        status: whole(retry.status)
      })
    ),
    error: errorOf(texts, call.error),
    messageCount: whole(call.messageCount),
    // As in the record: the call these follow on, null for a full list.
    messagesFrom: call.messages?.from ?? null,
    messages: (call.messages?.append || []).map(entry => messageOf(texts, entry)),
    tools: call.tools?.map(ref => code(nameOfTool(texts.item(ref))) ?? null),
    output: output
      ? compact({
          finishReason: code(output.finishReason),
          usage: numbersOf(output.usage),
          toolCalls: output.toolCalls?.map(
            each => code(each?.name ?? each?.function?.name) ?? null
          ),
          content:
            typeof answer === 'string'
              ? texts.describe(answer, call.outputContent ?? call.output)
              : undefined
        })
      : undefined
  });
}

function toolCallOf(texts, call, declaredOf) {
  const args = texts.item(call.args);
  return compact({
    step: whole(call.step),
    toolId: code(call.toolId),
    activityKind: code(call.activityKind),
    durationMs: whole(call.durationMs),
    argumentsRepaired: call.argsRepaired ? true : undefined,
    arguments: argumentsOf(texts, args, declaredOf(call)),
    argumentValues: texts.masker ? texts.describe(args, call.args) : undefined,
    resultBytes: whole(call.resultBytes),
    result: texts.describe(texts.item(call.result), call.result),
    // Only the start of the result was kept.
    resultPartial: call.partial ? true : undefined,
    error: errorOf(texts, call.error)
  });
}

/**
 * Build a case file.
 *
 * @param {Object} params
 * @param {Object} params.record - The evidence record
 * @param {Map<string, any>} params.items - Its items by hash (`getAllContent`)
 * @param {Object|null} [params.summary] - The run's summary document
 * @param {Object|null} [params.feedback] - The latest rating of the answer
 * @param {'none'|'masked'} [params.content]
 * @param {Object} [params.person] - Who saves the file; needed for `masked`
 * @param {string[]} [params.secrets]
 * @returns {Promise<Object>}
 */
export async function buildCaseFile({
  record,
  items,
  summary = null,
  feedback = null,
  content = 'none',
  person,
  secrets = []
}) {
  const masker = content === 'masked' ? createCaseMasker({ person, secrets }) : null;
  const texts = new Texts(items, masker);

  const parameters = new Map();
  for (const call of record.calls || []) {
    for (const ref of call.tools || []) {
      const tool = texts.item(ref);
      if (nameOfTool(tool)) parameters.set(nameOfTool(tool), parametersOfTool(tool));
    }
  }
  const declaredOf = call => parameters.get(call.name) ?? parameters.get(call.toolId);

  const appConfig = texts.item(record.app?.config);
  const calls = (record.calls || []).map(call => callOf(texts, call));
  const file = compact({
    format: CASE_FILE_FORMAT,
    version: CASE_FILE_VERSION,
    content: masker ? 'masked' : 'none',
    ihubVersion: code(record.ihubVersion),
    exportedWith: code(getAppVersion()),
    run: compact({
      id: code(record.runId),
      kind: record.workflow ? 'workflow' : code(summary?.kind),
      status: code(record.status),
      finishReason: code(record.output?.finishReason),
      failureCode: code(summary?.failureCode),
      startedAt: code(record.startedAt),
      durationMs: durationMs(record.startedAt, record.endedAt),
      complete: record.journalEnded === true,
      subAgent: summary?.parentRunId ? true : undefined,
      resumes: record.resumes?.length || undefined,
      messagesWhileRunning: record.steers?.length || undefined,
      usage: numbersOf(record.output?.usage)
    }),
    model: record.model
      ? compact({
          id: code(record.model.id),
          provider: code(record.model.provider),
          modelId: code(record.model.modelId),
          settings: settingsOf(record.model.settings)
        })
      : undefined,
    // Not the app's id: people name their own apps. The hash groups cases of one app.
    app: record.app
      ? compact({
          config: code(record.app.config),
          instructionsChars: appConfig ? lengthOf(appConfig.system ?? '') : undefined
        })
      : undefined,
    workflow: record.workflow
      ? compact({
          definition: code(record.workflow.definition),
          revision: whole(record.workflow.revision)
        })
      : undefined,
    rating: feedback
      ? compact({
          value: whole(feedback.rating),
          scale: code(feedback.scale),
          comment: feedback.comment ? texts.describe(feedback.comment) : undefined
        })
      : undefined,
    knowledge: record.knowledge?.length
      ? record.knowledge.map(project =>
          compact({ mode: code(project.mode), documents: whole(project.documents) })
        )
      : undefined,
    errors: record.errors?.map(error => errorOf(texts, error)),
    calls,
    toolCalls: (record.toolCalls || []).map(call => toolCallOf(texts, call, declaredOf))
  });
  if (masker) {
    await texts.fill();
    file.texts = texts.content;
    file.masked = masker.counts();
  }
  return file;
}

/**
 * The evidence record of a run: its own, or that of the chat answer it gave.
 *
 * @returns {Promise<{kind: 'run'|'chat', id: string, record: Object, summary: Object|null}>}
 * @throws {ServiceError} `EVIDENCE_NOT_RECORDED`
 */
async function recordOfRun(runId) {
  const summary = await getRunSummaryRepository().get(runId);
  const chatId = summary?.refs?.chatId;
  if (chatId) {
    const { messages } = await getChatRepository().getMessages(chatId);
    const answer = answerOfRun(messages, runId);
    if (answer?.id) {
      const doc = await readEvidenceRecord({ kind: 'chat', id: chatId, messageId: answer.id });
      return { kind: 'chat', id: chatId, record: doc.data, summary };
    }
  }
  const doc = await readEvidenceRecord({ kind: 'run', id: runId });
  return { kind: 'run', id: runId, record: doc.data, summary };
}

/**
 * The case file of a run. The caller has checked who may have it.
 *
 * @param {Object} params
 * @param {string} params.runId
 * @param {'none'|'masked'} [params.content]
 * @param {Object} [params.person] - Who saves it (`req.user`)
 * @returns {Promise<Object>}
 * @throws {ServiceError} `EVIDENCE_NOT_RECORDED` when no record was kept for the run
 */
export async function caseFileOfRun({ runId, content = 'none', person }) {
  const { kind, id, record, summary } = await recordOfRun(runId);
  const [items, feedback] = await Promise.all([
    getChatEvidenceRepository().getAllContent(kind, id, record),
    feedbackOfRun(runId)
  ]);
  return buildCaseFile({
    record,
    items,
    summary,
    feedback,
    content,
    person,
    // Throws when they cannot be read: then no text leaves.
    secrets: content === 'masked' ? getInstallationSecrets() : []
  });
}

/**
 * The level a request asks for.
 *
 * @param {unknown} value - `req.query.content`
 * @param {readonly string[]} [allowed]
 * @returns {'none'|'masked'}
 * @throws {ServiceError} `VALIDATION_FAILED`
 */
export function caseFileContentOf(value, allowed = CASE_FILE_CONTENTS) {
  if (value === undefined || value === '') return 'none';
  if (allowed.includes(value)) return value;
  const message = `must be one of ${allowed.join(', ')}`;
  throw new ServiceError('VALIDATION_FAILED', `content: ${message}`, {
    details: [{ field: 'content', message }]
  });
}
