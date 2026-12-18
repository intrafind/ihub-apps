// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * What a workflow started from a chat reads of that chat (#3774): the
 * reference root `chat`.
 *
 * | Reference | What it holds |
 * | --- | --- |
 * | `chat.messages` | the turns before the workflow started, text only: `{ role, text }` |
 * | `chat.sources` | the sources the chat's answers found, cited ones first: `{ title, url, ... }` |
 * | `chat.artifacts` | the files the chat's turns created: `{ id, name, kind, text? }` |
 *
 * The chat is read once, at the start, with the rights of the person who
 * starts the run, and kept with the run (`data._chat`): a resumed run reads
 * the same. Every part is bounded, oldest or largest first out. Outside a chat
 * the root holds three empty lists, never an error.
 *
 * @module services/workflow/v2/chatContext
 */
import logger from '../../../utils/logger.js';
import { isIFinderProjectId } from '../../projects/projectConstants.js';

/** The parts of the `chat` root. */
export const CHAT_PARTS = Object.freeze(['messages', 'sources', 'artifacts']);

/** The `chat` root of a run that did not start from a chat. */
export const EMPTY_CHAT = Object.freeze({
  messages: Object.freeze([]),
  sources: Object.freeze([]),
  artifacts: Object.freeze([])
});

/** How much of a chat a run keeps. */
export const CHAT_LIMITS = Object.freeze({
  /** Messages, newest kept. */
  messages: 40,
  /** Characters of all messages together, newest kept. */
  messageChars: 60_000,
  /** Sources, cited ones first. */
  sources: 30,
  /** Characters of the passage kept per source. */
  passageChars: 1_000,
  /** Files described. */
  artifacts: 20,
  /** Files whose text is read, newest first. */
  artifactTexts: 5,
  /** Characters of text read per file. */
  artifactChars: 20_000
});

const COMPONENT = 'WorkflowChatContext';

/** The text of a message's content: a string, or the text parts of a list. */
function textOf(content) {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .map(part => (typeof part === 'string' ? part : part?.type === 'text' ? part.text : ''))
    .filter(text => typeof text === 'string' && text)
    .join('\n');
}

/**
 * The messages of a chat as a run keeps them: user and assistant turns, text
 * only, the newest within {@link CHAT_LIMITS}.
 *
 * @param {Array<Object>} history - Messages, oldest first.
 * @returns {Array<{role: 'user'|'assistant', text: string}>}
 */
export function chatMessagesOf(history) {
  const all = (Array.isArray(history) ? history : [])
    .filter(message => message?.role === 'user' || message?.role === 'assistant')
    .map(message => ({ role: message.role, text: textOf(message.content).trim() }))
    .filter(message => message.text);
  const kept = [];
  let used = 0;
  for (const message of all.reverse()) {
    if (kept.length >= CHAT_LIMITS.messages) break;
    const room = CHAT_LIMITS.messageChars - used;
    if (room <= 0) break;
    // The newest message is kept even when it alone is too long: cut, not dropped.
    const text = message.text.length > room ? message.text.slice(0, room) : message.text;
    kept.push({ role: message.role, text });
    used += text.length;
  }
  return kept.reverse();
}

/**
 * The sources of a chat's answers: one entry per source, newest answers
 * first, the cited ones before the others, within {@link CHAT_LIMITS}.
 *
 * @param {Array<Object>} storedMessages - The chat's stored messages, oldest first.
 * @returns {Array<Object>}
 */
export function chatSourcesOf(storedMessages) {
  const seen = new Set();
  const cited = [];
  const other = [];
  const answers = (Array.isArray(storedMessages) ? storedMessages : []).filter(
    message => message?.role === 'assistant' && Array.isArray(message.sources?.items)
  );
  for (const message of answers.reverse()) {
    for (const source of message.sources.items) {
      const key = source?.url || source?.id || source?.title;
      if (!key || seen.has(key)) continue;
      seen.add(key);
      const passage = (source.passages || []).find(entry => typeof entry?.text === 'string');
      const entry = {
        ...(source.title ? { title: String(source.title) } : {}),
        ...(source.url ? { url: String(source.url) } : {}),
        ...(source.site ? { site: String(source.site) } : {}),
        ...(source.fileName ? { fileName: String(source.fileName) } : {}),
        ...(source.kind ? { kind: String(source.kind) } : {}),
        ...(passage ? { passage: passage.text.slice(0, CHAT_LIMITS.passageChars) } : {}),
        cited: source.cited === true
      };
      (entry.cited ? cited : other).push(entry);
    }
  }
  return [...cited, ...other].slice(0, CHAT_LIMITS.sources);
}

