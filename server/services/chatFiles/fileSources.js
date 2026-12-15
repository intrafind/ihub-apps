// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Direct server-side ingest of files that live in a connected system: the
 * server fetches the raw bytes itself with the signed-in user's stored
 * credentials and passes them to `ingestChatFile`, so the original is kept (and
 * can serve as a template) without the file taking a detour through the browser.
 *
 *   { source: { kind: 'nextcloud' | 'office365' | 'google-drive' | 'ifinder-document'
 *                     | 'ifinder-query', ref, name?, refreshOnRun? } }
 *
 * The `ref` is the one the project item kinds use (`services/projects/kinds`):
 * `{providerId, path}` for Nextcloud, `{providerId, fileId, driveId?}` for
 * OneDrive/SharePoint, `{providerId, fileId}` for Google Drive (Docs, Sheets and
 * Slides are exported to `.docx`, `.xlsx`, `.pptx`), `{documentId, searchProfile?}`
 * for an iFinder document, and the saved-search ref `{query, searchProfile?, maxResults?,
 * filters?, sort?}` for an iFinder search: the server runs the search with the user's rights and
 * stores the text of its best documents as one file ({@link fetchIfinderSearch}). The downloads go through the integration services, which honor the
 * SSL whitelist and proxy settings (`utils/httpConfig.js`).
 *
 * The `source` stays on the stored file. A task file with `refreshOnRun: true` is
 * fetched again at the start of every run, with the task owner's credentials
 * ({@link refreshTaskFiles}).
 *
 * @module services/chatFiles/fileSources
 */
import configCache from '../../configCache.js';
import logger from '../../utils/logger.js';
import { getItemKind, isItemKindEnabled } from '../projects/kinds/registry.js';
import { IFINDER_NOT_GRANTED_MESSAGE, mayUseIFinder } from '../integrations/ifinderGrant.js';
import '../projects/kinds/cloudKinds.js';
import { savedSearchName } from '../projects/kinds/linkKinds.js';
import { knowledgeCodeOf } from '../integrations/ifinder/IFinderError.js';
import { chatFilePolicy } from './chatFilePolicy.js';
import { ChatFileQuotaError, getChatFileRepository } from './ChatFileRepository.js';
import { ChatFileError, ingestChatFile } from './ChatFileService.js';

const COMPONENT = 'ChatFileSources';

/** The systems a file can be fetched from. */
export const FILE_SOURCE_KINDS = Object.freeze([
  'nextcloud',
  'office365',
  'google-drive',
  'ifinder-document',
  'ifinder-query'
]);

/**
 * Files copied from inside iHub ("Use in app"): a generated file of a chat the
 * user may read (`{ chatId | shareId, artifactId }`), or a project document
 * (`{ projectId, itemId }`). A copy, never a link: the chat file stays when
 * the source chat, share or document goes, and it is never refreshed.
 */
export const COPY_SOURCE_KINDS = Object.freeze(['chat-artifact', 'project-item']);

const STATUS_BY_SOURCE_CODE = {
  SOURCE_FORBIDDEN: 403,
  SOURCE_GONE: 404,
  SOURCE_TIMEOUT: 504,
  FEATURE_DISABLED: 403,
  KIND_DISABLED: 400,
  INVALID_REF: 400
};

/**
 * Refusals of the integration a document comes from (`connectors/ifinder/files.js` `checkedRef`):
 * its groups do not grant the user the integration, or the search profile is not one the user (or
 * the app the request names) may read in. Answered as `SOURCE_FORBIDDEN` (403), as a refused grant
 * already is before the provider is asked: a refusal the client reports and does not retry in the
 * browser, where the same check refuses it.
 */
const FORBIDDEN_INTEGRATION_CODES = new Set([
  'INTEGRATION_NOT_GRANTED',
  'INTEGRATION_SCOPE_NOT_ALLOWED'
]);

/**
 * Read a provider's content (a buffer, a string or a stream) into a buffer,
 * stopping at `maxBytes`.
 *
 * @param {{body?: Buffer|string, stream?: AsyncIterable<Buffer>}} content
 * @param {number} maxBytes - 0 or less: no cap.
 * @returns {Promise<Buffer>}
 */
