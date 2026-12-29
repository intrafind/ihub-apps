// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The `files` capability of the iFinder integration (`com.intrafind/ifinder`):
 * a document's content and details, handed over by reference
 * (`ref: { id: documentId, scope: searchProfile }`) and fetched with the
 * signed-in user's own iFinder permissions.
 *
 * Reached through `GET /api/integrations/ifinder/files/:id[/content]`
 * (`routes/integrations/files.js`, which checks that the installation is
 * configured and granted) and, in the server, through the `ifinder` source
 * provider (`services/sources/providers/ifinder.js`), an adapter over this.
 *
 * This module imports no connector, so the source provider can load it
 * without the rest of the integration.
 *
 * @module services/integrations/protocols/native/connectors/ifinder/files
 */
import iFinderTokenProvider from '../../../../iFinderTokenProvider.js';
import { deadlineMsOf, httpFetch } from '../../../../../../utils/httpConfig.js';
import logger from '../../../../../../utils/logger.js';
import iFinderService from '../../../../iFinderService.js';
import { sourceProviderError } from '../../../../../sources/providers.js';
import { iFinderConfigFromInstance, isIFinderConfigured } from '../../../../ifinderConfig.js';
import {
  INVALID_IFINDER_DOCUMENT_ID_MESSAGE,
  isIFinderDocumentId
} from '../../../../../../utils/ifinderDocumentId.js';
import { IFINDER_NOT_GRANTED_MESSAGE, mayUseIFinder } from '../../../../ifinderGrant.js';
import { factsOf, fromFailure } from '../../../../ifinder/IFinderError.js';

/**
 * The status an iFinder service error stands for, by its facts
 * (`IFinderError`): the status iFinder answered with, 504 for a deadline,
 * 502 for a call that got no readable answer. Never read from the message,
 * which names the document: an id such as `report not found` must not turn a
 * failure into a 404.
 */
function statusOf(error) {
  const { status, kind } = factsOf(error);
  if (kind === 'timeout') return 504;
  if (kind && kind !== 'http' && kind !== 'auth') return 502;
  if (Number.isInteger(status)) return status;
  return 500;
}

/**
 * What the files routes tell the requester, by status. Never the service's
 * message: it names the document id ("Document not found: <id>"), which the
 * requester knows already and which then travels with every logged or
 * forwarded copy of the answer.
 */
const MESSAGE_BY_STATUS = Object.freeze({
  403: 'iFinder refused access to this document',
  404: 'Document not found',
  504: 'iFinder did not answer in time'
});

/**
 * Throw an iFinder service error as a provider error with the status it stands for. A document
 * iFinder offers no original of stays marked `noOriginal`, so a reader can take its text instead
 * (`chatFiles/fileSources.js`); its status stays what it was (500), as the browser's attach falls
 * back to the text on that status and not on a 404.
 */
function rethrow(error) {
  const status = statusOf(error);
  const failure = sourceProviderError(
    status,
    MESSAGE_BY_STATUS[status] || 'iFinder request failed'
  );
  if (error?.noOriginal === true) failure.noOriginal = true;
  throw failure;
}

/** A provider error with a registry code, the status it stands for and optional details. */
function refusal(status, code, message, details) {
  const error = sourceProviderError(status, message);
  error.code = code;
  if (details) error.details = details;
  return error;
}

/**
 * Whether `appId` names an app the user may use: a config app their groups
 * grant, or a personal app of theirs or shared with them. Never throws.
 *
 * @param {string|undefined} appId
 * @param {Object} user
 * @returns {Promise<Object|null>} the app, or null
 */
async function usableApp(appId, user) {
  if (typeof appId !== 'string' || !appId) return null;
  try {
    const { isStoreGrantedApp, resolveAppForChat } =
      await import('../../../../../userApps/resolveApp.js');
    const { canUserAccessResource, getPermissionsForUser } =
      await import('../../../../../../utils/authorization.js');
    // A user from the request carries its resolved permissions; a caller in the
    // server may hand over the user with its groups only.
    const reader = user?.permissions
      ? user
      : { ...user, permissions: getPermissionsForUser(user?.groups || []) };
    const found = await resolveAppForChat(appId, reader);
    if (!found?.app) return null;
    return isStoreGrantedApp(found) || canUserAccessResource(reader, 'apps', found.app.id)
      ? found.app
      : null;
  } catch {
    return null;
  }
}

