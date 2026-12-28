// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * How many tokens a chat has used and how many tools it called: every model
 * call made for it, whatever became of the answer. Not how full its context window is
 * (`loop/contextTracker.js`): each message sends the conversation again, so
 * the two are different numbers.
 *
 * `usage/usageRecorder.js` hands every finished model call to
 * {@link noteCallTokens}, next to the usage limits; a tool call comes through
 * {@link noteToolCall} (`usage/workUsage.js`). The counts wait here and
 * are written with the chat's next own write (`ChatRepository._writeChat`),
 * so a turn costs no write of its own; calls no write follows are written by
 * a timer ({@link FLUSH_MS}). A server that stops hard loses at most that.
 *
 * The chat document keeps them as `tokenUsage`:
 *
 * - `answers`: the answers with their tool rounds, and workflows the chat ran;
 * - `helpers`: calls iHub makes beside the answer (`telemetry.kind: 'utility'`:
 *   the title, a summary of the conversation, a check);
 * - `subAgents`: its sub-agents, with how many there were (`count`).
 *
 * A sub-agent works in a hidden chat of its own (`delegation/childRun.js`).
 * What it uses is counted on both chats: the hidden one goes earlier than its
 * parent (the age rule of `chatRetention.js`), and the total must not shrink
 * with it. Independent of `features.usageTracking`: numbers only, stored
 * with the chat and deleted with it, like the `usage` of its messages.
 *
 * @module services/chat/chatTokenUsage
 */
import logger from '../../utils/logger.js';
import { isValidId } from '../../utils/pathSecurity.js';
import { isDelegateChat } from './chatKinds.js';

const COMPONENT = 'ChatTokenUsage';

/** How long counts wait for a write of the chat before they get one of their own. */
export const FLUSH_MS = 10_000;

/** Attempts to write waiting counts: a chat may only be stored after its first call. */
const MAX_FLUSH_ATTEMPTS = 6;

/** Chats with waiting counts; the oldest is dropped first. */
const MAX_PENDING_CHATS = 5000;

/** Rows of a stored answer's activity that are no tool call. */
const ROWS_WITHOUT_CALL = new Set(['skill', 'compaction']);

/** Hidden chats read at once. */
const READ_BATCH = 10;

/** @type {Map<string, {answers: Object, helpers: Object, subAgents: Object, runIds: Set<string>, attempts: number, timer: Object|null}>} */
const pending = new Map();

/** Runs somebody waits to know the tokens of, by the id of the run and of its chat. */
const tallies = new Map();

function count(value) {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? Math.round(number) : 0;
}

/** The sum of two parts: input and output tokens, and tool calls. */
function sum(a, b) {
  return {
    inputTokens: count(a?.inputTokens) + count(b?.inputTokens),
    outputTokens: count(a?.outputTokens) + count(b?.outputTokens),
    toolCalls: count(a?.toolCalls) + count(b?.toolCalls)
  };
}

/** The sum of two `subAgents` parts. */
function sumSubAgents(a, b) {
  return { ...sum(a, b), count: count(a?.count) + count(b?.count) };
}

/** A normalized usage (`loop/llmUsage.js`) as input and output tokens. */
function tokensOf(usage) {
  return {
    inputTokens: count(usage?.promptTokens),
    outputTokens: count(usage?.completionTokens)
  };
}

const isEmpty = pair => pair.inputTokens === 0 && pair.outputTokens === 0;

function entryOf(chatId) {
  let entry = pending.get(chatId);
  if (!entry) {
    if (pending.size >= MAX_PENDING_CHATS) {
      const [oldest, dropped] = pending.entries().next().value;
      clearTimeout(dropped.timer);
      pending.delete(oldest);
    }
    entry = {
      answers: sum(),
      helpers: sum(),
      subAgents: sumSubAgents(),
      runIds: new Set(),
      attempts: 0,
      timer: null
    };
    pending.set(chatId, entry);
  }
  return entry;
}

function scheduleFlush(chatId, entry) {
  if (entry.timer) return;
  entry.timer = setTimeout(() => {
    entry.timer = null;
    void flush(chatId, entry);
  }, FLUSH_MS);
  entry.timer.unref?.();
}

async function flush(chatId, entry) {
  if (pending.get(chatId) !== entry) return;
  entry.attempts += 1;
  try {
    const { getChatRepository } = await import('./ChatRepository.js');
    await getChatRepository().writeTokenUsage(chatId);
  } catch (error) {
    logger.warn('Could not store the tokens a chat used', {
      component: COMPONENT,
      chatId,
      error: error.message
    });
  }
  // Still waiting: the chat is not stored (yet), or the write failed.
  const left = pending.get(chatId);
  if (!left) return;
  if (entry.attempts >= MAX_FLUSH_ATTEMPTS) {
    pending.delete(chatId);
    logger.debug('Dropped the tokens counted for a chat that is not stored', {
      component: COMPONENT,
      chatId
    });
  } else {
    left.attempts = entry.attempts;
    scheduleFlush(chatId, left);
  }
}

