// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * ChatRepository — durable chats on top of the storage abstraction.
 *
 * Two documents per chat, both owned by the run principal:
 *
 *   `chats/<chatId>`          the metadata a chat list needs, small and hot
 *   `chat-messages/<chatId>`  the transcript, read in one go when a chat opens
 *
 * What a turn *produced* — a generated image today — is not stored here at
 * all: it goes to `services/artifacts/ArtifactRepository` under the scope
 * `{ type: 'chat', id: chatId }`, because a chat is one producer of artifacts
 * among several and a workflow's report is the same kind of thing. This module
 * only records the descriptors on the message and asks the artifact store to
 * clean up when the messages naming them go.
 *
 * They are split because the list view reads N chat documents and zero
 * transcripts; folding the messages in would make "show my chats" read every
 * message the user ever wrote.
 *
 * Everything here degrades to a no-op when storage is unavailable — a
 * misconfigured provider must leave chats working exactly as they did before
 * persistence existed, not fail requests. The same is true for a chat id the
 * store cannot key (headless agent chats are `agent:<runId>:<hex>`, and a
 * colon is not a valid document key): such a chat is legal, it simply has no
 * durable form.
 *
 * Every read-modify-write runs under `locks.withLock('chat:<id>')`. Two
 * browser tabs on one chat are ordinary here, and an unlocked
 * read-append-write would silently drop one tab's message. A
 * {@link LockTimeoutError} therefore propagates to the caller: writing anyway
 * is precisely the corruption the lock exists to prevent.
 *
 * @module services/chat/ChatRepository
 */
import { randomUUID } from 'node:crypto';
import logger from '../../utils/logger.js';
import { isValidId } from '../../utils/pathSecurity.js';
import { StorageError } from '../../storage/errors.js';
import { getStorage, readFacet } from '../../storage/bootstrap.js';
import { RUNTIME_NAMESPACES } from '../../storage/namespaces.js';
import { walkDocuments } from '../../storage/walk.js';
import { VARIABLE_NAME_PATTERN } from '../../../shared/validationPatterns.js';
import { chatMessageCap } from './chatPersistence.js';
import { getArtifactRepository } from '../artifacts/ArtifactRepository.js';
import { getChatFileRepository } from '../chatFiles/ChatFileRepository.js';
import { getChatEvidenceRepository, inBackground } from './ChatEvidenceRepository.js';
import { ChatShareRepository } from './ChatShareRepository.js';
import { DELEGATE_CHAT_KIND, isDelegateChat, isListableChat } from './chatKinds.js';
import { storableOverrides } from '../../../shared/guardrails/overrides.js';
import { isAgentId } from '../../../shared/agentDefinition.js';
import { AgentChatIndex } from '../agents/agentChats.js';
import { AgentHandoffStore } from '../agents/agentHandoff.js';
import { AgentChatTextIndex } from '../agents/chatSearch.js';
import { ChatCheckpointStore, chatInstanceOf } from './ChatCheckpointStore.js';
import {
  countedTokenUsage,
  forgetPending,
  noteSubAgent,
  restorePending,
  takePending
} from './chatTokenUsage.js';
import { MAX_GOAL_DONE_WHEN_CHARS } from '../../../shared/goalRuns.js';

const COMPONENT = 'ChatRepository';

/** Namespace holding the chat metadata documents. */
export const CHATS_NAMESPACE = RUNTIME_NAMESPACES.chats;

/** Namespace holding the chat transcript documents. */
export const CHAT_MESSAGES_NAMESPACE = RUNTIME_NAMESPACES.chatMessages;

/** Schema version stamped on a transcript document. */
export const CHAT_MESSAGES_VERSION = 1;

/**
 * Transient key carrying run ids that fell off `runIds` and have not been
 * written to the transcript yet. Never stored on the chat document —
 * `_writeChat` consumes and removes it.
 */
const RETIRED_RUN_IDS = Symbol('retiredRunIds');

/** Lifecycle states a chat document may carry. */
export const CHAT_STATUSES = ['active', 'running', 'error'];

/** Longest title derived from a user message. */
export const MAX_DERIVED_TITLE_LENGTH = 80;

/** Longest title accepted from a rename. */
export const MAX_TITLE_LENGTH = 200;

/**
 * Run ids kept on a chat for the delete cascade. There is no chatId→runId
 * index anywhere else in the tree, so this list is how `DELETE /api/chats/:id`
 * finds the ledger runs to remove with it. Capped because a long-lived chat
 * would otherwise grow the document without bound; the oldest runs age out of
 * the ledger's own retention anyway.
 */
export const MAX_TRACKED_RUN_IDS = 200;

/**
 * Run ids the transcript document carries for a chat that has outgrown
 * {@link MAX_TRACKED_RUN_IDS}.
 *
 * The cap on the chat document is right — the list view reads N of those on
 * every page — but dropping the overflow made the delete cascade quietly
 * partial: a 350-turn chat left 150 ledger runs behind, each holding the
 * verbatim question and the streamed answer, while the UI said the
 * conversation was removed for good. "The oldest runs age out of the ledger's
 * own retention anyway" is not true either, because `runLog.cleanupEnabled:
 * false` is a supported setting, and the two retentions are deliberately
 * independent.
 *
 * So the overflow moves to the cold sibling: the transcript, which is already
 * read and written by the same locked section and is not touched by a listing.
 * Bounded in turn, because it is not free — 5000 ids is around 180 KB, and a
 * chat with more turns than that has a cascade this design genuinely cannot
 * complete. That case is logged rather than hidden.
 */
export const MAX_RETIRED_RUN_IDS = 5000;

/**
 * Sub-agent chats a parent chat records for its delete cascade
 * (`delegateChatIds`). A chat that delegated more often than this keeps the
 * newest ones; an older sub-agent chat it no longer records is not deleted
 * with it, but expires by the age rule of the retention sweep like any chat.
 */
export const MAX_DELEGATE_CHAT_IDS = 1000;

/** Page size of {@link ChatRepository#listChats} when the caller names none. */
const DEFAULT_PAGE_SIZE = 30;

/** Largest page {@link ChatRepository#listChats} will return. */
const MAX_PAGE_SIZE = 100;

/** Page size used while walking an owner's chats out of the store. */
const OWNER_PAGE_SIZE = 200;

/**
 * How long one owner's loaded chat set is reused, in milliseconds.
 *
 * `listChats` has no stored order by `lastMessageAt`, so it loads the owner's
 * chat documents and sorts them in memory — and its cursor is a position in
 * that sort, not a store cursor, so every page repeated the whole load. Page
 * seven of a 200-chat owner cost 1400 document reads, and the sidebar
 * invalidates its list after every completed turn.
 *
 * Short on purpose. The window only has to cover a burst — a page, the "show
 * older" that follows it, the refetch after a turn — and a stale listing is a
 * chat missing from the top of somebody's sidebar for a moment.
 */
const OWNER_CHATS_TTL_MS = 5000;

/**
 * Hard bound on how many of one owner's chats are loaded for the in-memory
 * sort. `platform.chats.maxChatsPerUser` (default 200) keeps the real number
 * well under this; the cap only decides what happens when retention is off and
 * a user has accumulated thousands. Then the first 1000 chats in ascending key
 * order are loaded and the rest are invisible to the list. Chat ids are random
 * uuids, so that slice has no relation to recency in either direction — see
 * the honesty note on {@link ChatRepository#listChats}.
 */
const MAX_OWNER_CHATS = 1000;

/**
 * Lock lease for one chat write. Short: the critical section is two document
 * writes, and a lease held longer than that means a dead worker whose lock we
 * want taken over quickly. Unfenced: no section reads the fencing token, and
 * every write is etag-conditional already.
 */
const LOCK_OPTIONS = { ttlMs: 15000, waitMs: 5000, fence: false };

/** Fields a patch may never change — identity and the owner index depend on them. */
const PROTECTED_CHAT_FIELDS = new Set([
  'id',
  'ownerId',
  'identityMode',
  'createdAt',
  // Fixed when the chat is created; `keepChat` is the one way to clear it.
  'temporary',
  // A sub-agent chat stays one, under the parent it was created for
  // (`ensureDelegateChat`), and only that method records a parent's sub-agent chats.
  'kind',
  'parentChatId',
  'delegateChatIds',
  // The agent a chat belongs to is fixed when the chat is created.
  'agent',
  // Where a sub-agent stands; only `recordDelegate` writes it.
  'delegate',
  // Counted per model call; only `_writeChat` adds to it (see chatTokenUsage.js).
  'tokenUsage',
  '__proto__',
  'constructor',
  'prototype'
]);

/** Optional per-message fields carried through to storage when supplied. */
const OPTIONAL_MESSAGE_FIELDS = [
  'clientMessageId',
  'usage',
  // How full the context window was when the answer ended (see loop/contextTracker.js).
  'context',
  'error',
  'finishReason',
  // Where an answer that hit the output limit ran out (see services/chat/outputLimit.js).
  'limitReachedIn',
  'attachments',
  'artifacts',
  // MCP App views of an assistant answer (see services/mcp/mcpApps.js).
  'mcpApps',
  // Connect cards for integrations to connect first (see chatSeams.authRequiredOf).
  'integrationAuthRequired',
  // Confirmation cards for proposed scheduled tasks (see scheduler/tasks/proposals.js).
  'scheduledTaskProposals',
  // What the run did before it answered — searches, tool calls, workflow steps
  // (see services/chat/runActivity.js).
  'activity',
  // What an assistant answer found: pages, documents, records (see services/chat/chatSources.js).
  'sources',
  // Provenance of an answer (EU AI Act Art. 50(2)): see services/provenance/records.js.
  'provenance',
  // What an answer is based on — the kinds of source it used (see services/chat/answerBasis.js).
  'answerBasis',
  // Why an answer ran on its model under "Automatisch" (see services/routing/routeTurn.js).
  'routing',
  // Another model answered because the person's was busy or down (#4516).
  'failover',
  // How the run of an agent ended (see services/agents/agentRunEnd.js).
  'agentRun',
  // An answer continued after a server restart: `{ attempt, reason, at }`
  // (see services/run/jobs/resume.js).
  'resumedAfterRestart',
  // A transcription turn (see services/chat/transcriptionTurn.js): its audio is
  // not kept, so the question can be neither edited nor resent.
  'transcription',
  // A message the person sent while the answer of its run was written, and read
  // at a step of it (see services/chat/chatSteering.js): `steer: true`, the
  // step it was read at, its id as the route minted it, and the activity row
  // the server decided for it (`activityKind`, server/utils/toolDisplay.js).
  'steer',
  'appliedAtStep',
  'steerId',
  'activityKind',
  // The answer of a turn an event woke, not a person (a follow-up): its event,
  // origin and times (see services/chat/chatTurnStart.js, `wakeMarkerOf`).
  'wake',
  // What a turn that runs as a job is rebuilt from: ids and settings, never a
  // token or text (see services/chat/chatTurnJob.js, `turnSnapshotOf`).
  'turn'
];

/**
 * The patch a run releases its chat with: given, or decided from the stored chat
 * inside the chat lock (`releaseRun`, `appendMessage` with `release`).
 *
 * @param {Object|((chat: Object) => Object)|undefined} patch
 * @param {Object} chat - The chat as stored, before this write.
 * @returns {Object}
 */
function releasePatchOf(patch, chat) {
  const resolved = typeof patch === 'function' ? patch(chat) : patch;
  return resolved && typeof resolved === 'object' ? resolved : {};
}

/** Variables kept per message, and the longest value kept. */
const MAX_STORED_VARIABLES = 100;
const MAX_STORED_VARIABLE_CHARS = 10_000;

/** Longest model identifier kept on a message. */
const MAX_MODEL_LABEL_CHARS = 300;

/**
 * Whether a chat id can be a storage key.
 *
 * Chat ids are client-minted and unconstrained today, and some are structural
 * rather than storable (`agent:<parentRunId>:<hex>` for headless invocations).
 * Callers use this to skip the persistence path early instead of catching an
 * `InvalidKeyError` per turn.
 *
 * @param {unknown} chatId - Candidate chat id.
 * @returns {boolean}
 */
export function isPersistableChatId(chatId) {
  return isValidId(chatId);
}

/**
 * Derive a chat title from a message: whitespace collapsed, trimmed, and cut
 * to `maxLength` with an ellipsis so a pasted wall of text does not become the
 * sidebar entry.
 *
 * @param {unknown} content - Message content.
 * @param {number} [maxLength=MAX_DERIVED_TITLE_LENGTH] - Inclusive length cap.
 * @returns {string} The title, or '' when nothing usable was given.
 */
export function deriveChatTitle(content, maxLength = MAX_DERIVED_TITLE_LENGTH) {
  if (typeof content !== 'string') return '';
  const collapsed = content.replace(/\s+/g, ' ').trim();
  if (collapsed.length <= maxLength) return collapsed;
  return `${collapsed.slice(0, maxLength - 1).trimEnd()}…`;
}

/**
 * Normalize a title supplied by a caller (creation or rename).
 *
 * @param {unknown} title - Candidate title.
 * @param {number} [maxLength=MAX_TITLE_LENGTH] - Inclusive length cap.
 * @returns {string}
 */
function normalizeTitle(title, maxLength = MAX_TITLE_LENGTH) {
  return deriveChatTitle(title, maxLength);
}

/** Longest title an LLM may give a chat (≈ six short words). */
export const MAX_GENERATED_TITLE_LENGTH = 60;

/**
 * Coerce a stored `runIds` value into a capped array of ids.
 *
 * @param {unknown} runIds - Stored value.
 * @returns {string[]}
 */
function normalizeRunIds(runIds) {
  if (!Array.isArray(runIds)) return [];
  const unique = [];
  for (const runId of runIds) {
    if (typeof runId === 'string' && runId && !unique.includes(runId)) unique.push(runId);
  }
  return unique.length > MAX_TRACKED_RUN_IDS ? unique.slice(-MAX_TRACKED_RUN_IDS) : unique;
}

/**
 * Add a run id to a chat's cascade list, keeping the most recent ones.
 *
 * Whatever falls off the front is handed back rather than dropped: the delete
 * cascade owes the ledger every run the chat ever had, and `_writeChat` moves
 * these to the transcript document before the shortened list is stored.
 *
 * @param {string[]} runIds - Current list.
 * @param {string} runId - Run to track.
 * @returns {{runIds: string[], retired: string[]}} The new list, and what it
 *   no longer holds.
 */
function trackRunId(runIds, runId) {
  if (runIds.includes(runId)) return { runIds, retired: [] };
  const next = [...runIds, runId];
  if (next.length <= MAX_TRACKED_RUN_IDS) return { runIds: next, retired: [] };
  const overflow = next.length - MAX_TRACKED_RUN_IDS;
  return { runIds: next.slice(overflow), retired: next.slice(0, overflow) };
}

/**
 * Build the chat object callers see from a stored document.
 *
 * @param {Object|null} doc - Document from the store.
 * @returns {Object|null} The chat, or null when there was no document.
 */
function toChat(doc) {
  if (!doc || !doc.data || typeof doc.data !== 'object') return null;
  return {
    ...doc.data,
    id: doc.key,
    ownerId: doc.data.ownerId ?? doc.ownerId ?? null,
    runIds: normalizeRunIds(doc.data.runIds)
  };
}

