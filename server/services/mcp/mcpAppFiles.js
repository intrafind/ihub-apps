// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Files an MCP App view saves to its chat (`ui/download-file`).
 *
 * A view runs in a sandbox that cannot download anything itself, so the
 * specification lets it hand the host a file: an MCP `EmbeddedResource`
 * (`{ type: 'resource', resource: { uri, mimeType, text | blob } }`). iHub does
 * not put that file on the user's disk; it keeps it as an artifact of the chat
 * the view is in, on the answer that rendered the view. From there it is a file
 * like any other the chat produced: listed in the workspace pane, downloadable,
 * part of the chat's ZIP and shares, usable in another app.
 *
 * This module decides what such a file is stored as. It is the same allowlist
 * every other artifact goes through (`artifactPolicy`), reached through the
 * file's name and declared type:
 *
 * - a picture (`blob`, an image type the store knows) is an `image`;
 * - a PDF or Office document (`blob`) is a `document`, a ZIP an `archive`;
 * - text is a `code` file, typed by its extension (`.drawio` is XML,
 *   `.excalidraw` JSON) and otherwise `text/plain`. An SVG or HTML file is
 *   text: it is never served as something a browser would run.
 *
 * A `ResourceLink` (a URL the host would fetch) is refused: the host would be
 * fetching an address an untrusted page chose.
 *
 * @module services/mcp/mcpAppFiles
 */
import {
  TEXT_FILE_MEDIA_TYPES,
  TEXT_FILE_TYPES,
  ZIP_MEDIA_TYPE,
  textFileMediaType
} from '../../../shared/generatedFiles.js';
import { ARTIFACT_KINDS } from '../artifacts/artifactPolicy.js';
import { ServiceError } from '../../utils/ServiceError.js';
import logger from '../../utils/logger.js';

/** Longest file name kept (the artifact store's own cap). */
const MAX_NAME_CHARS = 200;

/** Longest `resource.uri` accepted. */
export const MAX_DOWNLOAD_URI_CHARS = 2048;

/** Why a file was refused; a closed set (also the `upload.outcome` it counts as). */
export const DOWNLOAD_REFUSALS = Object.freeze({
  LINK: 'rejected_link',
  TYPE: 'rejected_mime',
  EMPTY: 'rejected_empty',
  SIZE: 'rejected_size',
  INVALID: 'rejected_other'
});

/** Picture types by extension, for a `blob` sent without `mimeType`. */
const IMAGE_TYPES_BY_EXTENSION = Object.freeze({
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
  gif: 'image/gif',
  avif: 'image/avif',
  bmp: 'image/bmp'
});

/** Base64 with line breaks, after its trailing line breaks are cut (see {@link isBase64}). */
const BASE64_BODY = /^[A-Za-z0-9+/\r\n]*={0,2}$/;

/**
 * Whether a `blob` is base64, line breaks allowed. Linear in its length: the
 * trailing line breaks are cut by hand, so no two parts of the pattern can
 * both match the same newline (which would backtrack quadratically).
 */
function isBase64(value) {
  let end = value.length;
  while (end > 0 && (value[end - 1] === '\n' || value[end - 1] === '\r')) end -= 1;
  return BASE64_BODY.test(end === value.length ? value : value.slice(0, end));
}

/**
 * The name a file is saved under: the last segment of its URI, decoded, with
 * nothing that could be a path, a control character or a hidden-file dot.
 *
 * @param {unknown} uri - `resource.uri`, e.g. `file:///diagram.drawio`
 * @returns {string}
 */