/**
 * Count one finished model call for its chat. Synchronous, so the counts are
 * in place before the turn that made the call is stored.
 *
 * @param {Object} call
 * @param {string|null} [call.chatId] - the chat the call was made for; none or one that cannot be
 *   stored is not counted
 * @param {string|null} [call.runId] - the run the call was made in
 * @param {boolean} [call.helper] - made beside the answer: a title, a summary, a check
 * @param {Object|null} [call.usage] - normalized usage
 */
export function noteCallTokens({ chatId, runId, helper = false, usage } = {}) {
  const tokens = tokensOf(usage);
  if (!isEmpty(tokens)) note({ chatId, runId, part: helper ? 'helpers' : 'answers', used: tokens });
}

/**
 * Count one tool call for its chat, as {@link noteCallTokens} counts a model call.
 *
 * @param {Object} call
 * @param {string|null} [call.chatId]
 * @param {string|null} [call.runId]
 */
export function noteToolCall({ chatId, runId } = {}) {
  note({ chatId, runId, part: 'answers', used: { toolCalls: 1 } });
}

function note({ chatId, runId, part, used }) {
  // By its chat too: a run inside a sub-agent (a workflow) has a run id of its own.
  const tally = tallies.get(runId) || tallies.get(chatId);
  if (tally) {
    tally.used = sum(tally.used, used);
    if (isValidId(tally.parentChatId)) {
      const parent = entryOf(tally.parentChatId);
      parent.subAgents = sumSubAgents(parent.subAgents, used);
      scheduleFlush(tally.parentChatId, parent);
    }
  }
  if (!isValidId(chatId)) return;
  const entry = entryOf(chatId);
  entry[part] = sum(entry[part], used);
  if (runId) entry.runIds.add(runId);
  scheduleFlush(chatId, entry);
}

/**
 * Count the tokens of a sub-agent from now on, whatever way it ends.
 *
 * @param {string} runId
 * @param {Object} [chats]
 * @param {string|null} [chats.chatId] - the hidden chat it works in
 * @param {string|null} [chats.parentChatId] - the stored chat that started it: counted there too
 * @returns {() => {inputTokens: number, outputTokens: number}} ends the count and returns it
 */
export function tallyRun(runId, { chatId = null, parentChatId = null } = {}) {
  const tally = { used: sum(), parentChatId };
  const keys = [runId, chatId].filter(Boolean);
  for (const key of keys) tallies.set(key, tally);
  return () => {
    for (const key of keys) if (tallies.get(key) === tally) tallies.delete(key);
    return { inputTokens: tally.used.inputTokens, outputTokens: tally.used.outputTokens };
  };
}

/** Count one more sub-agent for a chat, for the write that records it on the chat. */
export function noteSubAgent(parentChatId) {
  const entry = entryOf(parentChatId);
  entry.subAgents = sumSubAgents(entry.subAgents, { count: 1 });
  scheduleFlush(parentChatId, entry);
}

/**
 * The counts that wait for a chat, for the write that stores them.
 *
 * @param {string} chatId
 * @returns {Object|null}
 */
export function takePending(chatId) {
  const entry = pending.get(chatId);
  if (!entry) return null;
  clearTimeout(entry.timer);
  entry.timer = null;
  pending.delete(chatId);
  return entry;
}

/** Put counts back whose write failed. */
export function restorePending(chatId, taken) {
  if (!taken) return;
  const entry = entryOf(chatId);
  entry.answers = sum(entry.answers, taken.answers);
  entry.helpers = sum(entry.helpers, taken.helpers);
  entry.subAgents = sumSubAgents(entry.subAgents, taken.subAgents);
  for (const runId of taken.runIds) entry.runIds.add(runId);
  entry.attempts = Math.max(entry.attempts, taken.attempts);
  scheduleFlush(chatId, entry);
}

/** Drop what waits for a chat that was deleted. */
export function forgetPending(chatId) {
  takePending(chatId);
}

/**
 * What the stored answers of a chat used, for a chat from before its tokens
 * were counted. Answers that were edited away or generated again are not in it.
 *
 * @param {Object[]} messages - stored messages
 * @param {Set<string>} [exceptRunIds] - runs that are counted already
 * @returns {{inputTokens: number, outputTokens: number, toolCalls: number}}
 */
function tokensOfMessages(messages, exceptRunIds = new Set()) {
  let total = sum();
  for (const message of Array.isArray(messages) ? messages : []) {
    if (message?.role !== 'assistant') continue;
    if (message.runId && exceptRunIds.has(message.runId)) continue;
    const rows = Array.isArray(message.toolActivity?.items) ? message.toolActivity.items : [];
    total = sum(total, {
      ...(message.usage ? tokensOf(message.usage) : {}),
      toolCalls: rows.filter(row => !ROWS_WITHOUT_CALL.has(row?.kind)).length
    });
  }
  return total;
}