/**
 * The chat-scoped answering settings a turn records, so reopening the chat
 * restores the way it was being answered.
 *
 * The list is closed on purpose. These values come from a request body and
 * are written to a document that is read back for as long as the chat lives,
 * so an open-ended blob would let a client store whatever it liked under a
 * key the server never looks at. Anything absent from a turn is simply not
 * recorded by it — a turn that did not send `websearchEnabled` leaves
 * whatever the last one said, which is what "the chat remembers" means.
 *
 * `modelId` is not here: it has its own field on the chat document and is
 * written by the materializer.
 *
 * `integrationScopes` is the scope picked per integration (#3050): where an
 * integration searches or whom it asks, `{ ifinder: 'contracts' }`. Keys are
 * integration ids, values scope ids; the route stores only scopes it checked.
 *
 * `integrationSearches` is the search attached per integration: the iFinder
 * search the chat's iFinder tools search inside, `{ ifinder: { name, query,
 * searchProfile, filters } }` (`integrations/ifinder/chatSearch.js`). An empty
 * map is stored as it is: it is how a turn says the search was removed.
 *
 * @type {Readonly<Object<string, 'string'|'boolean'|'stringArray'|'scopeMap'|'searchMap'>>}
 */
const CHAT_SETTING_TYPES = Object.freeze({
  style: 'string',
  outputFormat: 'string',
  sendChatHistory: 'boolean',
  thinkingEnabled: 'boolean',
  thinkingLevel: 'string',
  thinkingThoughts: 'boolean',
  enabledTools: 'stringArray',
  websearchEnabled: 'boolean',
  // `false`: the person wants no sub-agents in this chat (#4668).
  subAgentsEnabled: 'boolean',
  imageAspectRatio: 'string',
  imageQuality: 'string',
  integrationScopes: 'scopeMap',
  integrationSearches: 'searchMap'
});

/** Longest string a single setting may be, and the cap on `enabledTools`. */
const MAX_SETTING_CHARS = 64;

/**
 * Longest message body a chat stores.
 *
 * The two user-controlled quantities on this path — how long a message is and
 * how many there are — were the only ones with no bound, while every field
 * beside them has one. The count is capped by `chats.maxMessagesPerChat`; this
 * is the other half.
 *
 * What it costs without one: a transcript is a single document, so every later
 * turn reads, re-serializes and re-hashes the whole of it under the chat's
 * lock, and opening the chat ships all of it back. One 40 MB message —
 * accepted, because the global body limit is megabytes — makes every
 * subsequent turn on that chat pay for it, for as long as the chat exists.
 * Retention is age and chat count, so nothing reclaims it, and prompt replay
 * does not rescue it either: `microcompactMessages` deliberately skips user
 * messages.
 *
 * 100k characters is roughly 25k tokens — past what a turn could usefully
 * send, and far past anything a person types.
 */
export const MAX_MESSAGE_CHARS = 100_000;
const MAX_ENABLED_TOOLS = 64;

/** Most integrations a chat stores a scope for, and the longest scope id. */
const MAX_INTEGRATION_SCOPES = 16;
const MAX_SCOPE_ID_CHARS = 256;
const INTEGRATION_ID_PATTERN = /^[a-z][a-zA-Z0-9_-]{0,63}$/;

/**
 * The storable entries of a scope map, or null when none survive.
 * @param {unknown} value
 * @returns {Object<string, string>|null}
 */
function normalizeScopeMap(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const out = {};
  for (const [integrationId, scopeId] of Object.entries(value)) {
    if (Object.keys(out).length >= MAX_INTEGRATION_SCOPES) break;
    if (!INTEGRATION_ID_PATTERN.test(integrationId)) continue;
    if (typeof scopeId !== 'string' || !scopeId || scopeId.length > MAX_SCOPE_ID_CHARS) continue;
    out[integrationId] = scopeId;
  }
  return Object.keys(out).length > 0 ? out : null;
}

/** Most bytes one stored search may take, serialized (20 filters fit with room to spare). */
const MAX_SEARCH_JSON_BYTES = 16 * 1024;

/**
 * The storable entries of a search map: plain objects under valid integration
 * ids, each within {@link MAX_SEARCH_JSON_BYTES}. Their shape is the
 * integration's to check (`resolveChatSearches`); an empty map stays empty.
 * @param {unknown} value
 * @returns {Object<string, Object>|null} null when the value is no map at all
 */
function normalizeSearchMap(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const out = {};
  for (const [integrationId, search] of Object.entries(value)) {
    if (Object.keys(out).length >= MAX_INTEGRATION_SCOPES) break;
    if (!INTEGRATION_ID_PATTERN.test(integrationId)) continue;
    if (!search || typeof search !== 'object' || Array.isArray(search)) continue;
    let json;
    try {
      json = JSON.stringify(search);
    } catch {
      continue;
    }
    if (Buffer.byteLength(json, 'utf8') > MAX_SEARCH_JSON_BYTES) continue;
    out[integrationId] = JSON.parse(json);
  }
  return out;
}

/**
 * The storable subset of a turn's settings.
 *
 * Returns null when nothing survives, so a caller can tell "this turn said
 * nothing about settings" from "this turn asked for the defaults" — the first
 * must leave the stored ones alone.
 *
 * @param {unknown} settings - Candidate settings, as a request sent them.
 * @returns {Object|null} The subset worth storing, or null.
 */
export function normalizeChatSettings(settings) {
  if (!settings || typeof settings !== 'object' || Array.isArray(settings)) return null;
  const out = {};
  for (const [key, kind] of Object.entries(CHAT_SETTING_TYPES)) {
    if (!Object.hasOwn(settings, key)) continue;
    const value = settings[key];
    if (value === null || value === undefined) continue;
    if (kind === 'boolean') {
      if (typeof value === 'boolean') out[key] = value;
    } else if (kind === 'string') {
      if (typeof value === 'string' && value) out[key] = value.slice(0, MAX_SETTING_CHARS);
    } else if (kind === 'stringArray') {
      if (!Array.isArray(value)) continue;
      out[key] = value
        .filter(entry => typeof entry === 'string' && entry)
        .slice(0, MAX_ENABLED_TOOLS)
        .map(entry => entry.slice(0, MAX_SETTING_CHARS));
    } else if (kind === 'scopeMap') {
      const scopes = normalizeScopeMap(value);
      if (scopes) out[key] = scopes;
    } else if (kind === 'searchMap') {
      const searches = normalizeSearchMap(value);
      if (searches) out[key] = searches;
    }
  }
  return Object.keys(out).length > 0 ? out : null;
}

/**
 * The settings and model a turn is answered with: what the request sent,
 * and for everything it left out, what the chat was last answered with.
 *
 * The server keeps the chat's setup so any request can run with it, not
 * whatever a client remembered to send. An approval answer, a clarification
 * answer, or an MCP/API caller carries only part of it, and the app's
 * defaults are not what the user chose: a chat with one integration turned
 * on must keep that integration on its next turn.
 *
 * @param {Object} requested - The request body.
 * @param {Object|null} chat - The stored chat, or null for a new one.
 * @returns {Object} Every declared setting plus `modelId`; `undefined` where
 *   neither the request nor the chat has one.
 */
export function chatTurnSettings(requested, chat) {
  const stored = normalizeChatSettings(chat?.settings) || {};
  const out = {};
  for (const key of Object.keys(CHAT_SETTING_TYPES)) {
    out[key] = requested?.[key] !== undefined ? requested[key] : stored[key];
  }
  out.modelId = requested?.modelId !== undefined ? requested.modelId : chat?.modelId || undefined;
  return out;
}

/** Most app variables a chat stores. */
const MAX_CHAT_VARIABLES = 50;

/**
 * The app variables a chat was given (the values of the app's `variables`),
 * in the form they are stored.
 *
 * They are chat state like `settings`: sent by the turn that sets them — the
 * start form's, or every turn of an app that asks for them beside the chat —
 * and read back for each turn after, so a follow-up need not carry them and a
 * reopened chat continues with them. Names must be valid variable names and
 * values text, each no longer than a message may be; anything else is
 * dropped, as the values come from a request body.
 *
 * @param {unknown} variables - Candidate variables, as a request sent them.
 * @returns {Object<string, string>|null} The storable variables, or null when
 *   none survive.
 */
export function normalizeChatVariables(variables) {
  if (!variables || typeof variables !== 'object' || Array.isArray(variables)) return null;
  const out = {};
  for (const [name, value] of Object.entries(variables)) {
    if (Object.keys(out).length >= MAX_CHAT_VARIABLES) break;
    if (!VARIABLE_NAME_PATTERN.test(name)) continue;
    if (typeof value === 'string') out[name] = value.slice(0, MAX_MESSAGE_CHARS);
    else if (typeof value === 'number' || typeof value === 'boolean') out[name] = String(value);
  }
  return Object.keys(out).length > 0 ? out : null;
}

/**
 * Whether a chat's container contradicts the project fields of a turn: a
 * claim of a container (allowed while the chat has none and no messages, or
 * already has this one), or the container the turn asserted (`null` for "in
 * no project"; `undefined` asserts nothing).
 *
 * @param {Object|null} chat - The chat as it stands.
 * @param {{claimContainer?: string|null, expectedContainer?: string|null}} projects
 * @returns {boolean}
 */
export function chatProjectConflict(chat, { claimContainer = null, expectedContainer } = {}) {
  const current = chat?.projectId || null;
  if (claimContainer) {
    return current !== claimContainer && (Boolean(current) || Number(chat?.messageCount) > 0);
  }
  return expectedContainer !== undefined && current !== (expectedContainer || null);
}

/**
 * Apply a patch to a chat, protecting the immutable fields and re-deriving
 * the values that are computed rather than set.
 *
 * @param {Object} chat - Stored chat.
 * @param {Object} patch - Fields to change.
 * @returns {Object} A new chat object.
 */
/**
 * The chat's sensitivity after a turn: the higher of the stored level and the
 * turn's, by the order the turn names (`levels`, lowest first). A level the
 * order does not know is kept as it is, never lowered or replaced.
 *
 * Soft rules set aside in the chat (`dismissedRules`) are added up, never
 * taken away.
 *
 * @param {{level?: string, dismissedRules?: string[]}|undefined} stored
 * @param {{level?: string, levels?: string[], dismissedRules?: string[]}|null|undefined} incoming
 * @returns {{level: string, dismissedRules?: string[]}|null}
 */
export function mergeSensitivity(stored, incoming) {
  const merged = mergeLevel(stored, incoming);
  if (!merged) return null;
  const rules = [
    ...new Set(
      [stored?.dismissedRules, incoming?.dismissedRules]
        .flatMap(list => (Array.isArray(list) ? list : []))
        .filter(id => typeof id === 'string' && id && id.length <= 64)
    )
  ].slice(0, MAX_DISMISSED_RULES);
  return rules.length > 0 ? { ...merged, dismissedRules: rules } : merged;
}

/** Most soft rules a chat keeps as set aside. */
const MAX_DISMISSED_RULES = 50;

function mergeLevel(stored, incoming) {
  const storedLevel = typeof stored?.level === 'string' && stored.level ? stored.level : null;
  const level = typeof incoming?.level === 'string' && incoming.level ? incoming.level : null;
  const order = Array.isArray(incoming?.levels) ? incoming.levels : [];
  if (!level || !order.includes(level)) return storedLevel ? { level: storedLevel } : null;
  if (!storedLevel) return { level };
  const storedRank = order.indexOf(storedLevel);
  // Unknown to the order (renamed by an admin since): the stored one stays.
  if (storedRank === -1) return { level: storedLevel };
  return { level: order.indexOf(level) > storedRank ? level : storedLevel };
}

function applyChatPatch(chat, patch) {
  const next = { ...chat };
  for (const [key, value] of Object.entries(patch || {})) {
    if (PROTECTED_CHAT_FIELDS.has(key) || value === undefined) continue;
    next[key] = value;
  }
  // `Object.entries` does not see symbol keys, so the retired ids need
  // carrying by hand. A symbol rather than a field name precisely because it
  // must never reach the stored document — `JSON.stringify` ignores it, so
  // `_writeChat` can hand the object straight to `put`.
  if (patch?.[RETIRED_RUN_IDS]?.length) {
    next[RETIRED_RUN_IDS] = [...(next[RETIRED_RUN_IDS] || []), ...patch[RETIRED_RUN_IDS]];
  }
  if ('title' in patch) next.title = normalizeTitle(next.title);
  // How sensitive the chat is only goes up (automatic model routing): a turn's
  // level is merged with the stored one by the order of `patch.sensitivity.levels`.
  if ('sensitivity' in patch) {
    const sensitivity = mergeSensitivity(chat.sensitivity, patch.sensitivity);
    if (sensitivity) next.sensitivity = sensitivity;
    else delete next.sensitivity;
  }
  // Settings merge rather than replace: a turn that mentioned only the
  // websearch toggle must not erase the style the chat was started with.
  if ('settings' in patch) {
    const incoming = normalizeChatSettings(patch.settings);
    const existing = normalizeChatSettings(chat.settings);
    const merged = { ...existing, ...incoming };
    next.settings = Object.keys(merged).length > 0 ? merged : null;
  } else {
    next.settings = normalizeChatSettings(chat.settings);
  }
  // Variables replace: a turn that sends them sends the whole set. One that
  // sends none leaves the stored ones, which is how a follow-up keeps them.
  const variables =
    ('variables' in patch ? normalizeChatVariables(patch.variables) : null) ||
    normalizeChatVariables(chat.variables);
  if (variables) next.variables = variables;
  else delete next.variables;
  // An unknown status is dropped rather than stored: the chat list renders it.
  if (!CHAT_STATUSES.includes(next.status)) next.status = chat.status || 'active';
  if (!Number.isFinite(next.messageCount)) next.messageCount = chat.messageCount || 0;
  next.hasUnseenActivity = next.hasUnseenActivity === true;
  next.runIds = normalizeRunIds(next.runIds);
  // A run that was ever active on this chat is a run the delete cascade owes
  // the ledger, whether or not a message from it ever landed.
  if (typeof next.activeRunId === 'string' && next.activeRunId) {
    const tracked = trackRunId(next.runIds, next.activeRunId);
    next.runIds = tracked.runIds;
    // Consumed and stripped by `_writeChat`; this function is pure, and the
    // overflow has to be written somewhere that survives.
    if (tracked.retired.length > 0) {
      next[RETIRED_RUN_IDS] = [...(next[RETIRED_RUN_IDS] || []), ...tracked.retired];
    }
  }
  return next;
}

/**
 * Normalize a stored transcript document.
 *
 * @param {unknown} data - Stored document body.
 * @returns {{version: number, messages: Object[]}}
 */
function toMessages(data) {
  const messages = Array.isArray(data?.messages) ? data.messages : [];
  const version = Number.isFinite(data?.version) ? data.version : CHAT_MESSAGES_VERSION;
  // Run ids that outgrew the chat document's own list; the delete cascade owes
  // the ledger these as much as the ones still on the chat.
  const retiredRunIds = Array.isArray(data?.retiredRunIds)
    ? data.retiredRunIds.filter(runId => typeof runId === 'string' && runId)
    : [];
  return { version, messages, retiredRunIds };
}

