// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { fetchIntegrationFileContent } from '../../../api/endpoints/integrationFiles';
import { downloadFormatFor, isOriginalDiscarded } from '../../documentPreview/utils/textPreview';
import {
  filenameFromContentDisposition,
  openExternalUrl,
  saveBlobAs
} from '../../../utils/externalNavigation';
import {
  MAX_ATTACHMENT_BYTES,
  attachFileToOutlookItem,
  canAttachFileToOutlookItem,
  isOutlookAttachmentHost
} from '../../office/utilities/outlookAttachments';
import { writeClipboardText } from '../../../shared/utils/clipboard';

/**
 * What the user can do with a source, whoever found it.
 *
 * The actions are one vocabulary, and which of them a source offers follows
 * from its data alone (`shared/sources/source.js`), never from the producer:
 *
 *   open        its `url`, in the user's browser
 *   copyLink    its `url`, to the clipboard
 *   preview     a PDF rendition, with its passages highlighted   } its `ref`, through the
 *   download    the file                                         } provider that owns it
 *   attach      the file, to the mail being written (Outlook)    } (`GET /api/integrations/
 *   openInApp   the file, into a new chat of another app         }  :integration/files/:id`
 *   details     the provider's metadata                          }  and `…/content`)
 *
 * The server keeps a `ref` only on sources whose provider can act on it, so
 * a ref is all the client needs to know. Preview, details and "Open in App"
 * are dialogs the sources panel owns; the rest run here, so the panel and
 * every host behave identically — and none of them falls back to a raw
 * `window.open()`, which is a silent no-op in the Outlook task pane and the
 * extension side panel (issue #2453).
 *
 * @typedef {{ ok: true }
 *   | { ok: false, reason: 'unavailable'|'blocked'|'failed'|'notComposing'|'tooLarge',
 *       error?: Error, message?: string }} SourceActionResult
 *   `error` is the failed request, its problem body readable (`readProblemBody`);
 *   `message` is what Outlook said when it refused an attachment.
 *
 * @module features/chat/sources/sourceActions
 */

/** The actions, in the order the panel lists them. */
export const SOURCE_ACTIONS = Object.freeze([
  'open',
  'preview',
  'download',
  'attach',
  'openInApp',
  'details',
  'copyLink'
]);

/**
 * Whether the source has a link the panel may open, copy or render: http(s)
 * only. The server normalizes `url` that way already; checked again here
 * because a link reaches the browser (`openExternalUrl`, an anchor `href`).
 *
 * @param {Object} source
 * @returns {boolean}
 */
export function hasHttpUrl(source) {
  return typeof source?.url === 'string' && /^https?:\/\//i.test(source.url);
}

/**
 * The actions a source offers on this surface.
 *
 * @param {Object} source
 * @param {{attachSupported?: boolean, canOpenInApp?: boolean, canCopy?: boolean}} [host] -
 *   what the surface can do: attach only in the Outlook task pane, "Open in
 *   App" only where a router can open another app
 * @returns {string[]}
 */
export function sourceActionsOf(source, host = {}) {
  const hasUrl = hasHttpUrl(source);
  const hasRef = typeof source?.ref?.id === 'string' && !!source.ref.id;
  const available = {
    open: hasUrl,
    preview: hasRef,
    download: hasRef,
    attach: hasRef && host.attachSupported === true,
    openInApp: hasRef && host.canOpenInApp === true,
    details: hasRef,
    copyLink: hasUrl && host.canCopy !== false
  };
  return SOURCE_ACTIONS.filter(action => available[action]);
}

/**
 * Open the source's link in the user's browser.
 *
 * @param {Object} source
 * @returns {SourceActionResult}
 */
export function openSource(source) {
  if (!hasHttpUrl(source)) return { ok: false, reason: 'unavailable' };
  return openExternalUrl(source.url) ? { ok: true } : { ok: false, reason: 'blocked' };
}