async function readContent(content, maxBytes) {
  const tooLarge = size =>
    new ChatFileQuotaError(
      'QUOTA_FILE_BYTES',
      `The file exceeds the maximum size of ${Math.floor(maxBytes / (1024 * 1024))} MB`,
      { limit: maxBytes, size },
      413
    );
  if (content.body !== undefined && content.body !== null) {
    const buffer = Buffer.isBuffer(content.body) ? content.body : Buffer.from(content.body);
    if (maxBytes > 0 && buffer.length > maxBytes) throw tooLarge(buffer.length);
    return buffer;
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of content.stream || []) {
    size += chunk.length;
    if (maxBytes > 0 && size > maxBytes) {
      content.stream.destroy?.();
      throw tooLarge(size);
    }
    chunks.push(Buffer.from(chunk));
  }
  return Buffer.concat(chunks);
}

/**
 * Translate what a connector threw into an answer the routes understand.
 *
 * @param {Error} error
 * @param {string} kind
 * @returns {Error}
 */
function failureOf(error, kind) {
  if (error instanceof ChatFileError || error instanceof ChatFileQuotaError) return error;
  const code = error?.code;
  if (FORBIDDEN_INTEGRATION_CODES.has(code) || (!code && error?.status === 403)) {
    return new ChatFileError('SOURCE_FORBIDDEN', error.message, 403);
  }
  if (!code && error?.status === 404) {
    return new ChatFileError('SOURCE_GONE', error.message, 404);
  }
  if (code && STATUS_BY_SOURCE_CODE[code]) {
    return new ChatFileError(
      code === 'SOURCE_FORBIDDEN' || code === 'SOURCE_GONE' ? code : 'SOURCE_UNAVAILABLE',
      error.message,
      STATUS_BY_SOURCE_CODE[code]
    );
  }
  return new ChatFileError(
    'SOURCE_FAILED',
    `The file could not be fetched from ${kind}: ${error?.message || 'unknown error'}`,
    502
  );
}

let ifinderProviderOverride = null;

/**
 * Replace the iFinder source provider, or restore it (`null`). A seam for tests,
 * which have no iFinder to download from.
 *
 * @param {{content: Function}|null} provider
 */
export function setIfinderProviderForTests(provider) {
  ifinderProviderOverride = provider;
}

async function ifinderProvider() {
  if (ifinderProviderOverride) return ifinderProviderOverride;
  return (await import('../sources/providers/ifinder.js')).default;
}

/** The file name a `Content-Disposition` header carries, when it has one. */
function dispositionFileName(header) {
  if (typeof header !== 'string') return null;
  const star = /filename\*\s*=\s*(?:[\w-]+'[^']*')?([^;]+)/i.exec(header);
  const plain = /filename\s*=\s*"?([^";]+)"?/i.exec(header);
  const raw = (star ? star[1] : plain?.[1])?.trim();
  if (!raw) return null;
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

/**
 * Whether the original of an iFinder document is not there to download, while its text may be:
 * iFinder offers no download link for it (`noOriginal`), or answers 404 for it. A refusal (403), a
 * timeout or an iFinder that is down is none of these: the text would fail the same way, and is
 * not asked for.
 *
 * @param {unknown} error - What the provider threw for the original.
 * @returns {boolean}
 */
function originalMissing(error) {
  return error?.noOriginal === true || error?.status === 404 || error?.code === 'SOURCE_GONE';
}

/**
 * Fetch one iFinder document. iFinder serves the original through its document
 * link; a document without one is read as text.
 *
 * The search profile of the reference is checked by the provider (`checkedRef`): a profile that is
 * not on the user's own list is accepted when it is the one the app (`appId`) pins or starts in.
 *
 * @param {Object} params
 * @param {{documentId: string, searchProfile?: string}} params.ref
 * @param {Object} params.user
 * @param {number} params.maxBytes
 * @param {string} [params.appId] - The app the file is attached for.
 * @returns {Promise<{bytes: Buffer, contentType: string, name: string, lastModified: null, ref: Object}>}
 */
