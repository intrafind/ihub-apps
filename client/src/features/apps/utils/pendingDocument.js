// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The "pending document" contract: a link such as
 * `/apps?documentId=<id>&integration=ifinder[&searchProfile=<id>][&prefill=…]` opens the app
 * picker with a document waiting to be attached; the app the user picks gets the same
 * parameters and the chat attaches the document and strips them. `documentId` may repeat
 * (`documentId=a&documentId=b`, at most {@link MAX_PENDING_DOCUMENTS}): the documents share the
 * integration and the search profile, and each is attached as a file of its own.
 *
 * `integration` is the id of an installed integration that hands documents over by reference
 * (the `files` capability, `GET /api/integrations/:integration/files/*`). Kept in one place so the picker,
 * the start page and the chat agree on the parameter names and limits (the limits mirror
 * `server/routes/integrations/files.js`).
 *
 * @module features/apps/utils/pendingDocument
 */
import { contentTypeFromExtension } from '../../nextcloud-embed/utilities/nextcloudFileMeta';
import { boundIntegrationRefs } from '../../../shared/utils/boundIntegrationRefs';
import {
  ALL_INTEGRATIONS_KEY,
  isCoveredByAllIntegrations
} from '../../../../../shared/appWildcards.js';

export const DOCUMENT_ID_PARAM = 'documentId';
export const DOCUMENT_INTEGRATION_PARAM = 'integration';
export const DOCUMENT_SCOPE_PARAM = 'searchProfile';
export const DOCUMENT_PREFILL_PARAM = 'prefill';

/**
 * Parameters that make up a pending document. Deliberately not `send`, `model` or `var_*`:
 * forwarding `send=true` would auto-send in whichever app the user happens to click.
 */
export const PENDING_DOCUMENT_PARAMS = Object.freeze([
  DOCUMENT_ID_PARAM,
  DOCUMENT_INTEGRATION_PARAM,
  DOCUMENT_SCOPE_PARAM,
  DOCUMENT_PREFILL_PARAM
]);

/**
 * The most documents one link hands over; further ids are ignored. iFinder, which builds these
 * links, caps a selection at the same number.
 */
export const MAX_PENDING_DOCUMENTS = 20;

const INTEGRATION_PATTERN = /^[a-zA-Z0-9._-]{1,64}$/;
const MAX_ID_CHARS = 1024;
// The server refuses control characters in an id or a scope; the key below relies on it too.
const CONTROL_CHARS = /[\u0000-\u001f\u007f]/;
const MAX_SCOPE_CHARS = 256;
const MAX_PREFILL_CHARS = 2000;

/** True for an installation id the integration routes would accept. */
export const isValidIntegrationId = integration =>
  typeof integration === 'string' && INTEGRATION_PATTERN.test(integration);

/**
 * The pending documents a URL carries, or `null` when it carries none or no usable one. An id past
 * the server's limit is skipped, a repeated one counted once, and ids beyond
 * {@link MAX_PENDING_DOCUMENTS} are ignored.
 *
 * @param {URLSearchParams} searchParams
 * @returns {{documentIds: string[], integration: string, searchProfile: string, prefill: string}|null}
 */
export function readPendingDocument(searchParams) {
  if (!searchParams) return null;
  const documentIds = [
    ...new Set(
      searchParams
        .getAll(DOCUMENT_ID_PARAM)
        .filter(id => id && id.length <= MAX_ID_CHARS && !CONTROL_CHARS.test(id))
    )
  ].slice(0, MAX_PENDING_DOCUMENTS);
  const integration = searchParams.get(DOCUMENT_INTEGRATION_PARAM);
  if (documentIds.length === 0) return null;
  if (!isValidIntegrationId(integration)) return null;

  const searchProfile = searchParams.get(DOCUMENT_SCOPE_PARAM) || '';
  return {
    documentIds,
    integration,
    searchProfile:
      searchProfile.length <= MAX_SCOPE_CHARS && !CONTROL_CHARS.test(searchProfile)
        ? searchProfile
        : '',
    prefill: (searchParams.get(DOCUMENT_PREFILL_PARAM) || '').slice(0, MAX_PREFILL_CHARS)
  };
}

/**
 * The query string that hands pending documents to the next page (no leading `?`).
 *
 * @param {{documentIds: string[], integration: string, searchProfile?: string, prefill?: string}} doc
 * @returns {string}
 */