/**
 * Copy the source's link.
 *
 * @param {Object} source
 * @returns {Promise<SourceActionResult>}
 */
export async function copySourceLink(source) {
  if (!hasHttpUrl(source)) return { ok: false, reason: 'unavailable' };
  try {
    await writeClipboardText(source.url);
    return { ok: true };
  } catch (error) {
    return { ok: false, reason: 'failed', error };
  }
}

/** The status a provider answers when only a document's extracted text is kept. */
export { ORIGINAL_DISCARDED } from '../../documentPreview/utils/textPreview';

/** Extensions to fall back on when the name the provider sent carries none. */
const EXTENSION_BY_CONTENT_TYPE = {
  'application/pdf': 'pdf',
  'application/msword': 'doc',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'docx',
  'application/vnd.ms-excel': 'xls',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': 'xlsx',
  'application/vnd.ms-powerpoint': 'ppt',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation': 'pptx',
  'application/vnd.ms-outlook': 'msg',
  'message/rfc822': 'eml',
  'text/plain': 'txt',
  'text/html': 'html',
  'text/csv': 'csv',
  'image/png': 'png',
  'image/jpeg': 'jpg'
};

/**
 * What to call the file once the bytes are in hand: the name the server sent,
 * then the source's own file name, then its title, then its id.
 *
 * The name is stripped of path separators and of the characters Windows
 * rejects, and gets an extension from the content type when it has none —
 * Outlook picks the attachment's icon, and Windows the application that opens
 * it, from the extension alone, so a bare title would arrive as a file nobody
 * can open.
 *
 * @param {Object} source
 * @param {import('axios').AxiosResponse} response
 * @returns {string}
 */
export function resolveSourceFilename(source, response) {
  const fallback = source?.ref?.id || 'document';
  const candidate =
    filenameFromContentDisposition(response?.headers?.['content-disposition']) ||
    source?.fileName ||
    source?.title ||
    fallback;

  const base =
    String(candidate)
      .replace(/[\\/]+/g, '_')
      .replace(/[<>:"|?*\u0000-\u001f]/g, '_')
      .trim()
      .slice(0, 180) || fallback;

  if (/\.[A-Za-z0-9]{1,8}$/.test(base)) return base;

  const contentType = String(response?.headers?.['content-type'] || '')
    .split(';')[0]
    .trim()
    .toLowerCase();
  const extension = EXTENSION_BY_CONTENT_TYPE[contentType];
  return extension ? `${base}.${extension}` : base;
}

/**
 * A source's content through its integration (`GET /api/integrations/:integration/files/:id/content`):
 * the source's `provider` is the installation (or built-in provider) that holds the document.
 *
 * @param {{provider: string, ref: {id: string, scope?: string}}} source
 * @param {{format?: 'original'|'pdf'|'text'}} [options]
 * @returns {Promise<import('axios').AxiosResponse>}
 */
const contentOf = (source, options = {}) =>
  fetchIntegrationFileContent({ integration: source?.provider, ref: source?.ref, ...options });

/**
 * The source's file for a download or an attachment: the original, or its
 * text where the provider keeps no original (a project item answers
 * `410 ORIGINAL_DISCARDED`, spec 2 §5.1).
 *
 * @param {Object} source
 * @returns {Promise<{response: import('axios').AxiosResponse, asText: boolean}>}
 */
export async function fetchDownloadableContent(source) {
  const asText = async () => ({
    response: await contentOf(source, { format: 'text' }),
    asText: true
  });
  if (downloadFormatFor(source) === 'text') return asText();
  try {
    return { response: await contentOf(source), asText: false };
  } catch (error) {
    if (!isOriginalDiscarded(error)) throw error;
    return asText();
  }
}

/**
 * The file name of a downloaded source: a text download always ends in `.txt`.
 *
 * @param {Object} source
 * @param {{response: import('axios').AxiosResponse, asText: boolean}} content
 * @returns {string}
 */
function downloadName(source, { response, asText }) {
  const name = resolveSourceFilename(source, response);
  return asText && !name.endsWith('.txt') ? `${name}.txt` : name;
}

/** The body of a download as a Blob (a text answer may arrive as a string). */
function downloadBlob({ response, asText }) {
  if (response.data instanceof Blob) return response.data;
  return new Blob([response.data ?? ''], {
    type: asText ? 'text/plain' : 'application/octet-stream'
  });
}

/** A Blob's text (`Blob.text()` is missing from some embedded browsers). */
function blobToText(blob) {
  if (typeof blob.text === 'function') return blob.text();
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(reader.error || new Error('Could not read the response'));
    reader.onload = () => resolve(String(reader.result || ''));
    reader.readAsText(blob);
  });
}