/**
 * Build the stored form of a message.
 *
 * The id is server-minted so the client can adopt a stable identity on
 * hydrate; the client's own exchange id is kept as `clientMessageId` so an
 * optimistic render can be reconciled instead of duplicated.
 *
 * @param {Object} message - Message as the materializer describes it.
 * @returns {Object} The message to store.
 */
function buildMessage(message = {}) {
  const content = typeof message.content === 'string' ? message.content : '';
  const stored = {
    id: typeof message.id === 'string' && message.id ? message.id : randomUUID(),
    role: typeof message.role === 'string' && message.role ? message.role : 'user',
    content: content.slice(0, MAX_MESSAGE_CHARS),
    ts: typeof message.ts === 'string' && message.ts ? message.ts : new Date().toISOString(),
    runId: typeof message.runId === 'string' && message.runId ? message.runId : null
  };
  // Said rather than done quietly: a reader that finds a message ending
  // mid-sentence should be able to tell that from one the model actually cut
  // short, and the original length is what makes the cap answerable to whoever
  // has to explain it.
  if (content.length > MAX_MESSAGE_CHARS) {
    stored.truncated = { at: MAX_MESSAGE_CHARS, originalLength: content.length };
  }
  // `messageId` is what the wire calls the client's exchange id; accept either
  // spelling so a caller holding the raw request field cannot lose it.
  const clientMessageId = message.clientMessageId ?? message.messageId;
  if (clientMessageId !== undefined && clientMessageId !== null) {
    stored.clientMessageId = String(clientMessageId);
  }
  for (const field of OPTIONAL_MESSAGE_FIELDS) {
    if (field === 'clientMessageId') continue;
    if (message[field] !== undefined && message[field] !== null) stored[field] = message[field];
  }
  Object.assign(stored, storableMessageExtras(message));
  return stored;
}

/**
 * The inference API's extra message fields in their storable form: the app
 * variables a user turn was rendered with (`variables`) and the rendered text
 * the model saw (`renderedContent`), and on an answer the validated
 * structured output (`output`) and the model identifier that produced it
 * (`model`). Each is
 * bounded the way `content` is — they come from a request or a model and are
 * read back for as long as the chat lives — and one that does not fit is left
 * out rather than stored cut in half.
 *
 * @param {Object} message - Message as the materializer describes it.
 * @returns {Object} The fields worth storing.
 */
export function storableMessageExtras(message = {}) {
  const out = {};
  const { variables, renderedContent, output, model } = message;
  if (variables && typeof variables === 'object' && !Array.isArray(variables)) {
    const kept = {};
    for (const [name, value] of Object.entries(variables).slice(0, MAX_STORED_VARIABLES)) {
      if (typeof value === 'string') kept[name] = value.slice(0, MAX_STORED_VARIABLE_CHARS);
    }
    out.variables = kept;
  }
  if (typeof renderedContent === 'string') {
    out.renderedContent = renderedContent.slice(0, MAX_MESSAGE_CHARS);
  }
  if (output !== undefined && output !== null) {
    try {
      const serialized = JSON.stringify(output);
      if (typeof serialized === 'string' && serialized.length <= MAX_MESSAGE_CHARS) {
        out.output = JSON.parse(serialized);
      }
    } catch {
      // Not serializable: nothing sensible to store.
    }
  }
  if (typeof model === 'string' && model) out.model = model.slice(0, MAX_MODEL_LABEL_CHARS);
  // How a user turn was entered. `voice` is the only value there is; audio is
  // never stored, this only lets the history mark the message as spoken.
  const metadata = {};
  if (message.metadata?.inputMode === 'voice') metadata.inputMode = 'voice';
  // A message sent to work until done (feature `goalRuns`): it is the goal, and
  // this is when it is done (`null`: the default condition).
  const goal = message.metadata?.goal;
  if (goal && typeof goal === 'object') {
    metadata.goal = {
      doneWhen:
        typeof goal.doneWhen === 'string' && goal.doneWhen
          ? goal.doneWhen.slice(0, MAX_GOAL_DONE_WHEN_CHARS)
          : null
    };
  }
  // The workflow whose filled-in form started the turn. The answers are the
  // run's inputs, and the text repeats them for the reader.
  const startedWorkflow = message.metadata?.workflowStart?.workflowId;
  if (message.role === 'user' && typeof startedWorkflow === 'string' && startedWorkflow) {
    metadata.workflowStart = { workflowId: startedWorkflow.slice(0, 200) };
  }
  if (Object.keys(metadata).length > 0) out.metadata = metadata;
  // The content guardrails the person overruled to send a user turn: names,
  // kinds and counts, and their reason; never the text that matched.
  if (message.role === 'user' && Array.isArray(message.guardrailOverrides)) {
    const overrides = storableOverrides(message.guardrailOverrides);
    if (overrides.length > 0) out.guardrailOverrides = overrides;
  }
  // Enforce mode of model routing: the person sent to a model not cleared for
  // the chat (`expert`, `dismiss` or `confirm`), with the level and reason.
  if (message.role === 'user' && message.clearanceOverride) {
    const clearance = storableClearanceOverride(message.clearanceOverride);
    if (clearance) out.clearanceOverride = clearance;
  }
  return out;
}

const CLEARANCE_OVERRIDE_KINDS = new Set(['expert', 'dismiss', 'confirm', 'approved']);

/**
 * A way out of a model that is not cleared, as a user message keeps it: the
 * kind, the chat's level, the model, the reason, the time and, for `dismiss`,
 * the soft rules set aside. Null for
 * anything else.
 *
 * @param {unknown} value
 * @returns {Object|null}
 */
export function storableClearanceOverride(value) {
  if (!value || typeof value !== 'object' || !CLEARANCE_OVERRIDE_KINDS.has(value.kind)) return null;
  const text = (field, max) =>
    typeof value[field] === 'string' && value[field] ? value[field].slice(0, max) : undefined;
  const out = { kind: value.kind };
  for (const [field, max] of [
    ['level', 64],
    ['modelId', 200],
    ['reason', 500],
    ['reviewId', 40],
    ['at', 40]
  ]) {
    const kept = text(field, max);
    if (kept) out[field] = kept;
  }
  // The soft rules this message set aside: the chat adds them up, the message
  // keeps which ones it was.
  if (value.kind === 'dismiss' && Array.isArray(value.rules)) {
    const rules = [
      ...new Set(value.rules.filter(id => typeof id === 'string' && id && id.length <= 64))
    ].slice(0, MAX_DISMISSED_RULES);
    if (rules.length > 0) out.rules = rules;
  }
  return out;
}

/** Most files MCP App views may save to one answer. */
export const MAX_VIEW_FILES_PER_MESSAGE = 20;

/** Most edited versions of files one answer keeps (Edit in draw.io). */
export const MAX_EDITED_FILES_PER_MESSAGE = 50;

/**
 * The last message whose artifacts hold this artifact.
 *
 * @param {Object[]} messages - Stored messages.
 * @param {string} artifactId - Artifact id.
 * @returns {Object|null}
 */
export function messageOfArtifact(messages, artifactId) {
  if (typeof artifactId !== 'string' || !artifactId) return null;
  for (let index = (messages?.length || 0) - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (
      Array.isArray(message?.artifacts) &&
      message.artifacts.some(artifact => artifact?.id === artifactId)
    ) {
      return message;
    }
  }
  return null;
}

/**
 * The versions of one file on an answer: the file itself (`rootId`) and every
 * file saved as an edited version of it, in the order the answer lists them.
 *
 * @param {Object} message - Stored message.
 * @param {string} rootId - The id of the file the versions start from.
 * @returns {Object[]} Artifact descriptors.
 */
export function versionsOfArtifact(message, rootId) {
  const artifacts = Array.isArray(message?.artifacts) ? message.artifacts : [];
  return artifacts.filter(
    artifact =>
      artifact?.id === rootId ||
      (artifact?.origin?.type === 'edited' && artifact.origin.from === rootId)
  );
}

/**
 * The last assistant message whose MCP App views hold this call of this tool.
 *
 * @param {Object[]} messages - Stored messages.
 * @param {{callId: string, toolId: string}} view
 * @returns {Object|null}
 */
export function messageOfView(messages, { callId, toolId }) {
  if (typeof callId !== 'string' || !callId || typeof toolId !== 'string') return null;
  for (let index = (messages?.length || 0) - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (message?.role !== 'assistant' || !Array.isArray(message.mcpApps)) continue;
    if (message.mcpApps.some(view => view?.callId === callId && view?.toolId === toolId)) {
      return message;
    }
  }
  return null;
}

/**
 * Artifact ids referenced by a slice of the transcript.
 *
 * A message carries descriptors, not payloads, so this is what has to be
 * removed from {@link CHAT_ARTIFACTS_NAMESPACE} when the messages themselves
 * go — a truncating edit, the per-chat message cap, or a delete.
 *
 * @param {Object[]} messages - Stored messages.
 * @returns {string[]} Artifact ids, without duplicates.
 */
export function artifactIdsOfMessages(messages) {
  const ids = new Set();
  for (const message of messages || []) {
    for (const artifact of Array.isArray(message?.artifacts) ? message.artifacts : []) {
      if (typeof artifact?.id === 'string' && artifact.id) ids.add(artifact.id);
    }
  }
  return [...ids];
}

/**
 * Uploaded file ids referenced by a slice of the transcript.
 *
 * @param {Object[]} messages - Stored messages.
 * @returns {string[]} File ids, without duplicates.
 */
export function fileIdsOfMessages(messages) {
  const ids = new Set();
  for (const message of messages || []) {
    for (const attachment of Array.isArray(message?.attachments) ? message.attachments : []) {
      if (typeof attachment?.id === 'string' && attachment.id) ids.add(attachment.id);
    }
  }
  return [...ids];
}

/**
 * The stored answer of a run: its assistant message after the run's last user
 * message. A turn that paused for an approval and is continued under the same
 * run id can have stored text at the pause; that text answers the question
 * before the continuation, not the continuation itself.
 *
 * @param {Object[]} messages - Stored transcript.
 * @param {string} runId - Run whose answer to find.
 * @returns {Object|null}
 */
export function answerOfRun(messages, runId) {
  let answer = null;
  for (const message of messages || []) {
    if (message?.runId !== runId) continue;
    if (message.role === 'user') answer = null;
    else if (message.role === 'assistant' && !answer) answer = message;
  }
  return answer;
}

/**
 * Index of the last stored message belonging to a run, or -1 when it wrote
 * none.
 *
 * @param {Object[]} messages - Stored transcript.
 * @param {string} runId - Run to locate.
 * @returns {number}
 */
function lastIndexOfRun(messages, runId) {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    if (messages[index]?.runId === runId) return index;
  }
  return -1;
}

/**
 * Order chats newest-first, breaking ties on id so paging is deterministic.
 *
 * @param {{lastMessageAt?: string, id: string}} a
 * @param {{lastMessageAt?: string, id: string}} b
 * @returns {number}
 */
function compareChatsDesc(a, b) {
  const left = a.lastMessageAt || '';
  const right = b.lastMessageAt || '';
  if (left !== right) return left < right ? 1 : -1;
  if (a.id === b.id) return 0;
  return a.id < b.id ? -1 : 1;
}

/**
 * Encode the paging cursor. It carries the sort position rather than an
 * offset, so a chat that moves to the top between two pages cannot make the
 * next page repeat or skip an entry.
 *
 * @param {{lastMessageAt?: string, id: string}} chat - Last chat of the page.
 * @returns {string}
 */
function encodeCursor(chat) {
  const payload = JSON.stringify({ t: chat.lastMessageAt || '', i: chat.id });
  return Buffer.from(payload, 'utf8').toString('base64url');
}

/**
 * Decode a paging cursor.
 *
 * @param {string} cursor - Cursor from a previous page.
 * @returns {{lastMessageAt: string, id: string}}
 * @throws {StorageError} Code `INVALID_CURSOR` for anything this store did not
 *   issue — never silently restarting the listing, which would make a paging
 *   loop repeat forever.
 */
function decodeCursor(cursor) {
  try {
    const parsed = JSON.parse(Buffer.from(String(cursor), 'base64url').toString('utf8'));
    if (typeof parsed?.t === 'string' && typeof parsed?.i === 'string') {
      return { lastMessageAt: parsed.t, id: parsed.i };
    }
  } catch {
    // Fall through to the single error below: a malformed cursor and a
    // well-formed cursor carrying the wrong shape are the same mistake.
  }
  throw new StorageError('Invalid chat list cursor', { code: 'INVALID_CURSOR' });
}

/**
 * Clamp a requested page size instead of rejecting it.
 *
 * @param {unknown} limit - Requested size.
 * @returns {number}
 */
function clampPageSize(limit) {
  const parsed = Number(limit);
  if (!Number.isFinite(parsed) || parsed < 1) return DEFAULT_PAGE_SIZE;
  return Math.min(Math.floor(parsed), MAX_PAGE_SIZE);
}

/**
 * Durable chat storage.
 */
export class ChatRepository {
  /**
   * @param {Object} [options]
   * @param {import('../../storage/DocumentStore.js').DocumentStore|null} [options.documents]
   *   Document facet; null makes every method a no-op.
   * @param {import('../../storage/LockManager.js').LockManager|null} [options.locks]
   *   Lock facet; null makes every method a no-op, because an unlocked
   *   read-modify-write is not a degraded mode, it is data loss.
   * @param {Object} [options.logger] - Logger; defaults to the shared one.
   * @param {import('../artifacts/ArtifactRepository.js').ArtifactRepository} [options.artifacts]
   *   Where what a turn produced is stored. Injected rather than imported at
   *   use so a test can drive the transcript without a payload store, and
   *   resolved lazily so this module does not fix the provider at construction.
   * @param {import('./ChatEvidenceRepository.js').ChatEvidenceRepository} [options.evidence]
   *   Where the answers' evidence records live; the shared one when not given.
   * @param {import('./ChatShareRepository.js').ChatShareRepository} [options.shares]
   *   Where a chat's share links are stored; asked which artifacts a link
   *   still hands out before a truncating write deletes them. Built over the
   *   same two facets as this repository when not given, so the two always
   *   read the same provider.
   */
  constructor({
    documents = null,
    locks = null,
    logger: log,
    maxMessages = null,
    artifacts = null,
    files = null,
    evidence = null,
    shares = null,
    checkpoints = null
  } = {}) {
    this.documents = documents || null;
    this.locks = locks || null;
    this.logger = log || logger;
    this._artifacts = artifacts;
    this._files = files;
    this._evidence = evidence;
    this._shares = shares;
    this._checkpoints = checkpoints;
    /**
     * Messages one chat may keep, or null for "ask the platform config".
     * Resolved per write rather than captured here, so an admin who lowers it
     * does not have to restart the server for it to take effect.
     */
    this._maxMessages = maxMessages;
    /**
     * One owner's loaded chat set, held for {@link OWNER_CHATS_TTL_MS} so a
     * cursor walk does not repeat it. Keyed by owner; entries are patched by
     * `_rememberOwnerChat` / `_forgetOwnerChat` whenever this process changes
     * what a listing shows.
     * @type {Map<string, {at: number, chats: Object[], pending?: Promise<Object[]>}>}
     */
    this._ownerChats = new Map();
  }