/** The default readers: the stored chat and its files, with the caller's rights. */
async function defaultReaders() {
  const [{ readableChat }, artifacts] = await Promise.all([
    import('../../chat/chatContextTools.js'),
    import('../../../tools/chatArtifacts.js')
  ]);
  return { readableChat, listArtifacts: artifacts.list, readArtifact: artifacts.read };
}

/** The files of a chat, the newest ones with their text. */
async function chatArtifactsOf({ chatId, user, listArtifacts, readArtifact }) {
  const listed = await listArtifacts({ chatId, user });
  const files = Array.isArray(listed?.files) ? listed.files.slice(0, CHAT_LIMITS.artifacts) : [];
  const out = [];
  for (const [index, file] of files.entries()) {
    const entry = {
      id: file.id,
      name: file.name,
      kind: file.kind,
      ...(file.mimeType ? { mimeType: file.mimeType } : {})
    };
    if (index < CHAT_LIMITS.artifactTexts) {
      const read = await readArtifact({ chatId, user, artifact: file.id });
      if (typeof read?.text === 'string' && read.text) {
        entry.text = read.text.slice(0, CHAT_LIMITS.artifactChars);
      }
    }
    out.push(entry);
  }
  return out;
}

/**
 * Read what a run started from a chat keeps of it. A part that cannot be read
 * is empty; nothing here fails the start.
 *
 * @param {Object} params
 * @param {string} [params.chatId] - The chat; a chat that is not stored gives no sources or files.
 * @param {Object} params.user - The person who starts the run.
 * @param {Array<Object>} [params.history] - The turns before the workflow, when the caller has them;
 *   otherwise the stored messages before the last question are read.
 * @param {Object} [params.readers] - The readers (tests).
 * @returns {Promise<{messages: Array, sources: Array, artifacts: Array, projectId?: string}>}
 *   `projectId` is not part of the `chat` root: it fills a Start input of type `project`.
 */
export async function readChatContext({ chatId, user, history, readers }) {
  const { readableChat, listArtifacts, readArtifact } = readers || (await defaultReaders());
  let stored = [];
  let readable = null;
  try {
    readable = chatId ? await readableChat({ chatId, user }) : null;
    if (readable) stored = (await readable.repository.getMessages(chatId))?.messages || [];
  } catch (error) {
    logger.warn('Could not read the chat a workflow started from', {
      component: COMPONENT,
      error: error?.code || error?.name || 'Error'
    });
  }
  let artifacts = [];
  if (readable) {
    try {
      artifacts = await chatArtifactsOf({ chatId, user, listArtifacts, readArtifact });
    } catch (error) {
      logger.warn('Could not read the files of the chat a workflow started from', {
        component: COMPONENT,
        error: error?.code || error?.name || 'Error'
      });
    }
  }
  // The stored chat already holds the turn that started the workflow: the
  // run reads the turns before it, as it reads the message as its input.
  const before = stored.at(-1)?.role === 'user' ? stored.slice(0, -1) : stored;
  // The project the chat runs in, or the first one attached to it: a Start
  // input of type `project` that nothing else filled takes it. An iFinder
  // smart collection is not a project a workflow can open, so it is skipped.
  const chat = readable?.chat;
  const attached = Array.isArray(chat?.attachedProjectIds)
    ? chat.attachedProjectIds.find(id => typeof id === 'string' && id && !isIFinderProjectId(id))
    : null;
  const projectId =
    (typeof chat?.projectId === 'string' &&
      !isIFinderProjectId(chat.projectId) &&
      chat.projectId) ||
    attached ||
    null;
  return {
    messages: chatMessagesOf(Array.isArray(history) ? history : before),
    sources: chatSourcesOf(stored),
    artifacts,
    ...(projectId ? { projectId } : {})
  };
}

/**
 * The `chat` root of a run, from its stored start data.
 *
 * @param {Object|undefined} data - The run's start data.
 * @returns {{messages: Array, sources: Array, artifacts: Array}}
 */
export function chatRootOf(data) {
  const chat = data?._chat;
  if (!chat || typeof chat !== 'object') return EMPTY_CHAT;
  return {
    messages: Array.isArray(chat.messages) ? chat.messages : [],
    sources: Array.isArray(chat.sources) ? chat.sources : [],
    artifacts: Array.isArray(chat.artifacts) ? chat.artifacts : []
  };
}

/** Whether a run's `chat` root holds anything. */
export function hasChatContext(chat) {
  return CHAT_PARTS.some(part => Array.isArray(chat?.[part]) && chat[part].length > 0);
}