/**
 * The checked reference of a request, before any iFinder call, in this order:
 *
 * 1. the user's groups grant the iFinder integration, else 403
 *    `INTEGRATION_NOT_GRANTED` (security review #1: the grant comes first, so
 *    a user without it learns nothing about the document or its profile);
 * 2. the document id follows the one iFinder id rule
 *    (`utils/ifinderDocumentId.js`), else 400;
 * 3. the search profile (`scope`), when one is asked for, is accepted as it
 *    is, never replaced (reviewer finding M1). It is accepted when it is
 *    - the installation's configured default (the admin's own choice), or the
 *      profile the installation pins,
 *    - one of the user's own profiles within the admin's allow-list, from a
 *      list iFinder actually answered (`listScopes().verified`), or
 *    - the profile an app the user may use pins or defaults to, when the
 *      request names that app (`appId`);
 *    else 403 `INTEGRATION_SCOPE_NOT_ALLOWED` with `details.available`, the
 *    profiles the user may ask for. Replacing a profile with the pinned one is
 *    what the chat input's picker does; a document request names the profile
 *    the document was found in, and a different profile is a different answer.
 *
 *    Fail-closed: when the user's list cannot be read (iFinder down, or a user
 *    without `fi_ifinder_allow`), no other profile is accepted, not even one on
 *    the allow-list. The chat input's check (`iFinderScopes.validateScope`)
 *    passes such a profile on, as the search itself then answers for it; a
 *    document read names the profile it reads in, so it is not left to that.
 *
 * A request without a profile is read in the installation's default.
 *
 * Both the files routes (`GET /api/integrations/ifinder/files/:id[/content]?scope=&appId=`)
 * and the `ifinder` source provider reach iFinder through here, so the checks
 * hold for every caller.
 *
 * Reads ask the grant with `mayUseIFinder`, which records no security event: the
 * files route has refused an ungranted user at its gate already (and counted it),
 * and a project's link item is read many times.
 *
 * @param {{id: string, scope?: string}} ref
 * @param {Object} user
 * @param {{appId?: string}} [options] - The app the request is made for, if any.
 * @returns {Promise<{id: string, scope?: string}>}
 * @throws {Error} with `status`, and `code` (and `details`) for a refusal
 *
 * @example
 * await checkedRef({ id: 'doc-1', scope: 'contracts' }, user, { appId: 'legal' });
 * // → { id: 'doc-1', scope: 'contracts' }, or a 403 INTEGRATION_SCOPE_NOT_ALLOWED
 */
async function checkedRef(ref, user, { appId } = {}) {
  if (!mayUseIFinder(user)) {
    throw refusal(403, 'INTEGRATION_NOT_GRANTED', IFINDER_NOT_GRANTED_MESSAGE);
  }
  if (!isIFinderDocumentId(ref?.id)) {
    throw sourceProviderError(400, INVALID_IFINDER_DOCUMENT_ID_MESSAGE);
  }
  const requested = typeof ref.scope === 'string' && ref.scope ? ref.scope : undefined;
  if (!requested) return { id: ref.id };
  const { default: iFinderScopes, SEARCH_PROFILE_NOT_AVAILABLE_MESSAGE } =
    await import('../../../../scopes/iFinderScopes.js');
  const listing = await iFinderScopes.listScopes({ user, app: null });
  const defaultProfile = iFinderService.getConfig().defaultSearchProfile;
  if (listingConfirms(listing, requested, defaultProfile)) return { id: ref.id, scope: requested };
  const app = await usableApp(appId, user);
  if (app) {
    // The app's own choice, as the installation's default is the admin's: the
    // profile it pins, or the one it starts its chats in.
    const { appScopeSettings } = await import('../../../../scopes/common.js');
    const { defaultScope, pinnedScope } = appScopeSettings(app, 'ifinder');
    if (requested === defaultScope || requested === pinnedScope) {
      return { id: ref.id, scope: requested };
    }
  }
  // A message of ours that does not name the profile: the answer's `detail`
  // is logged and forwarded, and a profile id goes on no log line (plan 4.8).
  // `details.available` says what may be asked for instead.
  throw refusal(
    403,
    'INTEGRATION_SCOPE_NOT_ALLOWED',
    listing.fixed
      ? 'This search profile is not one you may search'
      : SEARCH_PROFILE_NOT_AVAILABLE_MESSAGE,
    { available: askableProfiles(listing, defaultProfile) }
  );
}

/**
 * Whether the user's profile listing (`iFinderScopes.listScopes`, without an
 * app) lets a document be read in `requested`: the profile the installation
 * pins when it pins one; else the configured default, or a profile of a list
 * iFinder answered. A list that could not be read (`verified: false`) is only
 * the configured fallback, and confirms nothing but the default.
 *
 * @param {{scopes: Array<{id: string}>, defaultScope: string, fixed: boolean,
 *   verified: boolean}} listing
 * @param {string} requested
 * @param {string} defaultProfile - The installation's configured default.
 * @returns {boolean}
 */