  /**
   * The artifact store this chat's payloads live in.
   *
   * Public because the materializer writes through it: one place decides
   * which store a chat's artifacts use, and it is this repository.
   *
   * @returns {import('../artifacts/ArtifactRepository.js').ArtifactRepository}
   */
  artifactStore() {
    return this._artifacts || getArtifactRepository();
  }

  /**
   * The chat-file store this chat's uploaded files live in.
   *
   * @returns {import('../chatFiles/ChatFileRepository.js').ChatFileRepository}
   */
  fileStore() {
    return this._files || getChatFileRepository();
  }

  /**
   * The evidence store of this repository's chats.
   *
   * @returns {import('./ChatEvidenceRepository.js').ChatEvidenceRepository}
   */
  evidenceStore() {
    return this._evidence || getChatEvidenceRepository();
  }

  /**
   * The compaction checkpoint store of this repository's chats (#3192).
   *
   * @returns {ChatCheckpointStore}
   */
  checkpointStore() {
    return (
      this._checkpoints ||
      new ChatCheckpointStore({
        documents: this.documents,
        blobs: readFacet(getStorage(), 'blobs')
      })
    );
  }

  /**
   * The share store of this repository's chats.
   *
   * @returns {import('./ChatShareRepository.js').ChatShareRepository}
   */
  shareStore() {
    if (!this._shares) {
      this._shares = new ChatShareRepository({
        documents: this.documents,
        locks: this.locks,
        logger: this.logger
      });
    }
    return this._shares;
  }

  /**
   * The artifact scope of one chat — what everything its turns produced is
   * filed under, and what a delete empties.
   *
   * @param {string} chatId - Chat id.
   * @returns {{type: string, id: string}}
   */
  artifactScope(chatId) {
    return { type: 'chat', id: chatId };
  }

  /**
   * The uploaded-file scope of one chat.
   *
   * @param {string} chatId - Chat id.
   * @returns {{type: string, id: string}}
   */
  fileScope(chatId) {
    return { type: 'chat', id: chatId };
  }

  /**
   * How many messages this chat may keep; `<= 0` means no cap.
   *
   * @returns {number}
   * @private
   */
  _messageCap() {
    if (this._maxMessages !== null) return this._maxMessages;
    return chatMessageCap();
  }

  /**
   * Whether this repository can actually store anything.
   *
   * @returns {boolean}
   */
  isAvailable() {
    return Boolean(this.documents && this.locks);
  }

  /**
   * Whether an operation on this chat can reach storage at all.
   *
   * @param {string} chatId - Chat id.
   * @param {string} operation - Method name, for the log line.
   * @returns {boolean}
   * @private
   */
  _usable(chatId, operation) {
    if (!this.isAvailable()) return false;
    if (!isPersistableChatId(chatId)) {
      this.logger.debug?.('Chat id is not storable; skipping persistence', {
        component: COMPONENT,
        operation,
        chatId: String(chatId).slice(0, 64)
      });
      return false;
    }
    return true;
  }

  /**
   * Run `fn` while holding this chat's lock.
   *
   * The lock is never bypassed on timeout: a {@link LockTimeoutError} carries
   * `httpStatus` 503 and reaches the caller unchanged, because the alternative
   * — writing without it — loses one of two concurrent turns.
   *
   * @param {string} chatId - Chat id.
   * @param {() => Promise<T>} fn - Critical section.
   * @returns {Promise<T>}
   * @template T
   * @private
   */
  _withChatLock(chatId, fn) {
    return this.locks.withLock(`chat:${chatId}`, fn, LOCK_OPTIONS);
  }

  /**
   * Read a chat without taking the lock — for use inside one.
   *
   * @param {string} chatId - Chat id.
   * @returns {Promise<Object|null>}
   * @private
   */
  async _readChat(chatId) {
    return toChat(await this.documents.get(CHATS_NAMESPACE, chatId));
  }

  /**
   * Read a chat together with the etag to write it back against.
   *
   * Every read-modify-write inside the chat lock goes through this rather than
   * {@link ChatRepository#_readChat}, so the write can be conditional on the
   * document not having moved since. The lock is meant to make that impossible;
   * a lease whose holder went quiet for longer than its TTL is evicted while
   * still running, and that is precisely when two sections overlap and the
   * later write silently discards the earlier one.
   *
   * A chat that does not exist yields `null`, which `put` reads as create-only
   * — so a concurrent create loses instead of being overwritten.
   *
   * @param {string} chatId - Chat id.
   * @returns {Promise<{chat: Object|null, etag: string|null}>}
   * @private
   */
  async _loadChat(chatId) {
    const doc = await this.documents.get(CHATS_NAMESPACE, chatId);
    return { chat: toChat(doc), etag: doc ? doc.etag : null };
  }

  /**
   * Write a chat without taking the lock — for use inside one.
   *
   * @param {Object} chat - Complete chat document.
   * @returns {Promise<Object>} The stored chat.
   * @private
   */
  async _writeChat(chat, etag) {
    // Required rather than defaulted: an omitted etag would write
    // unconditionally, which is the exact failure this guards — silent, and
    // indistinguishable from a correct write until an update goes missing.
    if (etag === undefined) {
      throw new StorageError('_writeChat needs the etag the matching read returned', {
        code: 'INVALID_ARGUMENT'
      });
    }
    // Before the chat is shortened, not after: if this throws, `runIds` still
    // holds the ids and the next write tries again. The other order loses them.
    const retired = chat[RETIRED_RUN_IDS];
    if (retired?.length) await this._retireRunIds(chat.id, chat.ownerId, retired);
    // The tokens of the calls made since the last write go with this one.
    const waiting = takePending(chat.id);
    let doc;
    try {
      const counted = waiting
        ? {
            ...chat,
            tokenUsage: await countedTokenUsage(chat, waiting, {
              getMessages: async id => (await this._readMessages(id)).messages,
              getChat: async id => (await this._loadChat(id)).chat
            })
          }
        : chat;
      doc = await this.documents.put(CHATS_NAMESPACE, chat.id, counted, {
        ownerId: chat.ownerId,
        etag
      });
    } catch (error) {
      restorePending(chat.id, waiting);
      throw error;
    }
    // The single funnel for every change a listing can show — create, rename,
    // a turn moving the chat to the top, the unseen flag — so the memo is
    // brought up to date here rather than at each of them.
    const stored = toChat(doc);
    this._rememberOwnerChat(chat.ownerId, stored);
    return stored;
  }

  /**
   * Store the tokens counted for a chat that no other write took along
   * (`chatTokenUsage.js`). A chat that is not stored keeps them waiting.
   *
   * @param {string} chatId - Chat id.
   * @returns {Promise<void>}
   */
  async writeTokenUsage(chatId) {
    if (!this._usable(chatId, 'writeTokenUsage')) return;
    await this._withChatLock(chatId, async () => {
      const { chat, etag } = await this._loadChat(chatId);
      if (chat) await this._writeChat(chat, etag);
    });
  }

  /**
   * Read a transcript without taking the lock — for use inside one.
   *
   * @param {string} chatId - Chat id.
   * @returns {Promise<{version: number, messages: Object[]}>}
   * @private
   */
  async _readMessages(chatId) {
    const doc = await this.documents.get(CHAT_MESSAGES_NAMESPACE, chatId);
    return toMessages(doc?.data);
  }

  /**
   * Read a transcript together with the etag to write it back against. Same
   * reasoning as {@link ChatRepository#_loadChat}.
   *
   * @param {string} chatId - Chat id.
   * @returns {Promise<{stored: Object, etag: string|null}>}
   * @private
   */
  async _loadMessages(chatId) {
    const doc = await this.documents.get(CHAT_MESSAGES_NAMESPACE, chatId);
    return { stored: toMessages(doc?.data), etag: doc ? doc.etag : null };
  }

  /**
   * Write a transcript without taking the lock — for use inside one.
   *
   * @param {string} chatId - Chat id.
   * @param {string|null} ownerId - Owner, mirrored from the chat document so
   *   the transcript is reachable by the same owner index.
   * @param {Object[]} messages - Complete message list.
   * @returns {Promise<{version: number, messages: Object[]}>}
   * @private
   */
  async _writeMessages(chatId, { ownerId, messages, retiredRunIds, etag }) {
    if (etag === undefined) {
      throw new StorageError('_writeMessages needs the etag the matching read returned', {
        code: 'INVALID_ARGUMENT'
      });
    }
    const body = { version: CHAT_MESSAGES_VERSION, messages };
    if (retiredRunIds?.length) body.retiredRunIds = retiredRunIds;
    await this.documents.put(CHAT_MESSAGES_NAMESPACE, chatId, body, { ownerId, etag });
    return body;
  }

  /**
   * Move run ids that fell off the chat document onto the transcript.
   *
   * Called from inside the chat lock, and only when something actually
   * overflowed — a chat under {@link MAX_TRACKED_RUN_IDS} never pays for this.
   *
   * @param {string} chatId - Chat id.
   * @param {string|null} ownerId - Owner, mirrored onto the transcript.
   * @param {string[]} retired - Ids leaving the chat document.
   * @returns {Promise<void>}
   * @private
   */
  async _retireRunIds(chatId, ownerId, retired) {
    const { stored, etag } = await this._loadMessages(chatId);
    const kept = [...stored.retiredRunIds];
    for (const runId of retired) {
      if (!kept.includes(runId)) kept.push(runId);
    }
    if (kept.length > MAX_RETIRED_RUN_IDS) {
      const dropped = kept.length - MAX_RETIRED_RUN_IDS;
      kept.splice(0, dropped);
      // Said out loud: past this point the cascade cannot reach those runs, and
      // the ledger's own retention is the only thing that will.
      this.logger.warn('Chat has more runs than its delete cascade can track', {
        component: COMPONENT,
        chatId,
        dropped,
        cap: MAX_RETIRED_RUN_IDS
      });
    }
    await this._writeMessages(chatId, {
      ownerId,
      messages: stored.messages,
      retiredRunIds: kept,
      etag
    });
  }

  /**
   * One chat's metadata.
   *
   * @param {string} chatId - Chat id.
   * @returns {Promise<Object|null>} The chat, or null when it does not exist
   *   or storage is unavailable.
   */
  async getChat(chatId) {
    if (!this._usable(chatId, 'getChat')) return null;
    return this._readChat(chatId);
  }

  /**
   * Walk an owner's chats out of the store.
   *
   * @param {string} ownerId - Owning principal id.
   * @returns {Promise<Object[]>} Chats in store (key) order.
   * @private
   */
  async _loadOwnerChats(ownerId) {
    const cached = this._ownerChats.get(ownerId);
    if (cached && Date.now() - cached.at < OWNER_CHATS_TTL_MS) return cached.chats;
    if (cached?.pending) return cached.pending;

    // Stored only while this load is still the one the memo is waiting for: a
    // write of this process drops a pending entry (`_updateOwnerChats`), and
    // a snapshot read before that write must not be put back over it.
    const isCurrent = () => this._ownerChats.get(ownerId)?.pending === pending;
    const pending = this._scanOwnerChats(ownerId)
      .then(chats => {
        if (isCurrent()) this._ownerChats.set(ownerId, { at: Date.now(), chats });
        return chats;
      })
      .catch(error => {
        if (isCurrent()) this._ownerChats.delete(ownerId);
        throw error;
      });
    // Concurrent callers share one walk: the sidebar and the history page ask
    // within the same tick often enough to matter.
    this._ownerChats.set(ownerId, { at: 0, chats: cached?.chats ?? [], pending });
    return pending;
  }

  /**
   * Page an owner's kept chats out of the store, without the memo.
   *
   * Temporary chats and sub-agent chats are skipped as they are read
   * (`isListableChat`), and they do not count towards {@link MAX_OWNER_CHATS}:
   * an owner with many short-lived incognito or compare-mode chats, or with
   * chats that delegated a lot, must not have them crowd kept chats out of the
   * listing. The listing is the only reader, and it never shows them.
   *
   * @param {string} ownerId - Owning principal id.
   * @returns {Promise<Object[]>} The owner's kept chats, in key order.
   * @private
   */
  async _scanOwnerChats(ownerId) {
    const chats = [];
    for await (const doc of walkDocuments(this.documents, CHATS_NAMESPACE, {
      ownerId,
      limit: OWNER_PAGE_SIZE
    })) {
      const chat = toChat(doc);
      if (isListableChat(chat)) chats.push(chat);
      if (chats.length >= MAX_OWNER_CHATS) break;
    }
    return chats;
  }

  /**
   * Put a chat this process just wrote into its owner's memoized chat set.
   *
   * A write this process made must be visible to its own next read — the
   * client sends the turn and then reloads the list, and answering that from a
   * five-second-old snapshot would show them a chat they just renamed under
   * its old title. Dropping the memo did that too, but then every turn of an
   * active user re-read all their chats; the write already holds the new
   * version, so it replaces the old one in place (or is added, or — a
   * temporary or sub-agent chat, which is never listed — left out).
   *
   * While a load is in flight the memo is dropped instead: that load may
   * have read the chat before this write, and would store the old version.
   *
   * @param {string|null|undefined} ownerId - Owner whose listing changed.
   * @param {Object|null} chat - The chat as stored.
   * @returns {void}
   * @private
   */
  _rememberOwnerChat(ownerId, chat) {
    if (!ownerId || !chat) return;
    this._updateOwnerChats(ownerId, chat.id, isListableChat(chat) ? chat : null);
  }

  /**
   * Take a chat this process just deleted out of its owner's memoized chat
   * set; same reasoning as {@link ChatRepository#_rememberOwnerChat}.
   *
   * @param {string|null|undefined} ownerId - Owner whose listing changed.
   * @param {string} chatId - The deleted chat.
   * @returns {void}
   * @private
   */
  _forgetOwnerChat(ownerId, chatId) {
    if (ownerId) this._updateOwnerChats(ownerId, chatId, null);
  }

  /**
   * Replace (or remove, with `chat` null) one chat in an owner's memo, or
   * drop the memo when it cannot be patched safely.
   *
   * @param {string} ownerId - Owner.
   * @param {string} chatId - Chat id.
   * @param {Object|null} chat - New version, or null to remove it.
   * @returns {void}
   * @private
   */
  _updateOwnerChats(ownerId, chatId, chat) {
    const cached = this._ownerChats.get(ownerId);
    if (!cached) return;
    if (cached.pending || Date.now() - cached.at >= OWNER_CHATS_TTL_MS) {
      this._ownerChats.delete(ownerId);
      return;
    }
    // A new array: a caller may still be iterating (or sorting) the old one.
    const chats = cached.chats.filter(existing => existing.id !== chatId);
    if (chat) chats.push(chat);
    this._ownerChats.set(ownerId, { at: cached.at, chats });
  }