async function fetchIfinderDocument({ ref, user, maxBytes, appId }) {
  // The one iFinder grant (`ifinderGrant.js`, as for project items and the pickers): a user
  // whose groups may not use the iFinder integration may not pull its documents through a chat
  // either. Without an installed `ifinder` (an iFinder set up by environment only) the built-in
  // id and definition decide, as everywhere else.
  if (!mayUseIFinder(user)) {
    throw new ChatFileError('SOURCE_FORBIDDEN', IFINDER_NOT_GRANTED_MESSAGE, 403);
  }
  const provider = await ifinderProvider();
  const request = {
    id: ref.documentId,
    ...(ref.searchProfile ? { scope: ref.searchProfile } : {})
  };
  const app = typeof appId === 'string' && appId ? { appId } : {};
  let content;
  let text = false;
  try {
    content = await provider.content({ ref: request, user, format: 'original', ...app });
  } catch (error) {
    if (!originalMissing(error)) throw error;
    content = await provider.content({ ref: request, user, format: 'text', ...app });
    text = true;
  }
  const bytes = await readContent(content, maxBytes);
  const isText = text || String(content.contentType || '').startsWith('text/');
  const name =
    content.fileName ||
    dispositionFileName(content.contentDisposition) ||
    `${ref.documentId}${isText ? '.txt' : ''}`;
  return {
    bytes,
    contentType: String(content.contentType || (text ? 'text/plain' : 'application/octet-stream')),
    name,
    lastModified: null,
    ref
  };
}

let ifinderSearchOverride = null;

/**
 * Replace what runs an iFinder search for {@link fetchIfinderSearch}, or restore it (`null`). A
 * seam for tests, which have no iFinder to search.
 *
 * @param {{getCachedContent: Function}|null} handler
 */
export function setIfinderSearchHandlerForTests(handler) {
  ifinderSearchOverride = handler;
}

async function ifinderSearchHandler() {
  if (ifinderSearchOverride) return ifinderSearchOverride;
  const { createSourceManager } = await import('../../sources/index.js');
  return createSourceManager().getHandler('ifinder');
}

/** The longest name a stored iFinder search takes (the browser's `MAX_SEARCH_NAME_LENGTH`). */
const MAX_SEARCH_NAME_CHARS = 300;

/**
 * The file name of a stored iFinder search: the name the user gave it, without control
 * characters, path separators or a `.txt` it already ends in, else the default name
 * ("iFinder search, 2 filters"), which never holds the query. Always ends in `.txt`.
 *
 * @param {unknown} name - `source.name`.
 * @param {Object} ref - The checked search.
 * @returns {string}
 *
 * @example
 * searchFileName('Contracts 2026', { query: 'sla' }); // 'Contracts 2026.txt'
 * searchFileName('', { query: 'sla', filters: [{}] }); // 'iFinder search, 1 filter.txt'
 */
export function searchFileName(name, ref) {
  const given =
    typeof name === 'string'
      ? name
          .replace(/[\u0000-\u001f\u007f/\\]/g, ' ')
          .replace(/\.txt$/i, '')
          .replace(/\s+/g, ' ')
          .trim()
          .slice(0, MAX_SEARCH_NAME_CHARS)
      : '';
  return `${given || savedSearchName(ref, 'en')}.txt`;
}

/** What a failed iFinder search is told as, by code: ours, never the handler's message. */
const SEARCH_FAILURES = Object.freeze({
  SOURCE_FORBIDDEN: ['SOURCE_FORBIDDEN', 'iFinder refused this search for your account', 403],
  SOURCE_GONE: ['SOURCE_GONE', 'The iFinder search found no documents you can read', 404],
  INTEGRATION_SCOPE_NOT_ALLOWED: [
    'SOURCE_FORBIDDEN',
    'The search profile of this search is not available to you',
    403
  ],
  INVALID_REF: ['SOURCE_INVALID', 'The filters of this search do not fit its search profile', 400],
  SOURCE_TIMEOUT: ['SOURCE_UNAVAILABLE', 'iFinder did not answer in time', 504],
  SOURCE_FAILED: ['SOURCE_FAILED', 'iFinder could not run this search right now', 502]
});

/**
 * The error of a failed iFinder search, classified by the facts the error carries
 * (`knowledgeCodeOf`), never by its message, which can hold the search terms.
 *
 * @param {Error} error
 * @returns {ChatFileError}
 */