function listingConfirms(listing, requested, defaultProfile) {
  if (listing.fixed) return requested === listing.defaultScope;
  if (requested === defaultProfile) return true;
  return listing.verified === true && listing.scopes.some(scope => scope.id === requested);
}

/**
 * The profiles a refused request may ask for instead, as {@link listingConfirms}
 * accepts them: the pinned profile; else the configured default and, from a
 * list iFinder answered, the user's listed profiles. The default is accepted for
 * every user, so naming it tells a user nothing they may not use.
 *
 * @param {{scopes: Array<{id: string}>, defaultScope: string, fixed: boolean,
 *   verified: boolean}} listing
 * @param {string} defaultProfile
 * @returns {string[]}
 */
function askableProfiles(listing, defaultProfile) {
  if (listing.fixed) return [listing.defaultScope].filter(Boolean);
  const listed = listing.verified === true ? listing.scopes.map(scope => scope.id) : [];
  return [...new Set([...listed, defaultProfile])].filter(Boolean);
}

/**
 * The document's text, for documents iFinder offers no binary of.
 *
 * `chatId` is a fixed name, not a chat: no run listens to a download, and a
 * progress event under it would reach every listener of that name, other
 * users included. So none is emitted (`progress: false`).
 */
async function textContent({ ref, user, signal, maxTextLength }) {
  try {
    const result = await iFinderService.getContent({
      documentId: ref.id,
      chatId: 'ui-download',
      user,
      searchProfile: ref.scope || undefined,
      progress: false,
      ...(maxTextLength ? { maxLength: maxTextLength } : {}),
      ...(signal ? { signal } : {})
    });
    const title = result.metadata?.title || ref.id;
    return {
      contentType: 'text/plain; charset=utf-8',
      fileName: `${String(title).replace(/[^a-zA-Z0-9._-]/g, '_')}.txt`,
      body: result.content || '',
      ...(result.truncated ? { truncated: true } : {})
    };
  } catch (error) {
    return rethrow(error);
  }
}

/**
 * Least time a PDF rendition gets, in milliseconds. iFinder converts the
 * document (or prints the web page) before it sends any header and gives up
 * after 60 seconds itself (`DocFetcher.MAX_SECONDS_TO_WAIT`), so iHub waits a
 * little longer and passes on iFinder's own answer.
 */
export const PDF_DEADLINE_MS = 70_000;

/**
 * How long a download waits for iFinder's response headers: the installation's
 * timeout, for a PDF at least {@link PDF_DEADLINE_MS}.
 *
 * @param {unknown} timeout - The installation's timeout; not a positive number: no deadline.
 * @param {'original'|'pdf'} format
 * @returns {number|null}
 */
export function downloadDeadlineMs(timeout, format) {
  const configured = deadlineMsOf(timeout);
  if (configured === null || format !== 'pdf') return configured;
  return Math.max(configured, PDF_DEADLINE_MS);
}

/**
 * @param {{ref: {id: string, scope?: string}, user: Object, format?: 'original'|'pdf'|'text',
 *   appId?: string, signal?: AbortSignal}} request - `appId`: the app the request is made for
 *   (see {@link checkedRef}); `signal`: the caller's, which ends the reads it starts;
 *   `maxTextLength`: characters of a `text` answer (`iFinderService.getContent` cuts it, by
 *   default to what a model is given).
 * @returns {Promise<Object>} see `services/sources/providers.js`
 */