  /**
   * One page of an owner's chats, newest activity first.
   *
   * **How this scales, honestly.** `DocumentStore.list` orders by key and only
   * the owner filter is index-backed, so there is no stored order by
   * `lastMessageAt`. This loads the owner's chat documents (an indexed
   * directory read plus one small read per chat), sorts them in memory and
   * then pages. `platform.chats.maxChatsPerUser` — 200 by default — is what
   * keeps that bounded, and {@link MAX_OWNER_CHATS} bounds it even when
   * retention is switched off. Past that bound only the first 1000 chats in
   * ascending key order are loaded, and since chat ids are random uuids that
   * slice is unrelated to recency: an owner over the bound has chats that this
   * listing simply cannot see, whatever their activity. A database-backed
   * provider will answer this with an index instead, and this method should
   * shrink to a query then.
   *
   * @param {string} ownerId - Owning principal id.
   * @param {Object} [options]
   * @param {number} [options.limit=30] - Page size, clamped to 100.
   * @param {string|null} [options.cursor=null] - Cursor from a previous page.
   * @returns {Promise<{items: Object[], nextCursor: string|null}>} The chat
   *   objects are shared with the owner memo: read them, never mutate them.
   * @throws {StorageError} Code `INVALID_CURSOR` for a cursor this store did
   *   not issue.
   */
  async listChats(ownerId, { limit = DEFAULT_PAGE_SIZE, cursor = null } = {}) {
    if (!this.isAvailable() || !ownerId) return { items: [], nextCursor: null };
    const pageSize = clampPageSize(limit);
    const after = cursor ? decodeCursor(cursor) : null;

    // A temporary chat is stored like any other but never listed: it is the
    // conversation its owner asked not to keep (`_scanOwnerChats` skips it).
    const sorted = (await this._loadOwnerChats(ownerId)).sort(compareChatsDesc);
    const remaining = after ? sorted.filter(chat => compareChatsDesc(chat, after) > 0) : sorted;
    const items = remaining.slice(0, pageSize);
    const nextCursor =
      items.length > 0 && remaining.length > items.length ? encodeCursor(items.at(-1)) : null;
    return { items, nextCursor };
  }

  /**
   * An owner's kept chats that use a project, newest activity first: the ones
   * that have it attached (`attachedProjectIds`) and, with `inside`, the ones that
   * run inside it (`projectId`). What the page of a project lists for someone who
   * reads only their own chats there (from the catalog). Only the owner's own chats
   * are walked, so nobody else's conversation can come up here.
   *
   * @param {string} ownerId - Owning principal id.
   * @param {string} projectId - The project.
   * @param {{inside?: boolean}} [options] - Include the chats that run inside it.
   * @returns {Promise<Object[]>} The owner's chats that use the project.
   */
  async listChatsUsingProject(ownerId, projectId, { inside = false } = {}) {
    if (!this.isAvailable() || !ownerId || !projectId) return [];
    return (await this._loadOwnerChats(ownerId))
      .filter(
        chat =>
          (inside && chat.projectId === projectId) ||
          (Array.isArray(chat.attachedProjectIds) && chat.attachedProjectIds.includes(projectId))
      )
      .sort(compareChatsDesc);
  }

  /**
   * How many stored chat documents an owner has — temporary chats included,
   * unlike {@link listChats} — bounded at `MAX_OWNER_CHATS`.
   *
   * @param {string} ownerId - Owning principal id.
   * @returns {Promise<number>}
   */
  async countChats(ownerId) {
    if (!this.isAvailable() || !ownerId) return 0;
    let count = 0;
    for await (const _doc of walkDocuments(this.documents, CHATS_NAMESPACE, {
      ownerId,
      includeData: false,
      limit: OWNER_PAGE_SIZE
    })) {
      count += 1;
      if (count >= MAX_OWNER_CHATS) break;
    }
    return count;
  }

  /**
   * Return this chat, creating it when it does not exist yet.
   *
   * An existing chat is returned untouched — including one owned by somebody
   * else. Ownership is decided by `chatAccess.authorizeChat` before the write
   * path runs; silently re-owning a chat here would turn a missing check into
   * data theft rather than a 404.
   *
   * @param {Object} options
   * @param {string} options.chatId - Chat id.
   * @param {string} options.ownerId - Run principal that owns the chat.
   * @param {string} options.identityMode - Identity mode `ownerId` was
   *   resolved in; stored so the owner still matches after an admin changes
   *   `platform.runLog.identityMode`.
   * @param {string} [options.appId] - App the chat belongs to.
   * @param {string} [options.modelId] - Model the chat last used.
   * @param {Object} [options.settings] - Answering settings of the opening turn.
   * @param {string} [options.title] - Initial title; the first user message
   *   supplies one when this is empty.
   * @param {Object} [options.origin] - How the chat came about:
   *   `{ createdVia: 'ui'|'responses-api', clientId? }`.
   * @param {Object} [options.metadata] - Caller-defined key/value pairs (the
   *   Conversations API's `metadata`).
   * @param {boolean} [options.temporary=false] - Store the chat as temporary:
   *   never listed or shared, and removed by the retention sweep a day (by
   *   default) after its last activity. Only a new chat takes it — an existing
   *   one stays what it was created as.
   * @param {string} [options.parentChatId] - Creates the chat as a sub-agent
   *   chat of this parent (`kind: 'delegate'`): hidden from every listing and
   *   deleted with the parent. Use {@link ChatRepository#ensureDelegateChat},
   *   which also records the chat on its parent.
   * @param {{version?: number|null, kind?: string}} [options.agent] - The chat is a chat of
   *   the agent `appId` (feature `agents`): which version it started with and its kind
   *   (`conversation`, `scheduled`, `handoff`). A new chat whose app is an agent is always
   *   recorded as one, `conversation` when nothing else is said.
   * @param {Object} [options.handoff] - The chat goes on with a conversation handed over to the
   *   agent (`agentHandoff.handoffField`): where it came from, never the transcript. Only for a
   *   new agent chat of kind `handoff`.
   * @returns {Promise<Object|null>} The chat, or null when it cannot be stored.
   */
  async ensureChat({
    chatId,
    ownerId,
    identityMode,
    appId,
    modelId,
    settings,
    title,
    origin,
    metadata,
    temporary = false,
    parentChatId = null,
    agent = null,
    handoff = null
  } = {}) {
    if (!this._usable(chatId, 'ensureChat') || !ownerId) return null;
    const agentField = isAgentId(appId)
      ? {
          id: appId,
          version: Number.isInteger(agent?.version) ? agent.version : null,
          kind: ['conversation', 'scheduled', 'handoff'].includes(agent?.kind)
            ? agent.kind
            : 'conversation'
        }
      : null;
    const hasParent = typeof parentChatId === 'string' && parentChatId !== '';
    if (hasParent && (!isPersistableChatId(parentChatId) || parentChatId === chatId)) return null;
    // Nearly every turn finds its chat: answer that from a plain read, without
    // the lock. The chat may change or go right after either way — the lock
    // only ever covered the read — and a turn whose chat was deleted meanwhile
    // gets null from `appendMessage`. Only a create needs the lock.
    const found = await this._readChat(chatId);
    if (found) return found;
    return this._withChatLock(chatId, async () => {
      const { chat: existing, etag } = await this._loadChat(chatId);
      if (existing) return existing;
      const now = new Date().toISOString();
      return this._writeChat(
        {
          id: chatId,
          ownerId: String(ownerId),
          identityMode: identityMode || 'default',
          appId: appId || null,
          modelId: modelId || null,
          settings: normalizeChatSettings(settings),
          title: normalizeTitle(title),
          titleSetByUser: false,
          createdAt: now,
          lastMessageAt: now,
          messageCount: 0,
          activeRunId: null,
          hasUnseenActivity: false,
          status: 'active',
          runIds: [],
          ...(temporary === true ? { temporary: true } : {}),
          ...(hasParent ? { kind: DELEGATE_CHAT_KIND, parentChatId } : {}),
          ...(agentField && !hasParent ? { agent: agentField } : {}),
          ...(agentField?.kind === 'handoff' && !hasParent && handoff && typeof handoff === 'object'
            ? { handoff: { ...handoff } }
            : {}),
          ...(origin && typeof origin === 'object' ? { origin: { ...origin } } : {}),
          ...(metadata && typeof metadata === 'object' ? { metadata: { ...metadata } } : {})
        },
        etag
      );
    });
  }

  /**
   * Create the hidden chat a sub-agent works in, and record it on its parent
   * chat so that deleting the parent deletes it (#3196).
   *
   * The parent is written first, under its lock: a parent deleted in between
   * leaves at worst a sub-agent chat nobody records, which the age rule of the
   * retention sweep removes. A sub-agent chat has the parent's owner and
   * identity mode, is never temporary, and cannot itself have sub-agent chats
   * (depth 1).
   *
   * @param {Object} options - As {@link ChatRepository#ensureChat}, plus:
   * @param {string} options.parentChatId - The chat the sub-agent works for.
   * @returns {Promise<Object|null>} The sub-agent chat, or null when the parent
   *   does not exist, is owned by somebody else, is itself a sub-agent chat, or
   *   cannot be stored.
   */
  async ensureDelegateChat({ parentChatId, chatId, ownerId, ...rest } = {}) {
    if (!this._usable(chatId, 'ensureDelegateChat') || !ownerId) return null;
    if (!isPersistableChatId(parentChatId) || parentChatId === chatId) return null;
    const parent = await this._withChatLock(parentChatId, async () => {
      const { chat: existing, etag } = await this._loadChat(parentChatId);
      if (existing?.ownerId !== String(ownerId) || isDelegateChat(existing)) {
        return null;
      }
      const recorded = Array.isArray(existing.delegateChatIds) ? existing.delegateChatIds : [];
      if (recorded.includes(chatId)) return existing;
      const delegateChatIds = [...recorded, chatId].slice(-MAX_DELEGATE_CHAT_IDS);
      noteSubAgent(parentChatId);
      return this._writeChat({ ...applyChatPatch(existing, {}), delegateChatIds }, etag);
    });
    if (!parent) return null;
    return this.ensureChat({
      ...rest,
      chatId,
      ownerId: parent.ownerId,
      identityMode: parent.identityMode,
      temporary: false,
      parentChatId
    });
  }

  /**
   * Record where the sub-agent of a sub-agent chat stands (`delegate`): its
   * run, its parent's run, its state, when it started and ended, its report
   * and the count of open questions. What `GET /api/chats/{chatId}/delegates`
   * lists. Only a sub-agent chat takes it.
   *
   * @param {string} chatId - The sub-agent chat.
   * @param {Object} delegate - `{ runId, parentRunId, state, reason?, startedAt, endedAt?, reportId?, reportName?, openQuestions?, background? }`
   * @returns {Promise<Object|null>} The chat, or null when it is not a sub-agent chat.
   */
  async recordDelegate(chatId, delegate = {}) {
    if (!this._usable(chatId, 'recordDelegate')) return null;
    return this._withChatLock(chatId, async () => {
      const { chat: existing, etag } = await this._loadChat(chatId);
      if (!existing || !isDelegateChat(existing)) return null;
      const record = {
        runId: String(delegate.runId || ''),
        parentRunId: String(delegate.parentRunId || ''),
        state: String(delegate.state || 'running'),
        ...(typeof delegate.reason === 'string' && delegate.reason
          ? { reason: delegate.reason.slice(0, 50) }
          : {}),
        startedAt: delegate.startedAt || existing.delegate?.startedAt || null,
        endedAt: delegate.endedAt || null,
        reportId: delegate.reportId || null,
        reportName: delegate.reportName || null,
        openQuestions: Number.isInteger(delegate.openQuestions) ? delegate.openQuestions : null,
        // It runs on after its parent's answer (`delegate` with `background: true`).
        ...(delegate.background === true || existing.delegate?.background === true
          ? { background: true }
          : {})
      };
      return this._writeChat({ ...applyChatPatch(existing, {}), delegate: record }, etag);
    });
  }

  /**
   * An owner's stored chats that no listing shows: temporary chats and
   * sub-agent chats (`isListableChat`). What deleting a user removes after the
   * listed ones.
   *
   * @param {string} ownerId - Owning principal id.
   * @returns {Promise<Object[]>} Bounded at {@link MAX_OWNER_CHATS}.
   */
  async listHiddenChats(ownerId) {
    if (!this.isAvailable() || !ownerId) return [];
    const chats = [];
    for await (const doc of walkDocuments(this.documents, CHATS_NAMESPACE, {
      ownerId,
      limit: OWNER_PAGE_SIZE
    })) {
      const chat = toChat(doc);
      if (chat && !isListableChat(chat)) chats.push(chat);
      if (chats.length >= MAX_OWNER_CHATS) break;
    }
    return chats;
  }

  /**
   * Claim a chat for a run: make `runId` its active run, unless another run
   * still holds it.
   *
   * Turns from the chat UI supersede one another; the inference API refuses a
   * second concurrent turn instead. The check and the claim happen inside the
   * chat's own lock, so two requests cannot both see an idle chat and both
   * start. `isBusy` decides whether the run on record is still alive — a chat
   * left `running` by a process that died must not stay locked forever.
   *
   * @param {string} chatId - Chat id.
   * @param {string} runId - Run claiming the chat.
   * @param {Object} [options]
   * @param {(chat: Object) => boolean} [options.isBusy] - Whether the chat's
   *   current active run is still in flight.
   * @param {Object} [options.patch] - Further fields to apply with the claim.
   * @returns {Promise<{claimed: boolean, chat: Object|null}>} `chat` is null
   *   when the chat does not exist or cannot be stored.
   */
  async claimRun(chatId, runId, { isBusy = () => true, patch = {} } = {}) {
    if (!this._usable(chatId, 'claimRun')) return { claimed: false, chat: null };
    return this._withChatLock(chatId, async () => {
      const { chat: existing, etag } = await this._loadChat(chatId);
      if (!existing) return { claimed: false, chat: null };
      const held =
        existing.status === 'running' &&
        typeof existing.activeRunId === 'string' &&
        existing.activeRunId &&
        existing.activeRunId !== runId;
      if (held && isBusy(existing)) return { claimed: false, chat: existing };
      const chat = await this._writeChat(
        applyChatPatch(existing, {
          ...patch,
          activeRunId: runId,
          status: 'running',
          runClaimedAt: new Date().toISOString()
        }),
        etag
      );
      return { claimed: true, chat };
    });
  }

  /**
   * Patch a chat's metadata under its lock.
   *
   * `id`, `ownerId`, `identityMode` and `createdAt` are immutable and ignored
   * in the patch. Setting `activeRunId` also records the run in `runIds`, so
   * the delete cascade knows about a run even if it never produced a message.
   *
   * @param {string} chatId - Chat id.
   * @param {Object} patch - Fields to change.
   * @returns {Promise<Object|null>} The stored chat, or null when it does not
   *   exist or cannot be stored.
   */
  async updateChat(chatId, patch = {}) {
    if (!this._usable(chatId, 'updateChat')) return null;
    return this._withChatLock(chatId, async () => {
      const { chat: existing, etag } = await this._loadChat(chatId);
      if (!existing) return null;
      return this._writeChat(applyChatPatch(existing, patch), etag);
    });
  }

  /**
   * Take the chat's pending tool approval (#2945) if it is the one named:
   * a compare-and-set under the chat lock, so of two requests answering the
   * same approval exactly one gets it. The grants are set at the same time.
   *
   * @param {string} chatId - Chat id.
   * @param {string} interactionId - The approval being answered.
   * @param {{grants: string[]}} next - The chat's grants after the answer.
   * @returns {Promise<Object|null>} The pending approval that was taken, or
   *   null when another request took it (or it is not pending).
   */
  async takeToolApproval(chatId, interactionId, { grants }) {
    if (!this._usable(chatId, 'takeToolApproval')) return null;
    return this._withChatLock(chatId, async () => {
      const { chat: existing, etag } = await this._loadChat(chatId);
      const pending = existing?.toolApproval?.pending;
      if (!pending || pending.interactionId !== interactionId) return null;
      await this._writeChat(
        applyChatPatch(existing, { toolApproval: { grants, pending: null } }),
        etag
      );
      return pending;
    });
  }