function searchFailureOf(error) {
  if (error instanceof ChatFileError || error instanceof ChatFileQuotaError) return error;
  // The project checks (`checkSearchProfile`) answer with codes of their own.
  if (error?.code === 'INTEGRATION_NOT_GRANTED') {
    return new ChatFileError('SOURCE_FORBIDDEN', IFINDER_NOT_GRANTED_MESSAGE, 403);
  }
  const code = error?.code === 'SOURCE_FORBIDDEN' ? 'SOURCE_FORBIDDEN' : knowledgeCodeOf(error);
  const [chatCode, message, status] = SEARCH_FAILURES[code] || SEARCH_FAILURES.SOURCE_FAILED;
  return new ChatFileError(chatCode, message, status);
}

/**
 * The text of a stored iFinder search: one line that says what it is, then each document as the
 * project's saved search hands it to the model (`<document id title link>…</document>`).
 *
 * No time goes into the text: the same documents give the same bytes, so a task file's refresh
 * reports "unchanged" when the search found nothing new ({@link refreshTaskFiles} compares
 * hashes). The file's own dates say when it was stored.
 *
 * @param {Object} ref - The checked search.
 * @param {string} name - The file's name without `.txt`.
 * @param {{content?: unknown, metadata?: Object}} result - The handler's answer.
 * @returns {string}
 */
function searchFileText(ref, name, result) {
  const metadata = result?.metadata || {};
  const loaded = Number.isInteger(metadata.loadedDocuments) ? metadata.loadedDocuments : null;
  const total = Number.isInteger(metadata.totalFound) ? metadata.totalFound : null;
  const profile = metadata.searchProfile || ref.searchProfile;
  const parts = [
    `iFinder search "${name}"`,
    `query: ${ref.query}`,
    ...(profile ? [`search profile: ${profile}`] : []),
    ...(Array.isArray(ref.filters) && ref.filters.length > 0
      ? [
          `filters: ${ref.filters
            .map(filter => `${filter.facet}=${(filter.values || []).join('|')}`)
            .join('; ')}`
        ]
      : []),
    ...(loaded !== null
      ? [`the best ${loaded}${total !== null ? ` of ${total}` : ''} documents found`]
      : [])
  ];
  const content =
    typeof result?.content === 'string' ? result.content : String(result?.content || '');
  return `${parts.join(' · ')}\n\n${content}\n`;
}

/**
 * How old an iFinder answer a stored search may reuse, in seconds: the handler caches a read for
 * an hour, and "Attach this search" promises the documents as the search finds them now.
 */
const SEARCH_FILE_CACHE_TTL_SECONDS = 60;

/**
 * Run an iFinder search and keep the text of its best documents as one file: what the chat's
 * "Attach this search" stores. A chat file is a snapshot of the search as it ran; a task file
 * with `refreshOnRun` runs it again at the start of every run ({@link refreshTaskFiles}).
 *
 * The checks are those of a project's saved search: the iFinder grant, the search profile on the
 * user's own list and the filters against that profile's facets (`ifinder-query`'s `prepare`),
 * and the read itself compiles the filters for the reader again (`IFinderHandler`). A search
 * needs a query: an empty one means "the chat's question" in a project, which a file cannot hold.
 *
 * @param {Object} params
 * @param {Object} params.ref - The parsed `ifinder-query` ref.
 * @param {unknown} [params.name] - The name the user gave the search.
 * @param {Object} params.user
 * @param {number} params.maxBytes
 * @param {Object} params.definition - The `ifinder-query` item kind.
 * @param {AbortSignal} [params.signal]
 * @returns {Promise<{bytes: Buffer, contentType: string, name: string, lastModified: null, ref: Object}>}
 */