export function pendingDocumentQuery(doc) {
  if (!doc?.documentIds?.length) return '';
  const params = new URLSearchParams();
  doc.documentIds.forEach(id => params.append(DOCUMENT_ID_PARAM, id));
  params.set(DOCUMENT_INTEGRATION_PARAM, doc.integration);
  if (doc.searchProfile) params.set(DOCUMENT_SCOPE_PARAM, doc.searchProfile);
  if (doc.prefill) params.set(DOCUMENT_PREFILL_PARAM, doc.prefill);
  return params.toString();
}

/**
 * The URL's parameters without the pending document's, everything else kept.
 *
 * @param {URLSearchParams} searchParams
 * @returns {URLSearchParams}
 */
export function withoutPendingDocument(searchParams) {
  const next = new URLSearchParams(searchParams);
  PENDING_DOCUMENT_PARAMS.forEach(key => next.delete(key));
  return next;
}

/**
 * The single documents of a pending link, each with the integration, search profile and prefill
 * they share: what the check and the attach work on one by one.
 *
 * @param {{documentIds: string[], integration: string, searchProfile?: string, prefill?: string}|null} pending
 * @returns {{documentId: string, integration: string, searchProfile?: string, prefill?: string}[]}
 */
export function pendingDocumentsOf(pending) {
  if (!pending?.documentIds) return [];
  const { documentIds, ...shared } = pending;
  return documentIds.map(documentId => ({ ...shared, documentId }));
}

/**
 * What identifies the pending documents of a link: the system they come from, their ids and their
 * scope; `null` for none.
 *
 * @param {{documentIds: string[], integration: string, searchProfile?: string}|null} pending
 * @returns {string|null}
 */
export function pendingDocumentKey(pending) {
  if (!pending?.documentIds?.length) return null;
  return [pending.integration, pending.searchProfile || '', ...pending.documentIds].join('\u0000');
}

/**
 * The documents a {@link pendingDocumentKey} stands for (without the `prefill`, which the key does
 * not hold).
 *
 * @param {string} key
 * @returns {{documentIds: string[], integration: string, searchProfile: string}}
 */
export function pendingOfKey(key) {
  const [integration, searchProfile, ...documentIds] = key.split('\u0000');
  return { documentIds, integration, searchProfile };
}

/**
 * The ref the integration's routes take (`{ id, scope? }`).
 *
 * @param {{documentId: string, searchProfile?: string}} doc
 * @returns {{id: string, scope?: string}}
 */
export function documentRefOf(doc) {
  return doc.searchProfile
    ? { id: doc.documentId, scope: doc.searchProfile }
    : { id: doc.documentId };
}

/** The keys of `app.integrations` that name an integration itself, the most specific first. */
function ownKeysOf(info) {
  return [info.id, info.definition, info.type ? `type:${info.type}` : null].filter(
    key => typeof key === 'string' && key
  );
}

/**
 * Whether an app binds an integration: a key of `app.integrations` that is the installation's id,
 * its definition's id (every installation of the definition), `type:<type>` (every
 * installation of the type) or `"*"` (every integration it does not exclude). `info` is the
 * probe's answer (`GET /api/integrations/:id/files`).
 *
 * @param {Object} app - an entry of `GET /api/apps`
 * @param {{id: string, definition?: string, type?: string|null}} info
 * @returns {boolean}
 */
export function appBindsIntegration(app, info) {
  const bindings = app?.integrations;
  if (!info?.id || !bindings || typeof bindings !== 'object' || Array.isArray(bindings)) {
    return false;
  }
  return (
    ownKeysOf(info).some(key => Object.hasOwn(bindings, key)) ||
    isCoveredByAllIntegrations(bindings, info)
  );
}

/**
 * The keys of an app's bindings that stand for the integration a document comes from, and that
 * give the chat tools (a binding with `actions: []` or iAssistant binds none). They are the tool
 * references the chat's integration switch toggles.
 *
 * @param {Object} app - an entry of `GET /api/apps`
 * @param {{id: string, definition?: string, type?: string|null}} info - the probe's answer
 * @returns {string[]}
 */
