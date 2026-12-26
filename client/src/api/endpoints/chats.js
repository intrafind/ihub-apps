// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { apiClient } from '../client';
import { handleApiResponse } from '../utils/requestHandler';
import { createFileApi, PDF_REQUEST } from '../utils/fileApi';

/**
 * Durable chats (`/api/chats/*`) — list, open, rename and erase the chats the
 * server stored for the caller. The transcripts themselves are written off the
 * chat request path; nothing here creates or appends to a chat.
 *
 * Every call passes `cacheKey = null, ttl = null`: a chat list changes on every
 * turn, and a stale list would show a chat the user just deleted or hide the one
 * they just started. Like every endpoint module these resolve with the response
 * body (`handleApiResponse` unwraps the HTTP response), and none of them add
 * auth headers — the request interceptor in `api/client.js` does that.
 *
 * The routes answer `503 CHAT_PERSISTENCE_UNAVAILABLE` when the feature is off
 * or the storage provider did not come up, so callers should gate on
 * `platformConfig.chats.persistence` rather than probing.
 */

/**
 * One page of the caller's chats, newest activity first.
 *
 * The chat documents come back exactly as stored — no `appName`, `appColor`,
 * `appIcon` or recency group. Those are joined on the client from the apps list
 * it already holds (`useApps`) and computed from `lastMessageAt`
 * (`utils/chatGroups`).
 *
 * @param {Object} [options]
 * @param {number} [options.limit] - Page size; the server defaults to 30 and caps at 100.
 * @param {string|null} [options.cursor] - `nextCursor` from a previous page.
 * @returns {Promise<{ items: Object[], nextCursor: string|null }>} the response body, where each
 *   item is `{ id, ownerId, appId, modelId, title, titleSetByUser, createdAt, lastMessageAt,
 *   messageCount, activeRunId, hasUnseenActivity, status, runIds }`
 */
export const fetchChats = async (options = {}) => {
  const { limit, cursor } = options;

  return handleApiResponse(
    () => apiClient.get('/chats', { params: { limit, cursor } }),
    null, // never cached — a chat list must not be served stale
    null
  );
};

/**
 * One chat with its stored transcript. Opening a chat is what "seen" means, so
 * this also clears the chat's `hasUnseenActivity` flag server-side.
 *
 * @param {string} chatId - Chat id.
 * @returns {Promise<{ chat: Object, messages: Object[], version: number }>} the response body,
 *   where each message is `{ id, role, content, ts, runId, clientMessageId?, usage?, error?,
 *   finishReason?, attachments?, artifacts? }`, and each artifact descriptor is
 *   `{ id, kind, mimeType, bytes }` — the payload is fetched separately with
 *   {@link fetchChatArtifact}
 */
export const fetchChat = async chatId => {
  if (!chatId) {
    throw new Error('Missing required parameters');
  }

  return handleApiResponse(
    () => apiClient.get(`/chats/${encodeURIComponent(chatId)}`),
    null, // never cached — the transcript grows while the chat is open
    null
  );
};

/**
 * One artifact a turn of a chat produced — a generated image today — as a blob.
 *
 * Fetched rather than inlined in the transcript: an artifact is megabytes, and
 * opening a chat that produced a dozen of them would otherwise ship all of
 * them before the first word of the conversation appears.
 *
 * Through `apiClient` rather than as an `<img src>`: the URL needs the caller's
 * credentials, and not every authentication mode here puts those in a cookie —
 * a bearer token in `localStorage` reaches the server only on a request the
 * client makes itself.
 *
 * @param {string} chatId - Chat the artifact belongs to.
 * @param {string} artifactId - Artifact id from a message descriptor.
 * @returns {Promise<Blob>} the artifact bytes
 */
export const fetchChatArtifact = async (chatId, artifactId) => {
  if (!chatId || !artifactId) {
    throw new Error('Missing required parameters');
  }

  const response = await apiClient.get(
    `/chats/${encodeURIComponent(chatId)}/artifacts/${encodeURIComponent(artifactId)}`,
    { responseType: 'blob' }
  );
  return response.data;
};

/**
 * A web deck of the user's chat as a PowerPoint file, built by the server.
 *
 * @param {string} chatId
 * @param {string} artifactId - The deck's artifact id.
 * @returns {Promise<Blob>}
 */
export const fetchChatArtifactAsPptx = async (chatId, artifactId) => {
  if (!chatId || !artifactId) {
    throw new Error('Missing required parameters');
  }

  const response = await apiClient.get(
    `/chats/${encodeURIComponent(chatId)}/artifacts/${encodeURIComponent(artifactId)}`,
    // The server ends a conversion that takes too long; the client's own limit would repeat it.
    { responseType: 'blob', params: { format: 'pptx' }, timeout: 0 }
  );
  return response.data;
};

/**
 * A Word file or presentation a turn produced, as PDF. Rejects when the server cannot convert it.
 *
 * @param {string} chatId - Chat the artifact belongs to.
 * @param {string} artifactId - Artifact id from a message descriptor.
 * @param {{ signal?: AbortSignal }} [options]
 * @returns {Promise<Blob>}
 */