async function fetchIfinderSearch({ ref, name, user, maxBytes, definition, signal }) {
  if (!mayUseIFinder(user)) {
    throw new ChatFileError('SOURCE_FORBIDDEN', IFINDER_NOT_GRANTED_MESSAGE, 403);
  }
  if (!ref.query.trim()) {
    throw new ChatFileError('SOURCE_INVALID', 'An iFinder search in a chat needs a query', 400);
  }
  let checked = ref;
  let result;
  try {
    const prepared = await definition.prepare?.(ref, { user });
    checked = prepared?.ref ?? ref;
    const handler = await ifinderSearchHandler();
    result = await handler.getCachedContent({
      query: checked.query,
      searchProfile: checked.searchProfile,
      maxResults: checked.maxResults,
      maxLength: checked.maxLength,
      filters: checked.filters,
      sort: checked.sort,
      user,
      signal,
      chatId: 'chat-file',
      cacheTtlSeconds: SEARCH_FILE_CACHE_TTL_SECONDS
    });
  } catch (error) {
    throw searchFailureOf(error);
  }
  // Nothing to keep: a file of no documents would tell the model nothing.
  if (!result?.content) {
    const [code, message, status] = SEARCH_FAILURES.SOURCE_GONE;
    throw new ChatFileError(code, message, status);
  }
  const fileName = searchFileName(name, checked);
  const bytes = Buffer.from(searchFileText(checked, fileName.slice(0, -4), result), 'utf8');
  if (maxBytes > 0 && bytes.length > maxBytes) {
    throw new ChatFileQuotaError(
      'QUOTA_FILE_BYTES',
      `The file exceeds the maximum size of ${Math.floor(maxBytes / (1024 * 1024))} MB`,
      { limit: maxBytes, size: bytes.length },
      413
    );
  }
  return { bytes, contentType: 'text/plain', name: fileName, lastModified: null, ref: checked };
}

/**
 * Read a file from inside iHub for a copy into a chat: a chat artifact or a
 * project document, with the user's own access to it.
 *
 * @returns {Promise<{bytes: Buffer, contentType: string, name: string, lastModified: string|null, ref: Object}>}
 */
async function fetchCopySource({ kind, ref, user, maxBytes }) {
  if (!user?.id || user.id === 'anonymous') {
    throw new ChatFileError('SOURCE_FORBIDDEN', 'Sign in to use a file in an app', 403);
  }
  let file;
  try {
    // Loaded on use: the chat and project stores import the chat files.
    if (kind === 'chat-artifact') {
      const { readChatArtifact } = await import('../artifacts/artifactAccess.js');
      const artifact = await readChatArtifact(ref, user);
      file = {
        bytes: artifact.bytes,
        contentType: artifact.mimeType,
        name: artifact.name,
        lastModified: null,
        // What the copy records: never the owner's chat id behind a share.
        ref:
          artifact.from.type === 'share'
            ? { shareId: artifact.from.shareId, artifactId: artifact.from.artifactId }
            : { chatId: artifact.from.chatId, artifactId: artifact.from.artifactId }
      };
    } else {
      const { readProjectItemFile } = await import('../projects/projectItemFile.js');
      file = await readProjectItemFile(ref, user);
    }
  } catch (error) {
    if (error?.code === 'NOT_FOUND') {
      throw new ChatFileError('SOURCE_GONE', 'The file does not exist or is not yours to use', 404);
    }
    if (error?.code === 'BAD_REQUEST' || error?.code === 'INVALID_REF') {
      throw new ChatFileError('SOURCE_INVALID', error.message, 400);
    }
    throw failureOf(error, kind);
  }
  if (maxBytes > 0 && file.bytes.length > maxBytes) {
    throw new ChatFileQuotaError(
      'QUOTA_FILE_BYTES',
      `The file exceeds the maximum size of ${Math.floor(maxBytes / (1024 * 1024))} MB`,
      { limit: maxBytes, size: file.bytes.length },
      413
    );
  }
  return {
    bytes: file.bytes,
    contentType: file.contentType || 'application/octet-stream',
    name: file.name || 'document',
    lastModified: file.lastModified || null,
    ref: file.ref
  };
}

/**
 * Fetch one file from a connected system.
 *
 * @param {Object} params
 * @param {{kind: string, ref: Object}} params.source
 * @param {Object} params.user - The principal whose stored credentials are used.
 * @param {number} [params.maxBytes] - Size cap (`maxFileBytes` of the policy).
 * @param {AbortSignal} [params.signal]
 * @param {string} [params.appId] - The app the file is fetched for (`appConfig.id`): an iFinder
 *   document may be read in the search profile that app pins or starts in.
 * @returns {Promise<{bytes: Buffer, contentType: string, name: string, lastModified: string|null, ref: Object}>}
 * @throws {ChatFileError} `SOURCE_INVALID` (400), `SOURCE_UNAVAILABLE` (400/403/504), `SOURCE_FORBIDDEN` (403),
 *   `SOURCE_GONE` (404), `SOURCE_FAILED` (502); `ChatFileQuotaError` for a file over the size cap.
 */