  /**
   * Put a taken tool approval back, when the turn that took it was refused
   * before the call could run. Only while no other approval is pending.
   *
   * @param {string} chatId - Chat id.
   * @param {Object} pending - The pending approval as taken, with `settled`.
   * @returns {Promise<boolean>} Whether it was put back.
   */
  async restoreToolApproval(chatId, pending) {
    if (!this._usable(chatId, 'restoreToolApproval')) return false;
    return this._withChatLock(chatId, async () => {
      const { chat: existing, etag } = await this._loadChat(chatId);
      if (!existing || existing.toolApproval?.pending) return false;
      const grants = Array.isArray(existing.toolApproval?.grants)
        ? existing.toolApproval.grants
        : [];
      await this._writeChat(applyChatPatch(existing, { toolApproval: { grants, pending } }), etag);
      return true;
    });
  }

  /**
   * Take the chat's pending connect record (#3752) if it is the one named: a
   * compare-and-set under the chat lock, so of two requests resuming the same
   * call exactly one gets it. The record is cleared in the same write.
   *
   * @param {string} chatId - Chat id.
   * @param {string} recordId - The `pendingConnect.id` being resumed.
   * @returns {Promise<Object|null>} The record that was taken, or null when
   *   another request took it (or it is not pending).
   */
  async takePendingConnect(chatId, recordId) {
    if (!this._usable(chatId, 'takePendingConnect')) return null;
    return this._withChatLock(chatId, async () => {
      const { chat: existing, etag } = await this._loadChat(chatId);
      const pending = existing?.pendingConnect;
      if (pending?.id !== recordId) return null;
      await this._writeChat(applyChatPatch(existing, { pendingConnect: null }), etag);
      // Expiry is decided here too, under the lock: a record that expired
      // between the request's checks and this take does not run.
      if (!pending.expiresAt || Date.parse(pending.expiresAt) <= Date.now()) {
        return { expired: true };
      }
      return pending;
    });
  }

  /**
   * Keep a pending connect record on the chat, but only while the run that
   * made it still owns the chat (a newer message has not taken it over), in
   * one read-modify-write under the chat lock.
   *
   * @param {string} chatId - Chat id.
   * @param {string} runId - The run that produced the record.
   * @param {Object} record - The record.
   * @returns {Promise<boolean>} Whether it was stored.
   */
  async setPendingConnect(chatId, runId, record) {
    if (!this._usable(chatId, 'setPendingConnect')) return false;
    return this._withChatLock(chatId, async () => {
      const { chat: existing, etag } = await this._loadChat(chatId);
      if (existing?.activeRunId !== runId) return false;
      await this._writeChat(applyChatPatch(existing, { pendingConnect: record }), etag);
      return true;
    });
  }

  /**
   * Put a taken pending connect record back, when the turn that took it was
   * refused before its loop started. Only while nothing else is pending.
   *
   * @param {string} chatId - Chat id.
   * @param {Object} record - The record as taken.
   * @returns {Promise<boolean>} Whether it was put back.
   */
  async restorePendingConnect(chatId, record) {
    if (!this._usable(chatId, 'restorePendingConnect')) return false;
    return this._withChatLock(chatId, async () => {
      const { chat: existing, etag } = await this._loadChat(chatId);
      if (!existing || existing.pendingConnect) return false;
      await this._writeChat(applyChatPatch(existing, { pendingConnect: record }), etag);
      return true;
    });
  }

  /**
   * Patch a chat for a turn that names projects, under its lock: the
   * project fields are checked against the chat as it stands now, not as
   * the turn read it before its prompt was prepared.
   *
   * - `claimContainer` opens the chat in that project only while it has no
   *   container and no messages (or already has this one): of two first
   *   turns naming different projects, the later is refused, so a transcript
   *   never moves to another project's members by a race.
   * - `expectedContainer` (null for "in no project") refuses the patch when
   *   the chat's container changed since the turn read it.
   * - `privateContainer` marks the chat private (`projectPrivate`) when it claims
   *   the container: the project's members never read it.
   * - `attach` is added to the attached ids stored by now, never replacing
   *   them, and the union is capped at `maxAttached`.
   *
   * Nothing is written when the patch is refused.
   *
   * @param {string} chatId - Chat id.
   * @param {import('../knowledge/chatProjects.js').ProjectPatch} projects
   * @param {Object} [patch] - Further fields to apply with the projects.
   * @param {Object} [options]
   * @param {string} [options.expectedActiveRunId] - Write nothing unless this run
   *   still holds the chat (`activeRunId`), checked under the chat lock; omitted,
   *   it is not checked (see {@link ChatRepository#appendMessage}).
   * @returns {Promise<{chat: Object|null, conflict: boolean, superseded?: true}>} The chat
   *   as it stands (null when it does not exist or cannot be stored), whether the
   *   project fields were refused, and `superseded` when another run holds the chat.
   */
  updateChatProjects(chatId, projects, patch = {}, { expectedActiveRunId } = {}) {
    if (!this._usable(chatId, 'updateChatProjects')) return { chat: null, conflict: false };
    const {
      claimContainer = null,
      expectedContainer,
      attach = [],
      maxAttached,
      privateContainer = false
    } = projects || {};
    const limit = Number.isInteger(maxAttached) && maxAttached >= 0 ? maxAttached : Infinity;
    return this._withChatLock(chatId, async () => {
      const { chat: existing, etag } = await this._loadChat(chatId);
      if (!existing) return { chat: null, conflict: false };
      if (expectedActiveRunId !== undefined && existing.activeRunId !== expectedActiveRunId) {
        return { chat: existing, conflict: false, superseded: true };
      }
      if (chatProjectConflict(existing, { claimContainer, expectedContainer })) {
        return { chat: existing, conflict: true };
      }
      const current = existing.projectId || null;
      const projectId = claimContainer || current;
      const stored = Array.isArray(existing.attachedProjectIds) ? existing.attachedProjectIds : [];
      const attached = [];
      for (const id of [...stored, ...(Array.isArray(attach) ? attach : [])]) {
        if (attached.length >= limit) break;
        if (typeof id !== 'string' || !id || id === projectId || attached.includes(id)) continue;
        attached.push(id);
      }
      const attachedChanged =
        attached.length !== stored.length || attached.some((id, index) => id !== stored[index]);
      const chat = await this._writeChat(
        applyChatPatch(existing, {
          ...patch,
          ...(projectId !== current ? { projectId } : {}),
          // Fixed when the container is claimed: the chat of someone who took the
          // project from the catalog is read by its owner only (`chatAccess`).
          ...(claimContainer && projectId !== current && privateContainer
            ? { projectPrivate: true }
            : {}),
          ...(attachedChanged ? { attachedProjectIds: attached } : {})
        }),
        etag
      );
      return { chat, conflict: false };
    });
  }

  /**
   * Replace the projects attached to a chat, under its lock: `ids` become the
   * attached list (the container is never in it, the list is capped at `max`).
   * The caller has checked the access to every id that is new.
   *
   * @param {string} chatId - Chat id.
   * @param {string[]} ids - The projects the chat keeps attached, in order.
   * @param {number} max - Most projects a chat may have attached.
   * @returns {Promise<{chat: Object|null, attached: string[]}>} The chat as it
   *   stands (null when it does not exist or cannot be stored).
   */
  setAttachedProjects(chatId, ids, max) {
    if (!this._usable(chatId, 'setAttachedProjects')) return { chat: null, attached: [] };
    return this._withChatLock(chatId, async () => {
      const { chat: existing, etag } = await this._loadChat(chatId);
      if (!existing) return { chat: null, attached: [] };
      const attached = [];
      for (const id of Array.isArray(ids) ? ids : []) {
        if (attached.length >= max) break;
        if (typeof id !== 'string' || !id || id === existing.projectId || attached.includes(id)) {
          continue;
        }
        attached.push(id);
      }
      const stored = Array.isArray(existing.attachedProjectIds) ? existing.attachedProjectIds : [];
      const changed =
        attached.length !== stored.length || attached.some((id, index) => id !== stored[index]);
      if (!changed) return { chat: existing, attached };
      const chat = await this._writeChat(
        applyChatPatch(existing, { attachedProjectIds: attached }),
        etag
      );
      return { chat, attached };
    });
  }

  /**
   * Move a chat between projects only while it is still where the caller saw
   * it: `projectId` becomes `nextProjectId` when it equals `expectedProjectId`
   * (null for "in no project"). The compare runs inside the chat's lock, so a
   * delete cascade, retention sweep or rollback that reaches a chat after the
   * owner moved it elsewhere leaves the newer move alone.
   *
   * Lock order: the chat first, then the project. `settle` runs the
   * project-side bookkeeping (a marker, for instance) while the chat is still
   * locked, so a project's own lock is only ever taken inside a chat's, never
   * the other way round; a callback that needs the project (as the cleanup
   * after a project delete does) is called outside the project's lock.
   *
   * @param {string} chatId - Chat id.
   * @param {string|null} expectedProjectId - The project the chat must still be in.
   * @param {string|null} nextProjectId - The project to put it in, or null.
   * @param {{settle?: (chat: Object) => Promise<unknown>}} [options] - Run under
   *   the chat's lock after the write; a failure puts the chat back.
   * @returns {Promise<{chat: Object|null, moved: boolean}>} The chat as it
   *   stands and whether the association changed.
   */
  moveProjectIf(chatId, expectedProjectId, nextProjectId, { settle } = {}) {
    if (!this._usable(chatId, 'moveProjectIf')) return { chat: null, moved: false };
    return this._withChatLock(chatId, async () => {
      const { chat: existing, etag } = await this._loadChat(chatId);
      if (!existing) return { chat: null, moved: false };
      if ((existing.projectId || null) !== (expectedProjectId || null)) {
        return { chat: existing, moved: false };
      }
      // The chat's new container is no longer an attachment: it would count
      // twice against the cap and show as two chips.
      const storedAttached = Array.isArray(existing.attachedProjectIds)
        ? existing.attachedProjectIds
        : [];
      const attached = nextProjectId
        ? storedAttached.filter(id => id !== nextProjectId)
        : storedAttached;
      const stripped = attached.length !== storedAttached.length;
      const chat = await this._writeChat(
        applyChatPatch(existing, {
          projectId: nextProjectId || null,
          // A chat outside every project is nobody's but its owner's anyway.
          ...(!nextProjectId && existing.projectPrivate ? { projectPrivate: null } : {}),
          ...(stripped ? { attachedProjectIds: attached } : {})
        }),
        etag
      );
      if (typeof settle !== 'function') return { chat, moved: true };
      // The project-side bookkeeping runs while the chat is still locked, so
      // a move that lands right after this one cannot have its markers undone
      // by the tail of this one. A failure puts the chat back as it was.
      try {
        await settle(chat);
      } catch (error) {
        const { etag: current } = await this._loadChat(chatId);
        await this._writeChat(
          applyChatPatch(chat, {
            projectId: expectedProjectId || null,
            ...(existing.projectPrivate ? { projectPrivate: true } : {}),
            ...(stripped ? { attachedProjectIds: storedAttached } : {})
          }),
          current
        );
        throw error;
      }
      return { chat, moved: true };
    });
  }

  /**
   * Run `fn` under the chat's lock unless the chat is in `projectId` right
   * now. What a project listing prunes a stale chat marker with: a marker
   * read beside a move is judged again once that move has settled, so the
   * marker a later move back into the project wrote is never removed on the
   * strength of an earlier snapshot.
   *
   * @param {string} chatId - Chat id.
   * @param {string} projectId - The project whose marker is in question.
   * @param {(chat: Object|null) => Promise<unknown>} fn - Runs while locked.
   * @returns {Promise<boolean>} Whether `fn` ran.
   */
  unlessInProject(chatId, projectId, fn) {
    if (!this._usable(chatId, 'unlessInProject')) return Promise.resolve(false);
    return this._withChatLock(chatId, async () => {
      const chat = await this._readChat(chatId);
      if (chat && (chat.projectId || null) === projectId) return false;
      await fn(chat);
      return true;
    });
  }

  /**
   * Release a run's hold on a chat: apply `patch` only while `runId` is still
   * the chat's active run.
   *
   * Turns on one chat overlap by design — `ChatService.runTurn` supersedes an
   * in-flight turn rather than refusing the new one — so the superseded turn
   * finishes *after* its replacement has already claimed the chat. An
   * unconditional patch there would announce the chat idle (`status: 'active'`,
   * `activeRunId: null`) while the replacement is still generating, and would
   * overwrite its `hasUnseenActivity`. The compare happens inside the chat's
   * own lock, so the check and the write cannot straddle another writer.
   *
   * @param {string} chatId - Chat id.
   * @param {string} runId - Run releasing the chat.
   * @param {Object|((chat: Object) => Object)} [patch] - Fields to apply when the run still
   *   owns the chat, or a synchronous function of the stored chat that returns them. The
   *   function is called inside the chat lock, and only when the run still owns the chat:
   *   what it decides holds against every other writer of the chat (the leftover of an
   *   answer, `chatSteering.js`).
   * @returns {Promise<{chat: Object|null, released: boolean}>} The chat as it
   *   stands (null when it does not exist or cannot be stored) and whether the
   *   patch was applied.
   */
  async releaseRun(chatId, runId, patch = {}) {
    if (!this._usable(chatId, 'releaseRun')) return { chat: null, released: false };
    return this._withChatLock(chatId, async () => {
      const { chat: existing, etag } = await this._loadChat(chatId);
      if (!existing) return { chat: null, released: false };
      if (existing.activeRunId !== runId) return { chat: existing, released: false };
      return {
        chat: await this._writeChat(
          applyChatPatch(existing, releasePatchOf(patch, existing)),
          etag
        ),
        released: true
      };
    });
  }

  /**
   * Give a chat a user-chosen title.
   *
   * The title is marked as user-set so no later turn derives over it. An empty
   * title clears that mark instead, which lets the next user message derive a
   * fresh one — a rename to nothing is a reset, not a permanently blank chat.
   *
   * @param {string} chatId - Chat id.
   * @param {string} title - New title, capped at 200 characters.
   * @returns {Promise<Object|null>} The stored chat, or null when it does not
   *   exist or cannot be stored.
   */
  async renameChat(chatId, title) {
    if (!this._usable(chatId, 'renameChat')) return null;
    return this._withChatLock(chatId, async () => {
      const { chat: existing, etag } = await this._loadChat(chatId);
      if (!existing) return null;
      const normalized = normalizeTitle(title);
      return this._writeChat(
        {
          ...existing,
          title: normalized,
          titleSetByUser: normalized.length > 0
        },
        etag
      );
    });
  }