export const fetchChatArtifactPdf = async (chatId, artifactId, { signal } = {}) => {
  if (!chatId || !artifactId) {
    throw new Error('Missing required parameters');
  }

  const response = await apiClient.get(
    `/chats/${encodeURIComponent(chatId)}/artifacts/${encodeURIComponent(artifactId)}`,
    { ...PDF_REQUEST, signal }
  );
  return response.data;
};

/**
 * Save a draw.io diagram edited in the draw.io editor as a new version of a
 * chat file (Edit in draw.io). The original stays; the answer gets a new file
 * next to it.
 *
 * @param {string} chatId - The owner's chat.
 * @param {string} artifactId - The `.drawio` file that was opened.
 * @param {string} text - The diagram as the editor saved it (`<mxfile>` XML).
 * @returns {Promise<Object>} The new file's artifact descriptor.
 */
export const reviseChatArtifact = async (chatId, artifactId, text) => {
  const { data } = await apiClient.post(
    `/chats/${encodeURIComponent(chatId)}/artifacts/${encodeURIComponent(artifactId)}/_revise`,
    { text }
  );
  return data;
};

/**
 * What the provider embedded in a stored generated image (EU AI Act Art. 50(2)):
 * the result of reading its Content Credentials (C2PA) when it was generated.
 * Rejects with a 404 when no record was kept, which callers treat as "nothing to show".
 *
 * @param {string} chatId - Chat the artifact belongs to.
 * @param {string} artifactId - Artifact id from a message descriptor.
 * @returns {Promise<{outputId: string, createdAt?: string, providerMarking: Object}>}
 */
export const fetchChatArtifactProvenance = async (chatId, artifactId) => {
  if (!chatId || !artifactId) {
    throw new Error('Missing required parameters');
  }
  const response = await apiClient.get(
    `/chats/${encodeURIComponent(chatId)}/artifacts/${encodeURIComponent(artifactId)}/provenance`
  );
  return response.data;
};

/**
 * Descriptors of everything a chat produced, newest first — the index the
 * Artifacts panel lists. Never payloads.
 *
 * @param {string} chatId - Chat id.
 * @returns {Promise<{ items: Object[] }>} the response body
 */
export const fetchChatArtifacts = async chatId => {
  if (!chatId) {
    throw new Error('Missing required parameters');
  }
  return handleApiResponse(
    () => apiClient.get(`/chats/${encodeURIComponent(chatId)}/artifacts`),
    null, // never cached — every answer can add to it
    null
  );
};

/**
 * Several of a chat's artifacts as one ZIP archive, or all of them when no
 * ids are given.
 *
 * @param {string} chatId - Chat id.
 * @param {string[]} [artifactIds] - Ids to pack; omitted packs every artifact.
 * @returns {Promise<Blob>} the archive
 */
export const downloadChatArtifactsZip = async (chatId, artifactIds) => {
  if (!chatId) {
    throw new Error('Missing required parameters');
  }
  const response = await apiClient.post(
    `/chats/${encodeURIComponent(chatId)}/artifacts/zip`,
    Array.isArray(artifactIds) ? { artifactIds } : {},
    { responseType: 'blob' }
  );
  return response.data;
};

/**
 * Rename a chat. The server caps the title and marks it as user-set so no later
 * turn derives a title over it; an empty title clears that mark instead.
 *
 * @param {string} chatId - Chat id.
 * @param {string} title - New title.
 * @returns {Promise<{ chat: Object }>} the response body
 */
export const renameChat = async (chatId, title) => {
  if (!chatId) {
    throw new Error('Missing required parameters');
  }

  return handleApiResponse(
    () => apiClient.patch(`/chats/${encodeURIComponent(chatId)}`, { title: title ?? '' }),
    null,
    null
  );
};

/**
 * Set the projects attached to a stored chat: the projects its questions can
 * draw on besides its own container. The list replaces the attached ones, so
 * taking a project away is the same call.
 *
 * @param {string} chatId - Chat id.
 * @param {string[]} projectIds - The projects that stay attached.
 * @returns {Promise<{ chat: Object }>} the response body; `chat.attachedProjectIds` is the list now
 */
export const setChatAttachedProjects = async (chatId, projectIds) => {
  if (!chatId) {
    throw new Error('Missing required parameters');
  }

  return handleApiResponse(
    () =>
      apiClient.patch(`/chats/${encodeURIComponent(chatId)}`, {
        attachedProjectIds: Array.isArray(projectIds) ? projectIds : []
      }),
    null,
    null
  );
};

/**
 * Erase a chat, its transcript and the runs it produced. Reports success even
 * when a concurrent delete won the race — the postcondition holds either way.
 *
 * @param {string} chatId - Chat id.
 * @returns {Promise<{ deleted: boolean }>} the response body
 */
export const deleteChat = async chatId => {
  if (!chatId) {
    throw new Error('Missing required parameters');
  }

  return handleApiResponse(
    () => apiClient.delete(`/chats/${encodeURIComponent(chatId)}`),
    null,
    null
  );
};

