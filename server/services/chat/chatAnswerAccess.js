// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Read one answer of a chat on behalf of a user, to hand it to another app as
 * a file ("Use in app…" on an answer).
 *
 * An answer is reachable the same two ways a chat artifact is
 * (`services/artifacts/artifactAccess.js`):
 *
 *  - `{ chatId, messageId }`: a chat the user may read (`authorizeChat` with
 *    intent `read`). `messageId` is the answer's stored id, or the exchange id
 *    the browser sent with the question of an answer it has not reloaded yet
 *    (see {@link findAnswer}).
 *  - `{ shareId, messageId }`: a chat shared with the user, read from the
 *    share's snapshot, exactly as the share page shows it. The recipient never
 *    learns the owner's chat id.
 *
 * The answer becomes a Markdown file: a front matter block that says where it
 * comes from (app, chat, when, model, the question it answered), then the
 * answer as written. The same origin rides on the stored file as `meta.answer`,
 * so the receiving chat can show it next to the attachment.
 *
 * Every refusal is a 404, as for any other read of a chat the caller cannot see.
 *
 * @module services/chat/chatAnswerAccess
 */
import { z } from 'zod';
import configCache from '../../configCache.js';
import { ServiceError } from '../../utils/ServiceError.js';
import { isValidId } from '../../utils/pathSecurity.js';
import { authorizeChat } from './chatAccess.js';
import { getChatRepository } from './ChatRepository.js';
import { getChatShareRepository, isShareId } from './ChatShareRepository.js';
import { authorizeShareView } from './chatShareAccess.js';
import { isChatHistoryConfigured } from './chatPersistence.js';
import { isChatSharingConfigured, isShareActive } from './chatSharing.js';
import { resolvePrincipal } from '../loop/runIdentity.js';
import { MAX_CHAT_FILE_META_BYTES } from '../chatFiles/ChatFileRepository.js';

const idSchema = z.string().trim().min(1).max(200);

/** The reference of a chat answer: by its chat, or by a share of the chat. */
export const chatAnswerRefSchema = z.union([
  z.object({ chatId: idSchema, messageId: idSchema }).strict(),
  z.object({ shareId: idSchema, messageId: idSchema }).strict()
]);

/** How much of the question the file's header repeats. */
export const MAX_QUESTION_CHARS = 500;

/** Longest file name stem, before `.md`. */
const MAX_NAME_CHARS = 80;

function notFound() {
  return new ServiceError('NOT_FOUND', 'Answer not found');
}

function sharingActive() {
  const features = configCache.getFeatures?.() || {};
  const platform = configCache.getPlatform?.() || {};
  if (!isChatHistoryConfigured(features, platform)) return false;
  if (!isChatSharingConfigured(features, platform)) return false;
  return getChatRepository().isAvailable() && getChatShareRepository().isAvailable();
}

/** What `meta.answer` may take of the stored file's metadata, with room to spare. */
const ORIGIN_META_BUDGET = MAX_CHAT_FILE_META_BYTES - 1024;

/**
 * Whether `user` made the share's last view: the open whose page may still copy during
 * the grace after it. The view log keeps viewers as the share's identity mode records them.
 *
 * @param {Object} share
 * @param {Object} user
 * @returns {Promise<boolean>}
 */
async function usedLastView(share, user) {
  const last = Array.isArray(share.views) ? share.views[share.views.length - 1] : null;
  if (!last?.userId || !user?.id || user.id === 'anonymous') return false;
  const me = await resolvePrincipal(user, { mode: share.identityMode || 'default' });
  return String(me.id) === String(last.userId);
}

/**
 * The app's name as the app list has it: a localized map (`{ en, de }`) or a
 * string. `null` for an app that is not published (a personal app, one that
 * was removed): the id is shown then.
 *
 * @param {string|null} appId
 * @returns {Object|string|null}
 */