async function content({
  ref: requested,
  user,
  format = 'original',
  appId,
  signal,
  maxTextLength
}) {
  const ref = await checkedRef(requested, user, { appId });
  if (format === 'text') return textContent({ ref, user, signal, maxTextLength });
  let documentUrl;
  try {
    // The real download link carries an opaque access token.
    documentUrl = await iFinderService.resolveDocumentLink({
      documentId: ref.id,
      user,
      searchProfile: ref.scope || undefined,
      ...(signal ? { signal } : {})
    });
  } catch (error) {
    return rethrow(error);
  }
  if (format === 'pdf' && !documentUrl.includes('convertToPdf')) {
    documentUrl += (documentUrl.includes('?') ? '&' : '?') + 'convertToPdf=true';
  }
  let baseUrl = iFinderService.getConfig().baseUrl;
  while (baseUrl.endsWith('/')) baseUrl = baseUrl.slice(0, -1);
  const fullUrl = `${baseUrl}/${documentUrl.startsWith('/') ? documentUrl.slice(1) : documentUrl}`;
  // No document id on a log line (plan 4.8): the operation and the status say enough.
  logger.debug('iFinder document proxy: fetching document', {
    component: 'iFinder',
    operation: 'download'
  });
  const authorization = await iFinderTokenProvider.getAuthorizationHeader(user);
  // Counted as an iFinder call (`ihub.outbound.request.duration{kind=ifinder}`).
  // The deadline (`downloadDeadlineMs`) covers the wait for the
  // response headers only: the body is streamed to the browser, and a large
  // file on a slow line must not be cut off half way. A timeout that is not a
  // positive number sets no deadline (a timer of 0 would cut off every
  // download at once); one past the timer's limit is cut to that limit
  // (`deadlineMsOf`), else the timer fires after 1 ms.
  const headersDeadline = new AbortController();
  const deadlineMs = downloadDeadlineMs(iFinderService.getConfig().timeout, format);
  const timer =
    deadlineMs === null
      ? null
      : setTimeout(
          () =>
            headersDeadline.abort(new DOMException('iFinder download timed out', 'TimeoutError')),
          deadlineMs
        );
  let response;
  try {
    response = await httpFetch(fullUrl, {
      headers: { Authorization: authorization },
      dependency: 'ifinder',
      signal: headersDeadline.signal
    });
  } catch (error) {
    return rethrow(fromFailure('download', error, headersDeadline.signal));
  } finally {
    if (timer) clearTimeout(timer);
  }
  if (!response.ok) {
    logger.warn('iFinder document proxy returned non-OK status', {
      component: 'iFinder',
      operation: 'download',
      status: response.status
    });
    throw sourceProviderError(response.status, `iFinder returned ${response.status}`);
  }
  return {
    contentType: response.headers.get('content-type') || 'application/octet-stream',
    contentDisposition: response.headers.get('content-disposition') || undefined,
    contentLength: response.headers.get('content-length') || undefined,
    // node-fetch returns a Node.js Readable, not a WHATWG ReadableStream.
    stream: response.body
  };
}

/** A value that may arrive as a scalar or a list, as a scalar. */
function scalar(value, fallback = '') {
  return Array.isArray(value) && value.length > 0 ? value[0] : value || fallback;
}

/**
 * The document's details. Uses the search API (via `getMetadata`), which
 * accepts raw `document_id` values from the conversation API — unlike the
 * public document API, which requires a clean id without prefixes. Like a
 * text download, it emits no progress event (`progress: false`).
 *
 * @param {{ref: {id: string, scope?: string}, user: Object, appId?: string}} request
 * @returns {Promise<Object>}
 */
async function metadata({ ref: requested, user, appId }) {
  const ref = await checkedRef(requested, user, { appId });
  let result;
  try {
    result = await iFinderService.getMetadata({
      documentId: ref.id,
      chatId: 'ui-metadata',
      user,
      searchProfile: ref.scope || undefined,
      progress: false
    });
  } catch (error) {
    return rethrow(error);
  }
  const fileSizeBytes = Number(
    scalar(result.size) || scalar(result.file?.size) || scalar(result.contentLength) || 0
  );
  // iFinder returns breadcrumb segments joined by \u001f (Unit Separator).
  let navigationTree = result.navigationTree;
  if (typeof navigationTree === 'string') {
    navigationTree = navigationTree.split('\u001f').filter(Boolean);
  } else if (Array.isArray(navigationTree)) {
    navigationTree = navigationTree.flatMap(segment =>
      typeof segment === 'string' ? segment.split('\u001f').filter(Boolean) : [segment]
    );
  }
  return {
    title: scalar(result.title),
    filename: scalar(result.filename) || scalar(result.file?.name),
    fileSize: fileSizeBytes || null,
    sizeFormatted: result.sizeFormatted || null,
    application: scalar(result.application),
    mediaType: scalar(result.mediaType),
    sourceType: scalar(result.sourceType),
    sourceName: scalar(result.sourceName),
    author: scalar(result.author) || scalar(result.file?.author),
    modificationDate: scalar(result.modificationDate),
    indexingDate: scalar(result.indexingDate),
    deepLink: scalar(result.deepLink) || scalar(result.accessInfo?.deepLink),
    language: scalar(result.language),
    navigationTree: navigationTree?.length > 0 ? navigationTree : null
  };
}

/**
 * Whether the installation can serve documents: switched on and pointing
 * somewhere (the `IFINDER_API_URL` variable counts, as everywhere).
 *
 * @param {Object} instance - the `ifinder` installation
 * @returns {boolean}
 */
function configured(instance) {
  return isIFinderConfigured(iFinderConfigFromInstance(instance));
}

export default { configured, content, metadata };