  /**
   * The first exchange of a chat, when it is the one a background title is made
   * from (#2314); `null` when the chat is not due a title.
   *
   * Due means: the chat exists, is kept (not temporary), was opened from the UI
   * (not a scheduled task, the Responses API or a project test), carries no
   * title the user set, and holds a user message answered by a successful
   * assistant message. With `firstAnswerOnly` that answer must also be the
   * chat's only one — that is what makes a title come once per chat without
   * remembering that it did: it is asked for as the first answer lands, never
   * on a later turn.
   *
   * @param {string} chatId - Chat id.
   * @param {Object} [options]
   * @param {boolean} [options.firstAnswerOnly=false] - Refuse a chat that has
   *   more than one successful answer.
   * @returns {Promise<{userText: string, assistantText: string}|null>}
   */
  async getFirstExchangeForTitle(chatId, { firstAnswerOnly = false } = {}) {
    if (!this._usable(chatId, 'getFirstExchangeForTitle')) return null;
    const chat = await this._readChat(chatId);
    if (!chat || chat.temporary === true || chat.titleSetByUser === true) return null;
    const via = chat.origin?.createdVia;
    if (via && via !== 'ui') return null;
    const { messages } = await this._readMessages(chatId);
    const user = messages.find(m => m.role === 'user' && typeof m.content === 'string');
    const answers = messages.filter(
      m => m.role === 'assistant' && !m.error && typeof m.content === 'string' && m.content.trim()
    );
    if (!user?.content.trim() || answers.length === 0) return null;
    if (firstAnswerOnly && answers.length !== 1) return null;
    return { userText: user.content, assistantText: answers[0].content };
  }

  /**
   * Store a generated title, unless the user has named the chat in the
   * meantime. Touches nothing but the title: the chat keeps its place in the
   * list and its unseen flag.
   *
   * @param {string} chatId - Chat id.
   * @param {string} title - Generated title, already sanitized.
   * @returns {Promise<boolean>} Whether the title was stored.
   */
  async setGeneratedTitle(chatId, title) {
    if (!this._usable(chatId, 'setGeneratedTitle')) return false;
    return this._withChatLock(chatId, async () => {
      const { chat, etag } = await this._loadChat(chatId);
      const next = normalizeTitle(title, MAX_GENERATED_TITLE_LENGTH);
      if (!chat || !next || chat.titleSetByUser === true) return false;
      await this._writeChat({ ...chat, title: next }, etag);
      return true;
    });
  }

  /**
   * Keep a temporary chat: from now on it is listed, can be shared and follows
   * the history retention rules like any chat created as a kept one.
   *
   * There is no way back. A kept chat that should not be kept is deleted; a
   * conversation that is to be temporary from some point on is a new chat.
   *
   * @param {string} chatId - Chat id.
   * @returns {Promise<Object|null>} The stored chat, or null when it does not
   *   exist or cannot be stored.
   */
  async keepChat(chatId) {
    if (!this._usable(chatId, 'keepChat')) return null;
    return this._withChatLock(chatId, async () => {
      const { chat: existing, etag } = await this._loadChat(chatId);
      if (!existing) return null;
      if (existing.temporary !== true) return existing;
      const { temporary: _temporary, ...kept } = existing;
      return this._writeChat(kept, etag);
    });
  }

  /**
   * Remove a chat and its transcript.
   *
   * The ledger runs are returned rather than deleted: cascading into `RunLog`
   * is the route's job, because it is the layer that knows the ledger exists.
   *
   * @param {string} chatId - Chat id.
   * @param {Object} [options]
   * @param {(chat: Object|null) => boolean} [options.onlyIf] - Judged under
   *   the chat's lock against the chat as it stands: when it returns false
   *   nothing is removed. For a caller that decided to delete from an older
   *   read — the retention sweep — and must not remove a chat that changed
   *   since.
   * @returns {Promise<{deleted: boolean, runIds: string[], delegateChatIds?: string[], ownerId?: string|null}>}
   *   `delegateChatIds`: the sub-agent chats the parent recorded (`ensureDelegateChat`).
   */
  async deleteChat(chatId, { onlyIf } = {}) {
    if (!this._usable(chatId, 'deleteChat')) return { deleted: false, runIds: [] };
    let proceeded = false;
    // The life of the chat this delete removes: a chat created again under
    // the same id once the lock is released keeps its own checkpoints.
    let instance = null;
    const result = await this._withChatLock(chatId, async () => {
      const existingDoc = await this.documents.get(CHATS_NAMESPACE, chatId);
      const existing = toChat(existingDoc);
      if (onlyIf && !onlyIf(existing)) return { deleted: false, runIds: [] };
      proceeded = true;
      instance = chatInstanceOf(existingDoc);
      // Both halves: the chat document's recent runs and whatever outgrew it
      // and moved to the transcript. Read before either document is removed.
      const retired = (await this._readMessages(chatId)).retiredRunIds;
      const runIds = [...new Set([...retired, ...normalizeRunIds(existing?.runIds)])];
      // Unwind in reverse of the write order: the transcript first, the chat
      // document — the only thing that can reach it — last. These are two
      // non-transactional writes, and with the index removed first a failure
      // between them stranded the full verbatim transcript with nothing
      // pointing at it: `chat-messages` is never enumerated anywhere, so
      // neither the list, the retention sweep nor a retried delete could find
      // it again, while the user had been told the chat was erased. This way
      // a partial delete leaves a listable, re-deletable chat with an empty
      // transcript. Same rule `put` states — invisible data is worse than a
      // dangling index entry.
      const removedMessages = await this.documents.delete(CHAT_MESSAGES_NAMESPACE, chatId);
      // The copy of a conversation handed over to the chat (`agentHandoff.js`)
      // goes before the chat document too: nothing else finds it. Asked of
      // every chat: the field could be gone from an edited document.
      await new AgentHandoffStore({ documents: this.documents }).remove(chatId);
      const removedChat = await this.documents.delete(CHATS_NAMESPACE, chatId);
      // The artifacts the transcript referenced, and any it never got to
      // reference. Last, for the same reason the transcript goes before the
      // chat document: a payload whose index is gone is invisible data, and
      // this sweep is driven by the key prefix, so it still finds them after a
      // partial delete — a re-deleted chat sweeps whatever the first attempt
      // left behind.
      await this.artifactStore().deleteScope(this.artifactScope(chatId));
      await this.fileStore().deleteScope(this.fileScope(chatId));
      // A delete is the other thing that changes a listing, and it does not go
      // through `_writeChat`.
      this._forgetOwnerChat(existing?.ownerId, chatId);
      forgetPending(chatId);
      return {
        deleted: removedChat || removedMessages,
        runIds,
        // The sub-agent chats the cascade removes next (`chatDeletion.js`).
        delegateChatIds: Array.isArray(existing?.delegateChatIds) ? existing.delegateChatIds : [],
        ownerId: existing?.ownerId ?? null,
        // The agent's index entry goes after the chat (below).
        ...(isAgentId(existing?.agent?.id) ? { agentId: existing.agent.id } : {})
      };
    });
    // The evidence, after the chat document is gone and outside its lock: a
    // large prefix delete must not outlast the chat lock's lease. Under the
    // evidence lock, so a record write racing it finds the chat gone.
    if (proceeded) {
      try {
        await this.evidenceStore().deleteChat(chatId);
      } catch (error) {
        this.logger.error('Evidence of a deleted chat not removed', {
          component: COMPONENT,
          chatId,
          error: error.message
        });
      }
    }
    // Its compaction checkpoints and the originals they keep (#3192). A
    // failure leaves their document, which the retention sweep finds.
    if (proceeded) {
      try {
        await this.checkpointStore().deleteChat(chatId, { instance });
      } catch (error) {
        this.logger.error('Compaction checkpoints of a deleted chat not removed', {
          component: COMPONENT,
          chatId,
          error: error.message
        });
      }
    }
    // The chat of an agent leaves the agent's index with it.
    if (proceeded && result?.agentId) {
      // Each index on its own: a failure of one does not keep the chat's text
      // in the other.
      for (const Index of [AgentChatIndex, AgentChatTextIndex]) {
        try {
          await new Index({ documents: this.documents }).remove(result.agentId, chatId);
        } catch (error) {
          this.logger.error('Index entry of a deleted agent chat not removed', {
            component: COMPONENT,
            chatId,
            error: error.message
          });
        }
      }
      // The checks of the agent's lessons keep no reason about a deleted chat.
      try {
        await (await import('../agents/lessonCheck.js')).forgetChatInChecks(result.agentId, chatId);
      } catch (error) {
        this.logger.error('Lesson checks of a deleted agent chat not updated', {
          component: COMPONENT,
          chatId,
          error: error?.code || error?.name || 'error'
        });
      }
    }
    return result;
  }

  /**
   * A chat's stored transcript.
   *
   * @param {string} chatId - Chat id.
   * @returns {Promise<{version: number, messages: Object[]}>} An empty
   *   transcript when the chat has none or storage is unavailable.
   */
  async getMessages(chatId) {
    if (!this._usable(chatId, 'getMessages')) {
      return { version: CHAT_MESSAGES_VERSION, messages: [] };
    }
    // `retiredRunIds` is bookkeeping for the delete cascade, not transcript —
    // this is what `GET /api/chats/:chatId` ships, so it stays out of it.
    const { version, messages } = await this._readMessages(chatId);
    return { version, messages };
  }

  /**
   * Append a message to a chat, optionally forking the history first.
   *
   * With `replaceFromMessageId` the stored history is truncated from that
   * message (inclusive) before the append — the server-side form of "edit this
   * message and regenerate". An id that is not in the history is an error, not
   * a plain append: appending the regenerated turn onto the full history would
   * duplicate everything the user meant to replace.
   *
   * The chat document's `lastMessageAt`, `messageCount`, `runIds` and derived
   * title are updated inside the same lock, so a reader never sees a
   * transcript and a metadata document that disagree.
   *
   * `insertAfterRunId` places the message directly after the last stored
   * message of that run instead of at the very end. For the ordinary turn
   * those are the same position; they differ only when a superseded turn
   * finishes after its replacement already wrote a user message, and there
   * appending would interleave the two exchanges permanently — the transcript
   * is what later turns replay to the model.
   *
   * @param {string} chatId - Chat id.
   * @param {Object} message - Message to store; see {@link buildMessage}.
   * @param {Object} [options]
   * @param {string|null} [options.replaceFromMessageId=null] - Stored message
   *   id to truncate from, inclusive.
   * @param {string|null} [options.insertAfterRunId=null] - Place the message
   *   after the last message of this run; appends when the run has none.
   * @param {boolean} [options.unlessAnswered=false] - Write nothing when the
   *   transcript already holds an assistant message of the message's run. The
   *   check is made under the chat lock, so of several writers settling the
   *   same run — on any worker — exactly one stores its answer.
   * @param {string|null} [options.supersedeMessageId=null] - Put the message in
   *   place of this stored one, at its position, instead of appending it. Write
   *   nothing when that message is no longer stored — another writer replaced
   *   it first, under the same lock.
   * @param {string|null} [options.expectedProjectId] - Write nothing unless the
   *   chat is in this project (`null`: in none) when the message is written,
   *   checked under the chat lock: a question is stored only in the container
   *   its turn was prepared for, never in one a racing turn claimed since.
   *   Omitted, the container is not checked.
   * @param {string} [options.expectedActiveRunId] - Write nothing unless this run
   *   still holds the chat (`activeRunId`) when the message is written, checked
   *   under the chat lock: a turn the chat was claimed for before it started (a
   *   next turn made of an answer's leftover, `chatSteering.js`) never takes the
   *   chat back from a newer turn. Omitted, it is not checked.
   * @param {Object|Function|null} [options.chatPatch=null] - Further chat fields to set
   *   in the same chat write as the append ({@link ChatRepository#updateChat}
   *   in one lock instead of two), or a function of the stored chat that
   *   returns them. Applied only when the message is written.
   * @param {{runId: string, patch: Object|Function}|null} [options.release=null] - Apply
   *   `patch` (an object, or a function of the stored chat as for
   *   {@link ChatRepository#releaseRun}) in the same chat write as the append, but only while `runId` is
   *   the chat's active run ({@link ChatRepository#releaseRun} in the same
   *   lock). Nothing is released when the message is not written; the caller
   *   releases separately then.
   * @returns {Promise<{message: Object|null, messages: Object[], chat?: Object,
   *   released?: boolean, skipped?: true, conflict?: true, superseded?: true}|null>}
   *   Null when the chat does not exist or cannot be stored; `skipped` when
   *   `unlessAnswered` found the run answered (`message` is that answer), or
   *   `supersedeMessageId` is gone (`message` is the run's answer, if any);
   *   `conflict` when the chat is not in `expectedProjectId`, `superseded` when
   *   another run than `expectedActiveRunId` holds it (nothing written either way).
   *   When the message was written, `chat` is the stored chat and `released`
   *   whether `release.patch` was applied.
   * @throws {StorageError} Code `UNKNOWN_MESSAGE` when `replaceFromMessageId`
   *   is not in the stored history.
   */
  async appendMessage(
    chatId,
    message,
    {
      replaceFromMessageId = null,
      insertAfterRunId = null,
      unlessAnswered = false,
      supersedeMessageId = null,
      expectedProjectId,
      expectedActiveRunId,
      chatPatch = null,
      release = null
    } = {}
  ) {
    if (!this._usable(chatId, 'appendMessage')) return null;
    return this._withChatLock(chatId, async () => {
      const { chat: storedChat, etag: chatEtag } = await this._loadChat(chatId);
      if (!storedChat) {
        this.logger.warn('Cannot append to a chat that was never created', {
          component: COMPONENT,
          chatId
        });
        return null;
      }

      // Checked against the chat as stored, before `chatPatch`.
      const released = Boolean(release) && storedChat.activeRunId === release.runId;
      // What the turn's own patch sets is in place before the append's fields
      // are derived, as it was when the patch was a write of its own.
      const ownPatch = typeof chatPatch === 'function' ? chatPatch(storedChat) : chatPatch;
      const chat = ownPatch ? applyChatPatch(storedChat, ownPatch) : storedChat;

      const { stored, etag: messagesEtag } = await this._loadMessages(chatId);
      let messages = stored.messages;
      if (expectedActiveRunId !== undefined && storedChat.activeRunId !== expectedActiveRunId) {
        return { message: null, messages, superseded: true };
      }
      if (chatProjectConflict(storedChat, { expectedContainer: expectedProjectId })) {
        return { message: null, messages, conflict: true };
      }
      if (unlessAnswered && message?.runId) {
        const answer = answerOfRun(messages, message.runId);
        if (answer) return { message: answer, messages, skipped: true };
      }
      // Messages this write removes from the transcript. Their artifact
      // payloads live in their own documents, which nothing else would ever
      // reach again: a descriptor is the only path to one.
      const discarded = [];
      // The messages an edit cut off: the turns the person replaced.
      const edited = [];
      if (replaceFromMessageId) {
        const index = messages.findIndex(entry => entry.id === replaceFromMessageId);
        if (index === -1) {
          throw new StorageError(`Message ${replaceFromMessageId} is not part of chat ${chatId}`, {
            code: 'UNKNOWN_MESSAGE'
          });
        }
        discarded.push(...messages.slice(index));
        edited.push(...messages.slice(index));
        messages = messages.slice(0, index);
      }

      const entry = buildMessage(message);
      if (supersedeMessageId) {
        const index = messages.findIndex(stored => stored.id === supersedeMessageId);
        if (index === -1) {
          const answer = message?.runId ? answerOfRun(messages, message.runId) : null;
          return { message: answer || null, messages, skipped: true };
        }
        discarded.push(messages[index]);
        messages = [...messages.slice(0, index), entry, ...messages.slice(index + 1)];
      } else {
        const at = insertAfterRunId ? lastIndexOfRun(messages, insertAfterRunId) : -1;
        messages =
          at === -1
            ? [...messages, entry]
            : [...messages.slice(0, at + 1), entry, ...messages.slice(at + 1)];
      }

      // Oldest first, after the insert rather than before it, so the message
      // being written is never the one dropped.
      //
      // A transcript is one document: every append rewrites, re-serializes and
      // re-hashes the whole thing, and opening the chat ships all of it back.
      // Prompt replay usually makes a chat unusable long before that becomes a
      // problem — but an app with `sendChatHistory: false` has no such
      // backstop, so its chats grow for as long as somebody keeps typing, with
      // nothing pushing back. Dropping the oldest is the only trim that leaves
      // the conversation readable from where the reader is.
      const cap = this._messageCap();
      if (cap > 0 && messages.length > cap) {
        const dropped = messages.length - cap;
        discarded.push(...messages.slice(0, dropped));
        messages = messages.slice(dropped);
        this.logger.info('Trimmed the oldest messages of a chat at its cap', {
          component: COMPONENT,
          chatId,
          dropped,
          cap
        });
      }
      // The checkpoints of the turns an edit cut off go before the transcript
      // is written: a failure fails the edit, so the next turn never reads
      // the results of a branch the person threw away.
      await this._dropCheckpointsOf(chatId, edited, entry);
      // The retired list is carried through untouched: this write replaces the
      // whole transcript document, and dropping the field here would lose the
      // overflow the delete cascade depends on.
      await this._writeMessages(chatId, {
        ownerId: chat.ownerId,
        messages,
        retiredRunIds: stored.retiredRunIds,
        etag: messagesEtag
      });

      const patch = { lastMessageAt: entry.ts, messageCount: messages.length };
      if (entry.runId) {
        const tracked = trackRunId(chat.runIds, entry.runId);
        patch.runIds = tracked.runIds;
        if (tracked.retired.length > 0) patch[RETIRED_RUN_IDS] = tracked.retired;
      }
      // The first user message names the chat, unless the user already did.
      if (!chat.titleSetByUser && !chat.title && entry.role === 'user') {
        const derived = deriveChatTitle(entry.content);
        if (derived) patch.title = derived;
      }
      let savedChat;
      try {
        savedChat = await this._writeChat(
          applyChatPatch(
            chat,
            released ? { ...patch, ...releasePatchOf(release.patch, storedChat) } : patch
          ),
          chatEtag
        );
      } catch (error) {
        // The transcript is written already: the caller must not report the
        // message as not saved (an edit is stored, only the chat's summary is not).
        if (error && typeof error === 'object') {
          error.transcriptCommitted = true;
          error.committedMessage = entry;
        }
        throw error;
      }

      // After the transcript is written, never before: an artifact that is
      // gone while the descriptor is still stored renders as a broken picture
      // in a chat nobody edited, while the reverse — a payload nothing points
      // at — is swept when the chat is deleted.
      //
      // Except for what a share still hands out. A share is a frozen copy of
      // the transcript, and the pictures in it are served out of this chat's
      // scope rather than copied — so an edit that drops a message from the
      // live chat must not take a picture away from a link the owner already
      // sent. Those payloads go when the chat goes, with the share.
      //
      // Best effort: the write above is committed (with the run's release, if
      // any). A failure here reported as a failed append made the caller
      // retry or abandon a turn that was stored; a payload left behind is
      // swept when the chat is deleted.
      try {
        const orphaned = artifactIdsOfMessages(discarded);
        if (orphaned.length > 0) {
          const retained = await this.shareStore().artifactIdsRetainedByShares(chatId);
          const deletable = orphaned.filter(id => !retained.has(id));
          if (deletable.length > 0) {
            await this.artifactStore().deleteMany(this.artifactScope(chatId), deletable);
          }
        }

        const orphanedFiles = fileIdsOfMessages(discarded);
        if (orphanedFiles.length > 0) {
          const stillUsedFiles = new Set(fileIdsOfMessages(messages));
          const retainedFiles = await this.shareStore().fileIdsRetainedByShares(chatId);
          const deletableFiles = orphanedFiles.filter(
            id => !stillUsedFiles.has(id) && !retainedFiles.has(id)
          );
          if (deletableFiles.length > 0) {
            await this.fileStore().deleteMany(this.fileScope(chatId), deletableFiles);
          }
        }
      } catch (error) {
        this.logger.warn('Could not remove the payloads of removed messages', {
          component: COMPONENT,
          chatId,
          error
        });
      }

      this._deleteEvidenceOf(chatId, discarded);
      return { message: entry, messages, chat: savedChat, released };
    });
  }