/**
 * Keep a temporary chat: from now on it is listed in the history, can be
 * shared and follows the history's retention. There is no way back.
 *
 * @param {string} chatId - Chat id.
 * @returns {Promise<{ chat: Object }>} the response body
 */
export const keepChat = async chatId => {
  if (!chatId) {
    throw new Error('Missing required parameters');
  }

  return handleApiResponse(
    () => apiClient.patch(`/chats/${encodeURIComponent(chatId)}`, { temporary: false }),
    null,
    null
  );
};

/**
 * The follow-ups of a chat that wait for their time (`GET /api/chats/:chatId/events`,
 * pending, type `followup`), oldest first.
 *
 * @param {string} chatId - Chat id.
 * @returns {Promise<Array<{id: string, dueAt: string, text: string, cancelOn: string[],
 *   actions: string[]}>>} the follow-ups
 */
export const fetchChatFollowUps = async chatId => {
  if (!chatId) throw new Error('Missing required parameters');
  const body = await handleApiResponse(
    () => apiClient.get(`/chats/${encodeURIComponent(chatId)}/events?state=pending&limit=200`),
    null,
    null,
    false
  );
  return (Array.isArray(body?.items) ? body.items : []).filter(item => item.type === 'followup');
};

/**
 * Cancel a follow-up of a chat (`DELETE /api/chats/:chatId/events/:eventId`).
 * Answers 409 `FOLLOWUP_NOT_PENDING` once it started.
 *
 * @param {string} chatId - Chat id.
 * @param {string} eventId - The follow-up's id.
 * @returns {Promise<void>}
 */
export const cancelChatFollowUp = async (chatId, eventId) => {
  if (!chatId || !eventId) throw new Error('Missing required parameters');
  await handleApiResponse(
    () =>
      apiClient.delete(
        `/chats/${encodeURIComponent(chatId)}/events/${encodeURIComponent(eventId)}`
      ),
    null,
    null,
    false
  );
};

/**
 * The sub-agents of a chat that work in the background now
 * (`GET /api/chats/:chatId/delegates`): `{ runId, title, startedAt, actions }`.
 *
 * @param {string} chatId
 * @returns {Promise<Object[]>}
 */
export const fetchChatBackgroundSubAgents = async chatId => {
  if (!chatId) throw new Error('Missing required parameters');
  const body = await handleApiResponse(
    () => apiClient.get(`/chats/${encodeURIComponent(chatId)}/delegates?limit=50`),
    null,
    null,
    false
  );
  return (Array.isArray(body?.items) ? body.items : []).filter(
    item => item.background === true && item.state === 'running'
  );
};

/**
 * The tokens a chat has used (`GET /api/chats/:chatId/usage`):
 * `{ inputTokens, outputTokens, answers, helpers, subAgents }`.
 *
 * @param {string} chatId
 * @returns {Promise<Object>}
 */
export const fetchChatUsage = async chatId => {
  if (!chatId) throw new Error('Missing required parameters');
  return handleApiResponse(
    () => apiClient.get(`/chats/${encodeURIComponent(chatId)}/usage`),
    null,
    null,
    false
  );
};

/**
 * Stop a sub-agent of a chat that works in the background
 * (`POST /api/chats/:chatId/delegates/:runId/_cancel`). Answers 404 once it ended.
 *
 * @param {string} chatId
 * @param {string} runId
 * @returns {Promise<void>}
 */
export const stopChatSubAgent = async (chatId, runId) => {
  if (!chatId || !runId) throw new Error('Missing required parameters');
  await handleApiResponse(
    () =>
      apiClient.post(
        `/chats/${encodeURIComponent(chatId)}/delegates/${encodeURIComponent(runId)}/_cancel`
      ),
    null,
    null,
    false
  );
};

/**
 * The files uploaded to a chat (`/api/chats/:chatId/files`): the composer's
 * pre-upload, the Files drawer's list, preview, original download and delete.
 * See `api/utils/fileApi.js` for the calls.
 */
const chatFiles = createFileApi('/chats');

/** Upload one file (or its extracted text) to a chat before the message is sent. */
export const uploadChatFile = (chatId, payload, options) =>
  chatFiles.upload(chatId, payload, options);

/** @returns {Promise<{ items: Object[] }>} descriptors of the chat's uploaded files */
export const fetchChatFiles = chatId => chatFiles.list(chatId);

/** The extracted text of an uploaded file. */
export const fetchChatFileText = (chatId, fileId) => chatFiles.text(chatId, fileId);

/** The original binary of an uploaded file (rejects with 410 once it was discarded). */
export const fetchChatFileBlob = (chatId, fileId) => chatFiles.blob(chatId, fileId);

/** An uploaded Word file or presentation as PDF. */
export const fetchChatFilePdf = (chatId, fileId, options) => chatFiles.pdf(chatId, fileId, options);

/** Delete an uploaded file; `onlyOriginal` drops just its binary and keeps the text. */
export const deleteChatFile = (chatId, fileId, options) =>
  chatFiles.remove(chatId, fileId, options);