function appNameOf(appId) {
  if (!appId) return null;
  const apps = configCache.getApps?.(true)?.data || [];
  const app = apps.find(entry => entry?.id === appId);
  const name = app?.name;
  if (typeof name === 'string' && name.trim()) return name.trim().slice(0, 200);
  if (name && typeof name === 'object' && !Array.isArray(name)) {
    const kept = {};
    for (const [lang, value] of Object.entries(name).slice(0, 20)) {
      if (typeof value === 'string' && value.trim()) kept[lang] = value.trim().slice(0, 200);
    }
    return Object.keys(kept).length ? kept : null;
  }
  return null;
}

/**
 * One name out of a localized name, for the file: English, else the first.
 *
 * @param {Object|string|null} name
 * @returns {string}
 */
function plainName(name) {
  if (!name) return '';
  if (typeof name === 'string') return name;
  return name.en || Object.values(name)[0] || '';
}

/**
 * Find the answer and the question before it.
 *
 * The stored id names the answer itself. An answer the browser has not reloaded
 * since it streamed knows only the exchange id it sent with the question: the
 * store filed that on the question (`clientMessageId`), and the answer is the
 * first answer of the question's run after it.
 *
 * @param {Object[]} messages - Stored or snapshot messages.
 * @param {string} messageId - Stored id, or the client's exchange id.
 * @returns {{answer: Object, question: Object|null}|null}
 */
export function findAnswer(messages, messageId) {
  let index = messages.findIndex(message => message?.id === messageId);
  if (index < 0) {
    const asked = messages.findIndex(
      message => message?.role === 'user' && message?.clientMessageId === messageId
    );
    if (asked >= 0) {
      const runId = messages[asked].runId;
      index = messages.findIndex(
        (message, at) =>
          at > asked && message?.role === 'assistant' && (!runId || message.runId === runId)
      );
    }
  }
  if (index < 0) return null;
  const answer = messages[index];
  if (answer.role !== 'assistant' || answer.error) return null;
  if (typeof answer.content !== 'string' || !answer.content.trim()) return null;
  let question = null;
  for (let i = index - 1; i >= 0; i -= 1) {
    if (messages[i]?.role === 'user') {
      question = messages[i];
      break;
    }
  }
  return { answer, question };
}

/**
 * A file name from the chat title or the app name: no path separators or
 * control characters, bounded, always `.md`.
 *
 * @param {string} stem
 * @returns {string}
 */