export async function fetchSourceFile({ source, user, maxBytes = 0, signal, appId } = {}) {
  const kind = source?.kind;
  if (COPY_SOURCE_KINDS.includes(kind)) {
    return fetchCopySource({ kind, ref: source.ref, user, maxBytes });
  }
  if (!FILE_SOURCE_KINDS.includes(kind)) {
    throw new ChatFileError(
      'SOURCE_INVALID',
      `"source.kind" must be one of: ${[...FILE_SOURCE_KINDS, ...COPY_SOURCE_KINDS].join(', ')}`,
      400
    );
  }
  const definition = getItemKind(kind);
  if (!definition) {
    throw new ChatFileError('SOURCE_UNAVAILABLE', `${kind} is not available here`, 400);
  }
  const platform = configCache.getPlatform?.() || {};
  const features = configCache.getFeatures?.() || {};
  // A `fetch` that exists for the cloud kinds checks the integrations feature
  // itself; the kind's own `enabled` says whether an installation is configured.
  if (!isItemKindEnabled(kind, { platform, features })) {
    throw new ChatFileError(
      'SOURCE_UNAVAILABLE',
      `${kind} is not enabled on this installation`,
      400
    );
  }
  if (!user?.id || user.id === 'anonymous') {
    throw new ChatFileError(
      'SOURCE_FORBIDDEN',
      'Sign in to attach files from a connected system',
      403
    );
  }
  const parsed = definition.refSchema.safeParse(source.ref);
  if (!parsed.success) {
    throw new ChatFileError(
      'SOURCE_INVALID',
      `"source.ref" is not valid for ${kind}: ${parsed.error.issues
        .map(issue => `${issue.path.join('.') || 'ref'}: ${issue.message}`)
        .join('; ')}`,
      400
    );
  }
  const ref = parsed.data;

  try {
    if (kind === 'ifinder-document') {
      return await fetchIfinderDocument({ ref, user, maxBytes, appId });
    }
    if (kind === 'ifinder-query') {
      return await fetchIfinderSearch({
        ref,
        name: source.name,
        user,
        maxBytes,
        definition,
        signal
      });
    }
    const fetched = await definition.fetch({ ref }, { user, signal });
    const bytes = Buffer.isBuffer(fetched.bytes) ? fetched.bytes : Buffer.from(fetched.bytes || []);
    if (maxBytes > 0 && bytes.length > maxBytes) {
      throw new ChatFileQuotaError(
        'QUOTA_FILE_BYTES',
        `The file exceeds the maximum size of ${Math.floor(maxBytes / (1024 * 1024))} MB`,
        { limit: maxBytes, size: bytes.length },
        413
      );
    }
    return {
      bytes,
      contentType: fetched.contentType || 'application/octet-stream',
      name: fetched.name || ref.name || 'document',
      lastModified: fetched.lastModified || null,
      ref
    };
  } catch (error) {
    throw failureOf(error, kind);
  }
}

/**
 * Fetch a file from a connected system and store it.
 *
 * Whatever the storage mode, the server fetched the bytes itself, so
 * `client_text_only` (no original file crosses the *browser's* network) is
 * served as `server_text_only`: the text is stored, the file is not.
 *
 * @param {Object} params
 * @param {{kind: string, ref: Object, refreshOnRun?: boolean}} params.source
 * @param {Object} params.user
 * @param {{type: 'chat'|'task', id: string}} params.scope
 * @param {string|null} params.ownerId
 * @param {Object|null} [params.appConfig]
 * @param {Object} [params.policy]
 * @param {Object} [params.store]
 * @param {string|null} [params.id] - Replace this stored file (a refresh).
 * @param {Awaited<ReturnType<typeof fetchSourceFile>>} [params.prefetched] - The file, when the caller already fetched it.
 * @param {AbortSignal} [params.signal]
 * @returns {Promise<Object>} The stored file's descriptor.
 */