/**
 * Make a failed content request's answer readable. A request for a Blob gets
 * its error body as a Blob too, so the problem the server sent
 * (`application/problem+json`: `code`, `detail`) would be lost and every
 * failure would read the same; it is parsed into `error.response.data`, where
 * `apiErrorMessage` reads it. Anything else is left as it is.
 *
 * @param {unknown} error
 * @returns {Promise<void>}
 */
export async function readProblemBody(error) {
  const response = error?.response;
  const data = response?.data;
  if (typeof Blob === 'undefined' || !(data instanceof Blob) || !/json/i.test(data.type || '')) {
    return;
  }
  try {
    response.data = JSON.parse(await blobToText(data));
  } catch {
    // Not JSON after all: the status still tells something.
  }
}

/**
 * Download the source's file through its provider and save it.
 *
 * @param {Object} source
 * @returns {Promise<SourceActionResult>}
 */
export async function downloadSource(source) {
  if (!source?.ref) return { ok: false, reason: 'unavailable' };
  try {
    // The original, or — for a document of which only the text is kept —
    // the text as a `.txt`.
    const content = await fetchDownloadableContent(source);
    return saveBlobAs(downloadBlob(content), downloadName(source, content))
      ? { ok: true }
      : { ok: false, reason: 'failed' };
  } catch (error) {
    await readProblemBody(error);
    return { ok: false, reason: 'failed', error };
  }
}

/** Read a Blob as base64, without the `data:` prefix. */
function blobToBase64(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(reader.error || new Error('Could not read the document'));
    reader.onload = () => {
      const result = String(reader.result || '');
      const comma = result.indexOf(',');
      resolve(comma >= 0 ? result.slice(comma + 1) : result);
    };
    reader.readAsDataURL(blob);
  });
}

/**
 * True where attaching a source to a mail exists as an action at all, i.e.
 * in the Outlook task pane. Everywhere else the entry is not rendered.
 *
 * @returns {boolean}
 */
export const isSourceAttachSupported = () => isOutlookAttachmentHost();

/**
 * True when the Outlook item open right now can take the attachment — the
 * user is writing a mail rather than reading one. Re-read on
 * `ihub:itemchanged`.
 *
 * @returns {boolean}
 */
export const canAttachSource = () => canAttachFileToOutlookItem();

/**
 * Attach the source's file to the mail being written: fetched with the user's
 * own permissions through its provider, then handed to Outlook as bytes.
 *
 * @param {Object} source
 * @returns {Promise<SourceActionResult & {filename?: string}>}
 */
export async function attachSourceToMail(source) {
  if (!source?.ref) return { ok: false, reason: 'unavailable' };
  if (!canAttachSource()) return { ok: false, reason: 'notComposing' };

  try {
    const content = await fetchDownloadableContent(source);
    const blob = downloadBlob(content);
    if (blob?.size > MAX_ATTACHMENT_BYTES) {
      return { ok: false, reason: 'tooLarge' };
    }
    const filename = downloadName(source, content);
    const result = await attachFileToOutlookItem({
      base64: await blobToBase64(blob),
      filename
    });
    return result.ok ? { ok: true, filename } : result;
  } catch (error) {
    await readProblemBody(error);
    return { ok: false, reason: 'failed', error };
  }
}