/**
 * The `tokenUsage` of a chat with waiting counts added.
 *
 * @param {Object|null|undefined} stored - the chat's `tokenUsage`
 * @param {Object|null} waiting - from {@link takePending}
 * @returns {{answers: Object, helpers: Object, subAgents: Object}}
 */
function mergeTokenUsage(stored, waiting) {
  return {
    answers: sum(stored?.answers, waiting?.answers),
    helpers: sum(stored?.helpers, waiting?.helpers),
    subAgents: sumSubAgents(stored?.subAgents, waiting?.subAgents)
  };
}

/**
 * What the sub-agents of a chat used before their tokens were counted, from
 * the summaries of their runs. Those counted since are in `waiting`.
 */
async function earlierSubAgents(chat, waiting, { getChat, runUsage }) {
  const ids = Array.isArray(chat.delegateChatIds) ? chat.delegateChatIds : [];
  let total = sumSubAgents(null, { count: ids.length - count(waiting?.subAgents?.count) });
  for (let i = 0; i < ids.length; i += READ_BATCH) {
    const batch = await Promise.all(
      ids.slice(i, i + READ_BATCH).map(async id => {
        const hidden = await getChat(id).catch(() => null);
        if (!hidden || !isDelegateChat(hidden) || hidden.tokenUsage || pending.has(id)) return null;
        if (hidden.parentChatId !== chat.id || hidden.ownerId !== chat.ownerId) return null;
        const runId = hidden.delegate?.runId;
        return runId ? tokensOf(await runUsage(runId).catch(() => null)) : null;
      })
    );
    for (const tokens of batch) total = sumSubAgents(total, tokens);
  }
  return total;
}

/** The tokens a run's summary recorded. Loaded when needed: only an older chat asks. */
async function runUsageOf(runId) {
  const { default: runLog } = await import('../loop/RunLog.js');
  return runLog.usageOf(runId);
}

/**
 * The `tokenUsage` of a chat with waiting counts added. A chat from before its
 * tokens were counted starts with what its stored answers and the runs of its
 * sub-agents used; the first write that counts stores that, once.
 *
 * @param {Object} chat
 * @param {Object|null} waiting - from {@link takePending}
 * @param {Object} deps
 * @param {(chatId: string) => Promise<Object[]>} deps.getMessages
 * @param {(chatId: string) => Promise<Object|null>} deps.getChat
 * @param {(runId: string) => Promise<Object|null>} [deps.runUsage]
 * @returns {Promise<{answers: Object, helpers: Object, subAgents: Object}>}
 */
export async function countedTokenUsage(
  chat,
  waiting,
  { getMessages, getChat, runUsage = runUsageOf }
) {
  if (chat.tokenUsage) return mergeTokenUsage(chat.tokenUsage, waiting);
  const messages = chat.messageCount > 0 ? await getMessages(chat.id) : [];
  return mergeTokenUsage(
    {
      answers: tokensOfMessages(messages, waiting?.runIds),
      subAgents: await earlierSubAgents(chat, waiting, { getChat, runUsage })
    },
    waiting
  );
}

/**
 * What a chat has used in all, as far as its document and this process know
 * without reading anything else, for lists: null for a chat from before its
 * tokens were counted.
 *
 * @param {Object|null} chat
 * @returns {{inputTokens: number, outputTokens: number, toolCalls: number}|null}
 */
export function knownUsageOfChat(chat) {
  if (!chat?.tokenUsage) return null;
  const { answers, helpers, subAgents } = mergeTokenUsage(
    chat.tokenUsage,
    pending.get(chat.id) || null
  );
  return sum(sum(answers, helpers), subAgents);
}

/**
 * The tokens and tool calls a chat has used: in all, for its answers, for iHub's own calls
 * beside them and for its sub-agents.
 *
 * @param {Object} chat - the chat, authorized by the caller
 * @param {{repository: Object, runUsage?: (runId: string) => Promise<Object|null>}} deps
 * @returns {Promise<{inputTokens: number, outputTokens: number, toolCalls: number,
 *   answers: Object, helpers: Object, subAgents: {inputTokens: number, outputTokens: number,
 *   toolCalls: number, count: number}}>}
 */
export async function usageOfChat(chat, { repository, runUsage }) {
  const { answers, helpers, subAgents } = await countedTokenUsage(
    chat,
    pending.get(chat.id) || null,
    {
      getMessages: async id => (await repository.getMessages(id)).messages,
      getChat: id => repository.getChat(id),
      runUsage
    }
  );
  return { ...sum(sum(answers, helpers), subAgents), answers, helpers, subAgents };
}

/** Forget everything counted. Tests only. */
export function _resetChatTokenUsage() {
  for (const entry of pending.values()) clearTimeout(entry.timer);
  pending.clear();
  tallies.clear();
}
