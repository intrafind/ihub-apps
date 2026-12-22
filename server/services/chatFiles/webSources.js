// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The sources of a scheduled task's files that are read without a connection
 * of the user: a website (`url`) and an iHub page (`page`). The references are
 * the ones the project item kinds use (`services/projects/kinds`).
 *
 * A website goes through the guarded download of the project items
 * (`webFileDownload.js`): the SSRF guard on every redirect hop, the proxy, and
 * certificate checks skipped only for hosts on `ssl.domainWhitelist`. What the
 * address serves decides what is stored: a page, or the document behind it.
 *
 * An iHub page is read with the page's own access rule, as the user.
 *
 * @module services/chatFiles/webSources
 */
import configCache from '../../configCache.js';
import { loadText } from '../../configLoader.js';
import { decodeHtmlEntities } from '../integrations/ifinder/hitView.js';
import { pageTitle } from '../projects/kinds/linkKinds.js';
import { ChatFileError } from './ChatFileService.js';

/** The kinds this module reads. */
export const WEB_SOURCE_KINDS = Object.freeze(['url', 'page']);

/** How long a website may take to answer with everything. */
const FETCH_TIMEOUT_MS = 60 * 1000;
/** Only the start of a page is searched for its title. */
const TITLE_SEARCH_BYTES = 256 * 1024;
const MAX_NAME_LENGTH = 200;

/**
 * The `<title>` of an HTML page as one line, or an empty string.
 *
 * @param {Buffer} bytes - UTF-8.
 * @returns {string}
 */
export function htmlTitle(bytes) {
  const head = bytes.subarray(0, TITLE_SEARCH_BYTES).toString('utf8');
  const start = head.search(/<title[\s>]/i);
  if (start < 0) return '';
  const open = head.indexOf('>', start);
  const end = open < 0 ? -1 : head.indexOf('<', open);
  if (end < 0) return '';
  return decodeHtmlEntities(head.slice(open + 1, end))
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, MAX_NAME_LENGTH);
}

/** `https://example.com/a/b?x=1` → `example.com/a/b`. */
function addressName(url) {
  const { host, pathname } = new URL(url);
  return `${host}${pathname === '/' ? '' : pathname}`.slice(0, MAX_NAME_LENGTH);
}

/**
 * Read a website: its page, or the document the address serves.
 *
 * @param {{url: string}} ref
 * @param {{user?: Object, maxBytes?: number, signal?: AbortSignal}} options - `maxBytes` 0: no cap.
 * @returns {Promise<{bytes: Buffer, contentType: string, name: string, lastModified: string|null, ref: Object}>}
 * @throws {ProjectError} `UNSUPPORTED_TYPE`, `QUOTA_FILE_BYTES`, `SOURCE_GONE`, `SOURCE_FORBIDDEN`
 */
async function fetchWebsite(ref, { user, maxBytes = 0, signal }) {
  const { documentFromUrl, downloadWebFile, downloadWebPage, probeWebUrl, unsupportedUrlError } =
    await import('../projects/webFileDownload.js');
  const timeout = AbortSignal.timeout(FETCH_TIMEOUT_MS);
  const options = {
    maxBytes: maxBytes > 0 ? maxBytes : Infinity,
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout
  };
  const probe =
    (await probeWebUrl(ref.url, {
      language: user?.language,
      keepPage: { maxBytes: options.maxBytes },
      signal: options.signal
    })) || documentFromUrl(ref.url);
  if (probe?.type === 'unsupported') throw unsupportedUrlError(probe);
  const isFile = probe?.type === 'file';
  // The check already read the page, unless it could not; then this read says why.
  const got =
    probe?.page ||
    (isFile ? await downloadWebFile(ref.url, options) : await downloadWebPage(ref.url, options));
  const html = !isFile && String(got.contentType || '').includes('html');
  return {
    bytes: got.bytes,
    contentType: got.contentType || probe?.contentType || 'text/html',
    name: (html ? htmlTitle(got.bytes) || addressName(ref.url) : got.name) || addressName(ref.url),
    lastModified: got.lastModified || null,
    ref: { url: ref.url }
  };
}

/**
 * Read an iHub page the user may open, as Markdown.
 *
 * @param {{pageId: string, language: string}} ref
 * @param {{user: Object}} options
 * @returns {Promise<Object>} As {@link fetchWebsite}.
 * @throws {KnowledgeError|ChatFileError} `SOURCE_GONE`, `SOURCE_FORBIDDEN`
 */
async function fetchIhubPage(ref, { user }) {
  const { assertPageReadable } = await import('../knowledge/ItemTextService.js');
  assertPageReadable(ref.pageId, user, {});
  // The file the page is configured with, as the page itself is served.
  const paths = configCache.getUI()?.data?.pages?.[ref.pageId]?.filePath || {};
  const filePath = paths[ref.language] || paths.en;
  const content = filePath ? await loadText(filePath) : null;
  if (!content) {
    throw new ChatFileError('SOURCE_GONE', `Page ${ref.pageId} has no content`, 404);
  }
  return {
    bytes: Buffer.from(content, 'utf8'),
    contentType: 'text/markdown',
    name: `${pageTitle(ref).slice(0, MAX_NAME_LENGTH)}.md`,
    lastModified: null,
    ref
  };
}

/**
 * Read a website or an iHub page.
 *
 * @param {'url'|'page'} kind
 * @param {Object} ref - Checked by the kind's `refSchema`.
 * @param {{user: Object, maxBytes?: number, signal?: AbortSignal}} options
 * @returns {Promise<{bytes: Buffer, contentType: string, name: string, lastModified: string|null, ref: Object}>}
 */
export function fetchWebSource(kind, ref, options) {
  return kind === 'page' ? fetchIhubPage(ref, options) : fetchWebsite(ref, options);
}