  /**
   * Remove one message from a chat's transcript.
   *
   * The artifacts only that message referenced go with it, unless a share
   * link still hands them out — the same rule a truncating edit follows.
   *
   * @param {string} chatId - Chat id.
   * @param {string} messageId - Stored message id.
   * @returns {Promise<{deleted: boolean, chat: Object|null}>} `chat` is null
   *   when the chat does not exist or cannot be stored.
   */
  async deleteMessage(chatId, messageId) {
    if (!this._usable(chatId, 'deleteMessage')) return { deleted: false, chat: null };
    return this._withChatLock(chatId, async () => {
      const { chat, etag: chatEtag } = await this._loadChat(chatId);
      if (!chat) return { deleted: false, chat: null };
      const { stored, etag: messagesEtag } = await this._loadMessages(chatId);
      const index = stored.messages.findIndex(entry => entry.id === messageId);
      if (index === -1) return { deleted: false, chat };
      const removed = stored.messages[index];
      const messages = [...stored.messages.slice(0, index), ...stored.messages.slice(index + 1)];
      // The checkpoints of the message's run go first, as with an edit: a
      // failure fails the delete, so no later turn reads what the deleted
      // answer found. A question of the run that stays does not keep them.
      await this._dropCheckpointsOf(chatId, [removed], null);
      await this._writeMessages(chatId, {
        ownerId: chat.ownerId,
        messages,
        retiredRunIds: stored.retiredRunIds,
        etag: messagesEtag
      });
      const updated = await this._writeChat(
        applyChatPatch(chat, { messageCount: messages.length }),
        chatEtag
      );
      // Right after the transcript write: the record goes with the answer even
      // when the artifact or file cleanup below fails.
      this._deleteEvidenceOf(chatId, [removed]);
      const orphaned = artifactIdsOfMessages([removed]);
      if (orphaned.length > 0) {
        const stillUsed = new Set(artifactIdsOfMessages(messages));
        const retained = await this.shareStore().artifactIdsRetainedByShares(chatId);
        const deletable = orphaned.filter(id => !stillUsed.has(id) && !retained.has(id));
        if (deletable.length > 0) {
          await this.artifactStore().deleteMany(this.artifactScope(chatId), deletable);
        }
      }
      const orphanedFiles = fileIdsOfMessages([removed]);
      if (orphanedFiles.length > 0) {
        const stillUsedFiles = new Set(fileIdsOfMessages(messages));
        const retainedFiles = await this.shareStore().fileIdsRetainedByShares(chatId);
        const deletableFiles = orphanedFiles.filter(
          id => !stillUsedFiles.has(id) && !retainedFiles.has(id)
        );
        if (deletableFiles.length > 0) {
          await this.fileStore().deleteMany(this.fileScope(chatId), deletableFiles);
        }
      }
      return { deleted: true, chat: updated };
    });
  }

  /**
   * The stored answer that rendered an MCP App view: the last assistant message
   * whose `mcpApps` holds the call. Read without the lock; a caller that writes
   * goes through {@link ChatRepository#attachViewArtifacts}, which looks again.
   *
   * @param {string} chatId - Chat id.
   * @param {{callId: string, toolId: string}} view - The view's call and tool.
   * @returns {Promise<Object|null>} The view descriptor as stored, or null.
   */
  async findStoredView(chatId, { callId, toolId }) {
    if (!this._usable(chatId, 'findStoredView')) return null;
    const { messages } = await this.getMessages(chatId);
    const message = messageOfView(messages, { callId, toolId });
    return message ? message.mcpApps.find(view => view?.callId === callId) : null;
  }

  /**
   * Record files an MCP App view saved (`ui/download-file`) on the answer that
   * rendered the view, as that answer's artifacts. From then on they are what
   * the answer's own files are: listed, shared with the chat and deleted with
   * the answer.
   *
   * @param {string} chatId - Chat id.
   * @param {{callId: string, toolId: string}} view - The view's call and tool.
   * @param {Object[]} descriptors - Artifact descriptors already stored.
   * @param {Object} [options]
   * @param {number} [options.maxPerMessage] - Most view files one answer keeps.
   * @returns {Promise<{attached: boolean, reason?: 'not_found'|'limit'}>}
   */
  async attachViewArtifacts(chatId, { callId, toolId }, descriptors, options = {}) {
    const { maxPerMessage = MAX_VIEW_FILES_PER_MESSAGE } = options;
    if (!this._usable(chatId, 'attachViewArtifacts')) {
      return { attached: false, reason: 'not_found' };
    }
    return this._withChatLock(chatId, async () => {
      const { chat } = await this._loadChat(chatId);
      if (!chat) return { attached: false, reason: 'not_found' };
      const { stored, etag } = await this._loadMessages(chatId);
      const target = messageOfView(stored.messages, { callId, toolId });
      if (!target) return { attached: false, reason: 'not_found' };
      const existing = Array.isArray(target.artifacts) ? target.artifacts : [];
      const fromViews = existing.filter(artifact => artifact?.origin?.type === 'mcp-app').length;
      if (fromViews + descriptors.length > maxPerMessage) {
        return { attached: false, reason: 'limit' };
      }
      const messages = stored.messages.map(message =>
        message === target ? { ...message, artifacts: [...existing, ...descriptors] } : message
      );
      await this._writeMessages(chatId, {
        ownerId: chat.ownerId,
        messages,
        retiredRunIds: stored.retiredRunIds,
        etag
      });
      return { attached: true };
    });
  }

  /**
   * Record an edited version of a file on the answer that holds the file,
   * right after the file's last version there, so the versions stay together
   * in the chat's file list. From then on it is one of the answer's files:
   * listed, shared with the chat and deleted with the answer.
   *
   * @param {string} chatId - Chat id.
   * @param {string} rootId - The id of the file the versions start from.
   * @param {Object} descriptor - The new version's descriptor, already stored.
   * @param {Object} [options]
   * @param {number} [options.maxPerMessage] - Most edited files one answer keeps.
   * @returns {Promise<{attached: boolean, reason?: 'not_found'|'limit'|'name_taken',
   *   versions?: Object[]}>} `name_taken`: another version already has the
   *   descriptor's name; `versions` are the versions the answer holds now.
   */
  async attachEditedArtifact(chatId, rootId, descriptor, options = {}) {
    const { maxPerMessage = MAX_EDITED_FILES_PER_MESSAGE } = options;
    if (!this._usable(chatId, 'attachEditedArtifact')) {
      return { attached: false, reason: 'not_found' };
    }
    return this._withChatLock(chatId, async () => {
      const { chat } = await this._loadChat(chatId);
      if (!chat) return { attached: false, reason: 'not_found' };
      const { stored, etag } = await this._loadMessages(chatId);
      const target = messageOfArtifact(stored.messages, rootId);
      if (!target) return { attached: false, reason: 'not_found' };
      const existing = target.artifacts;
      const edited = existing.filter(artifact => artifact?.origin?.type === 'edited').length;
      if (edited + 1 > maxPerMessage) return { attached: false, reason: 'limit' };
      const versions = versionsOfArtifact(target, rootId);
      const name = String(descriptor?.name || '').toLowerCase();
      if (versions.some(artifact => String(artifact?.name || '').toLowerCase() === name)) {
        return { attached: false, reason: 'name_taken', versions };
      }
      const after = existing.indexOf(versions[versions.length - 1]) + 1;
      const artifacts = [...existing.slice(0, after), descriptor, ...existing.slice(after)];
      const messages = stored.messages.map(message =>
        message === target ? { ...message, artifacts } : message
      );
      await this._writeMessages(chatId, {
        ownerId: chat.ownerId,
        messages,
        retiredRunIds: stored.retiredRunIds,
        etag
      });
      return { attached: true };
    });
  }

  /**
   * Remove the compaction checkpoints of the runs whose turns an edit cut
   * off, before the next run of the chat reads them (#3192): it must not
   * answer from the results of a branch the person threw away. Runs before
   * the edited transcript is written; a failure is thrown, so the edit fails
   * and nothing of it is stored.
   * @private
   */
  async _dropCheckpointsOf(chatId, edited, entry) {
    // Every run the cut touches, also one whose question stays (a cut at its
    // answer or at a steer): a checkpoint cannot tell which part of its run
    // it came from. Only the run that writes the new entry keeps its own.
    const runIds = [
      ...new Set(edited.map(message => message?.runId).filter(id => id && id !== entry?.runId))
    ];
    if (runIds.length === 0) return;
    try {
      await this.checkpointStore().dropRuns(chatId, runIds);
    } catch (error) {
      this.logger.warn('Compaction checkpoints of removed turns not removed; the change fails', {
        component: COMPONENT,
        chatId,
        error: error.message
      });
      throw error;
    }
  }

  /**
   * Remove the evidence records of answers that left the transcript, and the
   * content no other record refers to. In the background, logged, never
   * thrown — the transcript is already written.
   *
   * @param {string} chatId - Chat id.
   * @param {Object[]} messages - Messages removed from the transcript.
   * @returns {void}
   * @private
   */
  _deleteEvidenceOf(chatId, messages) {
    const ids = messages
      .filter(message => message?.role === 'assistant' && message.id)
      .map(message => message.id);
    if (ids.length === 0) return;
    // Not awaited: the content sweep that follows must not hold the chat lock.
    void inBackground(() => this.evidenceStore().deleteMessages(chatId, ids), {
      component: COMPONENT,
      operation: 'delete evidence of removed messages',
      chatId
    });
  }

  /**
   * Mark a chat as seen — the counterpart of the `hasUnseenActivity` a turn
   * that finished without a connected client sets.
   *
   * @param {string} chatId - Chat id.
   * @returns {Promise<Object|null>} The stored chat, or null when it does not
   *   exist or cannot be stored.
   */
  async clearUnseen(chatId) {
    return this.updateChat(chatId, { hasUnseenActivity: false });
  }
}

/** @type {ChatRepository|null} */
let cachedRepository = null;
/** @type {import('../../storage/StorageProvider.js').StorageProvider|null} */
let cachedProvider = null;

/**
 * The process-wide chat repository over the bootstrapped storage provider.
 *
 * Rebuilt when the provider changes (a test swapping one in, a shutdown
 * followed by a fresh bootstrap) and cheap enough to call per request. Before
 * storage is up it returns a repository whose every method is a no-op, so
 * callers never branch on initialization order.
 *
 * @returns {ChatRepository}
 */
export function getChatRepository() {
  const provider = getStorage();
  if (!cachedRepository || cachedProvider !== provider) {
    cachedProvider = provider;
    cachedRepository = new ChatRepository({
      documents: readFacet(provider, 'documents'),
      locks: readFacet(provider, 'locks'),
      logger
    });
  }
  return cachedRepository;
}

export default ChatRepository;