export async function ingestFromSource({
  source,
  user,
  scope,
  ownerId,
  appConfig = null,
  policy = null,
  store = null,
  id = null,
  prefetched = null,
  signal,
  countEvidence = false
}) {
  const settings = policy || chatFilePolicy(appConfig);
  const fetched =
    prefetched ||
    (await fetchSourceFile({
      source,
      user,
      maxBytes: settings.quotas?.maxFileBytes ?? settings.maxFileBytes ?? 0,
      signal,
      appId: appConfig?.id
    }));
  const mode =
    settings.storageMode === 'client_text_only' ? 'server_text_only' : settings.storageMode;
  return ingestChatFile({
    scope,
    ownerId,
    name: fetched.name,
    mimeType: fetched.contentType,
    buffer: fetched.bytes,
    origin: 'connector',
    // Only a task keeps its files fresh; a chat file is a snapshot.
    source: {
      kind: source.kind,
      ref: fetched.ref,
      ...(source.refreshOnRun === true &&
      scope.type === 'task' &&
      !COPY_SOURCE_KINDS.includes(source.kind)
        ? { refreshOnRun: true }
        : {}),
      lastFetchedAt: new Date().toISOString(),
      ...(fetched.lastModified ? { sourceModified: fetched.lastModified } : {})
    },
    ...(id ? { id } : {}),
    countEvidence,
    appConfig,
    policy: { ...settings, storageMode: mode },
    store
  });
}

/**
 * Fetch again every file of a task that is kept fresh (`source.refreshOnRun`),
 * with the task owner's credentials, at the start of a run. A file that cannot be
 * refreshed (access revoked, document gone, system down) keeps its last stored
 * version; the run goes on and is told.
 *
 * Never throws.
 *
 * @param {string} taskId
 * @param {Object} user - The task owner as a principal.
 * @param {Object} [options]
 * @param {string|null} [options.ownerId] - Owner id the task's files are stored under (quotas).
 * @param {Object} [options.store]
 * @param {Object|null} [options.appConfig]
 * @param {AbortSignal} [options.signal]
 * @returns {Promise<Array<{fileId: string, name: string, status: 'refreshed'|'unchanged'|'failed', error?: string, code?: string}>>}
 */
export async function refreshTaskFiles(
  taskId,
  user,
  { ownerId = null, store = null, appConfig = null, signal } = {}
) {
  const repo = store || getChatFileRepository();
  if (!taskId || !repo?.isAvailable?.()) return [];
  const scope = { type: 'task', id: taskId };
  const results = [];
  let files;
  try {
    files = (await repo.list(scope)).filter(file => file.source?.refreshOnRun === true);
  } catch (error) {
    logger.warn('Could not list the task files to refresh', {
      component: COMPONENT,
      taskId,
      error: error.message
    });
    return [];
  }
  for (const file of files) {
    try {
      const before = file.sha256;
      const fetched = await fetchSourceFile({
        // A stored search keeps the name it was attached under.
        source:
          file.source?.kind === 'ifinder-query' ? { ...file.source, name: file.name } : file.source,
        user,
        maxBytes: chatFilePolicy(appConfig).quotas.maxFileBytes,
        signal,
        appId: appConfig?.id
      });
      const unchanged =
        before && (await sha256Of(fetched.bytes)) === before && file.hasOriginal === true;
      if (unchanged) {
        results.push({ fileId: file.id, name: file.name, status: 'unchanged' });
        continue;
      }
      await ingestFromSource({
        source: file.source,
        user,
        scope,
        ownerId: ownerId || user?.id || null,
        appConfig,
        store: repo,
        id: file.id,
        prefetched: fetched,
        signal
      });
      results.push({ fileId: file.id, name: file.name, status: 'refreshed' });
    } catch (error) {
      logger.warn(
        'A task file could not be refreshed from its source; keeping the stored version',
        {
          component: COMPONENT,
          taskId,
          fileId: file.id,
          kind: file.source?.kind,
          // The code and status only: a connector's message can name the document
          // (an iFinder refusal carries its id), which stays out of the log.
          code: error.code,
          status: error.status
        }
      );
      results.push({
        fileId: file.id,
        name: file.name,
        status: 'failed',
        code: error.code || 'SOURCE_FAILED',
        error: error.message
      });
    }
  }
  return results;
}

async function sha256Of(buffer) {
  const { createHash } = await import('node:crypto');
  return createHash('sha256').update(buffer).digest('hex');
}