export function downloadFileName(uri) {
  const raw = typeof uri === 'string' ? uri : '';
  const path = raw.split(/[?#]/)[0];
  let last = path.split('/').pop() || '';
  try {
    last = decodeURIComponent(last);
  } catch {
    // Keep it as written.
  }
  const cleaned = last
    .replace(/[\u0000-\u001f\u007f\\/:*?"<>|]/g, '')
    .replace(/^\.+/, '')
    .trim()
    .slice(0, MAX_NAME_CHARS);
  return cleaned || 'file';
}

function extensionOf(name) {
  const match = /\.([A-Za-z0-9]{1,12})$/.exec(name);
  return match ? match[1].toLowerCase() : '';
}

function declaredType(mimeType) {
  return typeof mimeType === 'string' ? mimeType.split(';')[0].trim().toLowerCase() : '';
}

/**
 * The kind and media type a binary file is stored as, or null when the store
 * has no place for it.
 */
function binaryTypeOf(declared, name) {
  const extension = extensionOf(name);
  // A picture sent without a type (some views leave `mimeType` out): typed by its name.
  const type =
    (declared === 'image/jpg' ? 'image/jpeg' : declared) ||
    IMAGE_TYPES_BY_EXTENSION[extension] ||
    '';
  if (ARTIFACT_KINDS.get('image').has(type)) return { kind: 'image', mimeType: type };
  // An SVG export is text a browser would run: kept as plain text to download.
  if (type === 'image/svg+xml' || (!type && extension === 'svg')) {
    return { kind: 'code', mimeType: 'text/plain' };
  }
  // PDF and Office: the document types that are not text.
  if (ARTIFACT_KINDS.get('document').has(type) && !TEXT_FILE_MEDIA_TYPES.includes(type)) {
    return { kind: 'document', mimeType: type };
  }
  if (type === ZIP_MEDIA_TYPE) return { kind: 'archive', mimeType: type };
  // Text sent as base64 (some views encode everything): typed by its name.
  if (Object.hasOwn(TEXT_FILE_TYPES, extension) || TEXT_FILE_MEDIA_TYPES.includes(type)) {
    return { kind: 'code', mimeType: textTypeOf(type, name) };
  }
  return null;
}

/** The media type a text file is stored as: its extension's, else its own when allowed. */
function textTypeOf(declared, name) {
  if (Object.hasOwn(TEXT_FILE_TYPES, extensionOf(name))) return textFileMediaType(name);
  return TEXT_FILE_MEDIA_TYPES.includes(declared) ? declared : 'text/plain';
}

/**
 * What one `ui/download-file` item is stored as.
 *
 * @param {unknown} item - One entry of the request's `contents`
 * @param {Object} [options]
 * @param {number} [options.maxBytes] - Largest file accepted; `<= 0` uncapped
 * @returns {{ file: { name: string, kind: string, mimeType: string, data: Buffer } } |
 *   { refused: string }} `refused` is one of {@link DOWNLOAD_REFUSALS}
 */
export function fileOfDownloadItem(item, { maxBytes = 0 } = {}) {
  if (!item || typeof item !== 'object') return { refused: DOWNLOAD_REFUSALS.INVALID };
  if (item.type === 'resource_link') return { refused: DOWNLOAD_REFUSALS.LINK };
  const resource = item.type === 'resource' ? item.resource : null;
  if (!resource || typeof resource !== 'object') return { refused: DOWNLOAD_REFUSALS.INVALID };
  if (typeof resource.uri !== 'string' || resource.uri.length > MAX_DOWNLOAD_URI_CHARS) {
    return { refused: DOWNLOAD_REFUSALS.INVALID };
  }
  const name = downloadFileName(resource.uri);
  const declared = declaredType(resource.mimeType);

  let file;
  if (typeof resource.text === 'string') {
    file = {
      name,
      kind: 'code',
      mimeType: textTypeOf(declared, name),
      data: Buffer.from(resource.text, 'utf8')
    };
  } else if (typeof resource.blob === 'string') {
    if (!isBase64(resource.blob)) return { refused: DOWNLOAD_REFUSALS.INVALID };
    const typed = binaryTypeOf(declared, name);
    if (!typed) return { refused: DOWNLOAD_REFUSALS.TYPE };
    file = { name, ...typed, data: Buffer.from(resource.blob, 'base64') };
  } else {
    return { refused: DOWNLOAD_REFUSALS.INVALID };
  }
  if (file.data.length === 0) return { refused: DOWNLOAD_REFUSALS.EMPTY };
  if (maxBytes > 0 && file.data.length > maxBytes) return { refused: DOWNLOAD_REFUSALS.SIZE };
  return { file };
}

/**
 * Where a saved file came from, as the artifact records it: the integration
 * and the tool whose view saved it. Ids, never content.
 *
 * @param {{ serverId: string, toolName: string }} view
 * @returns {{ type: 'mcp-app', integration: string, tool: string }}
 */
export function viewFileOrigin({ serverId, toolName }) {
  return { type: 'mcp-app', integration: String(serverId), tool: String(toolName) };
}

/** The status a refusal answers with, by reason. */
const REFUSAL_ERRORS = Object.freeze({
  [DOWNLOAD_REFUSALS.LINK]: ['BAD_REQUEST', 'Linked files are not saved; send the file itself'],
  [DOWNLOAD_REFUSALS.TYPE]: ['UNSUPPORTED_MEDIA_TYPE', 'This type of file cannot be saved'],
  [DOWNLOAD_REFUSALS.EMPTY]: ['BAD_REQUEST', 'The file is empty'],
  [DOWNLOAD_REFUSALS.SIZE]: ['PAYLOAD_TOO_LARGE', 'The file is too large to save'],
  [DOWNLOAD_REFUSALS.INVALID]: ['BAD_REQUEST', 'The file is not a resource iHub can save']
});

/**
 * Removes a stored file that could not be attached. A file that stays is
 * listed with the chat until the chat is deleted, so a failed removal is
 * logged (ids only) for an operator to see.
 */
async function discard(store, scope, artifactId) {
  const removed = await store.deleteMany(scope, [artifactId]).catch(() => 0);
  if (removed === 0) {
    logger.warn('Could not remove an MCP App view file that was not attached', {
      component: 'McpApps',
      artifactId
    });
  }
}

/**
 * Save one file a view handed over to the answer that rendered the view.
 *
 * The view must be one the chat's stored answers rendered (its call id and
 * tool): a file is only ever kept where a view that could have made it was
 * shown. Nothing is kept when the answer is gone or holds the most files it
 * may, and a payload whose descriptor could not be recorded is removed again.
 *
 * @param {Object} params
 * @param {import('../chat/ChatRepository.js').ChatRepository} params.repository
 * @param {string} params.chatId
 * @param {{callId: string, toolId: string}} params.view
 * @param {{serverId: string, toolName: string}} params.tool - The view's tool, as resolved
 * @param {unknown} params.content - The `ui/download-file` item
 * @param {{enabled?: boolean, maxBytes?: number}} params.policy - Artifact policy
 * @param {(outcome: string, bytes?: number) => void} [params.count] - Counts the outcome
 * @returns {Promise<Object>} The stored artifact's descriptor
 * @throws {ServiceError}
 */
export async function saveViewFile({
  repository,
  chatId,
  view,
  tool,
  content,
  policy,
  count = () => {}
}) {
  if (policy?.enabled === false) {
    count('rejected_other');
    throw new ServiceError('FORBIDDEN', 'Saving files to chats is turned off');
  }
  if (!(await repository.findStoredView(chatId, view))) {
    count('rejected_other');
    throw new ServiceError('CONFLICT', 'The answer with this view is not saved yet; try again');
  }
  const outcome = fileOfDownloadItem(content, { maxBytes: Number(policy?.maxBytes) || 0 });
  if (outcome.refused) {
    count(outcome.refused);
    const [code, message] = REFUSAL_ERRORS[outcome.refused];
    throw new ServiceError(code, message);
  }
  const { file } = outcome;
  const store = repository.artifactStore();
  const scope = repository.artifactScope(chatId);
  const descriptor = await store.put(scope, { ...file, origin: viewFileOrigin(tool) });
  if (!descriptor) {
    count('rejected_other');
    throw new ServiceError('SERVICE_UNAVAILABLE', 'Files cannot be saved right now');
  }
  let attached;
  try {
    attached = await repository.attachViewArtifacts(chatId, view, [descriptor]);
  } catch (error) {
    await discard(store, scope, descriptor.id);
    throw error;
  }
  if (!attached.attached) {
    await discard(store, scope, descriptor.id);
    count(attached.reason === 'limit' ? 'rejected_quota' : 'rejected_other');
    throw new ServiceError(
      'CONFLICT',
      attached.reason === 'limit'
        ? 'This answer holds the most files views may save to it'
        : 'The answer with this view is no longer in the chat'
    );
  }
  count('accepted', descriptor.bytes);
  return descriptor;
}