export function boundToolRefsFor(app, info) {
  if (!appBindsIntegration(app, info)) return [];
  const toolRefs = new Set(boundIntegrationRefs(app));
  const own = ownKeysOf(info).filter(key => Object.hasOwn(app.integrations, key));
  // `"*"` stands for the integration only when no key of its own binds it.
  if (own.length === 0) return toolRefs.has(ALL_INTEGRATIONS_KEY) ? [ALL_INTEGRATIONS_KEY] : [];
  return own.filter(key => toolRefs.has(key));
}

/** The definition whose documents the server can ingest into a chat by reference. */
const SERVER_INGEST_DEFINITIONS = Object.freeze({ 'com.intrafind/ifinder': 'ifinder-document' });

/**
 * The `source` the chat's file endpoint takes (`POST /api/chats/:chatId/files`,
 * `services/chatFiles/fileSources.js`) for a document of an installed integration, or `null` when
 * the server cannot fetch from it: the server then fetches the original itself, with the user's own
 * rights, stores it and extracts the text — the document never passes through the browser.
 *
 * @param {{definition?: string|null}|null} info - the probe's answer
 * @param {{documentId: string, searchProfile?: string}} doc
 * @returns {{kind: string, ref: Object}|null}
 */
export function serverFileSourceFor(info, doc) {
  const kind = info?.definition ? SERVER_INGEST_DEFINITIONS[info.definition] : null;
  if (!kind || !doc?.documentId) return null;
  return {
    kind,
    ref: {
      documentId: doc.documentId,
      ...(doc.searchProfile ? { searchProfile: doc.searchProfile } : {})
    }
  };
}

/**
 * What kind of attachment a document becomes: `image` (resized for a vision model), `audio`, or
 * `document` (text extraction, original kept) — the same split `processCloudFile` makes.
 *
 * @param {{mediaType?: string, filename?: string, contentType?: string}} details
 * @returns {'image'|'audio'|'document'}
 */
export function documentKindOf({ mediaType, filename, contentType } = {}) {
  const fromName = filename ? contentTypeFromExtension(filename) : 'application/octet-stream';
  const type = [fromName, contentType, mediaType].find(
    candidate => typeof candidate === 'string' && /^(image|audio)\//.test(candidate)
  );
  if (type?.startsWith('image/') && /^image\/(jpe?g|png|gif|webp)$/.test(type)) return 'image';
  if (type?.startsWith('audio/')) return 'audio';
  return 'document';
}

/**
 * Whether the picker offers an app for a pending document: a chat app that **binds the
 * integration** the document comes from. The binding is what lets an app receive the integration's
 * documents (as it lets an app attach files from a storage provider, whatever its local upload
 * settings say); an app that never opted into the integration never receives its documents.
 *
 * @param {Object} app - an entry of `GET /api/apps`
 * @param {{id: string, definition?: string, type?: string|null}} info - the probe's answer
 * @returns {boolean}
 */
export function appCanTakeDocument(app, info) {
  if (!app || (app.type || 'chat') !== 'chat') return false;
  return appBindsIntegration(app, info);
}

/**
 * Whether a chat can take the pending document now: this route's own app is loaded (the route
 * resolves an app id case-insensitively, so `/apps/Summarizer` loads the app `summarizer`), its
 * settings are initialized for it rather than for the previous app, the models have loaded and one
 * is selected (the model decides what an image or audio needs).
 *
 * @param {Object} state
 * @param {Object|null} state.app - the loaded app
 * @param {string} [state.appId] - the route's app id
 * @param {boolean} state.modelsLoading
 * @param {string|null} state.settingsInitializedFor - the app id `useAppSettings` initialized
 * @param {Object|null} state.model - the selected model object
 * @returns {boolean}
 */
export function isChatReadyForDocument({
  app,
  appId,
  modelsLoading,
  settingsInitializedFor,
  model
}) {
  return Boolean(
    app &&
    appId &&
    String(app.id).toLowerCase() === String(appId).toLowerCase() &&
    !modelsLoading &&
    settingsInitializedFor === app.id &&
    model
  );
}

/**
 * The text for a document that could not be attached, by the HTTP status of the failure.
 *
 * @param {number|undefined} status
 * @returns {'noAccess'|'notFound'|'failed'}
 */
export function documentFailureKind(status) {
  if (status === 401 || status === 403) return 'noAccess';
  if (status === 404) return 'notFound';
  return 'failed';
}