export function answerFileName(stem) {
  const cleaned = String(stem || '')
    .replace(/[\u0000-\u001f\u007f/\\:*?"<>|]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, MAX_NAME_CHARS)
    .trim();
  return `${cleaned || 'Chat answer'}.md`;
}

/**
 * The Markdown file of an answer: a YAML front matter block with where it came
 * from, then the answer. Values are written as JSON strings, which YAML reads
 * as double-quoted scalars, so no title or question can break out of the block.
 *
 * @param {Object} origin - What {@link readChatAnswer} returns as `origin`.
 * @param {string} content - The answer.
 * @returns {string}
 */
export function answerMarkdown(origin, content) {
  const lines = ['---', 'source: "iHub chat answer"'];
  const app = plainName(origin.appName) || origin.appId;
  if (app) lines.push(`app: ${JSON.stringify(app)}`);
  if (origin.chatTitle) lines.push(`chat: ${JSON.stringify(origin.chatTitle)}`);
  if (origin.answeredAt) lines.push(`answered: ${JSON.stringify(origin.answeredAt)}`);
  if (origin.model) lines.push(`model: ${JSON.stringify(origin.model)}`);
  if (origin.question) lines.push(`question: ${JSON.stringify(origin.question)}`);
  lines.push('---', '', content.trim(), '');
  return lines.join('\n');
}

/**
 * Read a chat answer as `user`, as the Markdown file a chat copies.
 *
 * @param {unknown} ref - `{ chatId, messageId }` or `{ shareId, messageId }`.
 * @param {Object} user - `req.user`.
 * @returns {Promise<{bytes: Buffer, name: string, mimeType: string,
 *   from: {chatId: string, messageId: string}|{shareId: string, messageId: string},
 *   origin: {appId?: string, appName?: Object|string, chatTitle?: string,
 *     answeredAt?: string, model?: string, question?: string, shared?: true}}>}
 *   `from` is the reference the copy records (the stored id, never the owner's
 *   chat id behind a share); `origin` is what the receiving chat shows.
 * @throws {ServiceError} `BAD_REQUEST` for a malformed reference, `NOT_FOUND`
 *   for anything the user cannot read, an error or an empty answer.
 */
export async function readChatAnswer(ref, user) {
  const parsed = chatAnswerRefSchema.safeParse(ref);
  if (!parsed.success) {
    throw new ServiceError(
      'BAD_REQUEST',
      'An answer reference is { chatId, messageId } or { shareId, messageId }'
    );
  }
  const { messageId } = parsed.data;
  const chats = getChatRepository();
  if (!chats?.isAvailable?.()) throw notFound();

  let messages;
  let appId;
  let chatTitle;
  let fromOf;
  if (parsed.data.shareId) {
    const { shareId } = parsed.data;
    if (!isShareId(shareId) || !sharingActive()) throw notFound();
    const shares = getChatShareRepository();
    const share = await shares.getShare(shareId);
    if (!share || share.target === 'artifact') throw notFound();
    // As for a shared file (`artifactAccess.js`): the viewer whose open used the share's last
    // view may still copy from the page it is on, for the short grace after that open. An
    // answer is transcript text, so only that viewer: another recipient who never got the
    // transcript cannot read it this way once the views are used up.
    const access = await authorizeShareView(share, user, { purpose: 'artifact' });
    if (!access.ok) throw notFound();
    if (!isShareActive(share) && !access.viaOwner && !access.viaGovernance) {
      if (!(await usedLastView(share, user))) throw notFound();
    }
    messages = (await shares.getSnapshot(shareId))?.messages || [];
    appId = share.appId;
    chatTitle = share.title;
    fromOf = answer => ({ shareId, messageId: answer.id });
  } else {
    const { chatId } = parsed.data;
    if (!isValidId(chatId)) throw notFound();
    const auth = await authorizeChat(chatId, user, { repository: chats, intent: 'read' });
    if (!auth.ok || !auth.chat) throw notFound();
    messages = (await chats.getMessages(chatId)).messages || [];
    appId = auth.chat.appId;
    chatTitle = auth.chat.title;
    fromOf = answer => ({ chatId, messageId: answer.id });
  }

  const found = findAnswer(messages, messageId);
  if (!found) throw notFound();
  const { answer, question } = found;

  const cleanAppId = typeof appId === 'string' && appId ? appId.slice(0, 200) : null;
  const appName = appNameOf(cleanAppId);
  const title = typeof chatTitle === 'string' ? chatTitle.trim().slice(0, 200) : '';
  const questionText =
    typeof question?.content === 'string'
      ? question.content.trim().replace(/\s+/g, ' ').slice(0, MAX_QUESTION_CHARS)
      : '';
  const origin = {
    ...(cleanAppId ? { appId: cleanAppId } : {}),
    ...(appName ? { appName } : {}),
    ...(title ? { chatTitle: title } : {}),
    ...(typeof answer.ts === 'string' && answer.ts ? { answeredAt: answer.ts } : {}),
    ...(typeof answer.model === 'string' && answer.model ? { model: answer.model } : {}),
    ...(questionText ? { question: questionText } : {}),
    ...(parsed.data.shareId ? { shared: true } : {})
  };
  // The stored file drops a `meta` over its byte limit whole: a long localized app
  // name gives way to one name, so the origin still reaches the receiving chat.
  if (
    origin.appName &&
    typeof origin.appName === 'object' &&
    Buffer.byteLength(JSON.stringify({ answer: origin })) > ORIGIN_META_BUDGET
  ) {
    origin.appName = plainName(origin.appName) || undefined;
    if (!origin.appName) delete origin.appName;
  }
  return {
    bytes: Buffer.from(answerMarkdown(origin, answer.content), 'utf8'),
    name: answerFileName(title || plainName(appName) || cleanAppId),
    mimeType: 'text/markdown',
    from: fromOf(answer),
    origin
  };
}
