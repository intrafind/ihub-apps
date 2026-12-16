// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { fetchIntegrationFilesProbe } from '../../../api/endpoints/integrationFiles';
import { deleteChatFile, uploadChatFile } from '../../../api';
import { getLocalizedContent } from '../../../utils/localizeContent';
import { processCloudFile } from '../../upload/utils/cloudFileProcessing';
import {
  appBindsIntegration,
  boundToolRefsFor,
  documentFailureKind,
  documentKindOf,
  documentRefOf,
  pendingDocumentKey,
  pendingDocumentsOf,
  serverFileSourceFor
} from '../utils/pendingDocument';
import { fetchIntegrationDocumentFile } from '../utils/integrationDocument';
import { modelTakesFileKind } from '../../../shared/utils/modelInputCapabilities';
import { uploadErrorCode, withStoredFile } from '../../chat/utils/chatFileUpload';

/** The id under which this hook reports itself as busy to the composer (`setAttachmentProcessing`). */
const BUSY_ID = 'integration-document';

/** The label under which an integration's document is shown (`iFinder document`), or `{}`. */
function displayTypeOf(live, info) {
  const label = getLocalizedContent(info?.name, live.language);
  return label
    ? {
        displayType: live.t('sources.documentFromIntegration', {
          defaultValue: '{{name}} document',
          name: label
        })
      }
    : {};
}

/**
 * The user-facing kind of a failed attach: the integration is not available (the gate, or the
 * server's refusal to fetch from it), no access, not found, or a failure to try again.
 *
 * The file API wraps the axios error (`originalError`); the integration routes do not.
 *
 * @param {Object} err
 * @returns {'unavailable'|'noAccess'|'notFound'|'failed'}
 */
function failureKindOf(err) {
  const response = err?.response || err?.originalError?.response;
  const code = response?.data?.code || response?.data?.details?.code;
  if (UNAVAILABLE_CODES.has(code)) return 'unavailable';
  return documentFailureKind(response?.status);
}

/** The chat message for a failed attach. */
function failureMessageOf(kind, t) {
  return {
    unavailable: t(
      'sources.documentUnavailable',
      'The document could not be attached: the system it comes from is not available to you.'
    ),
    noAccess: t(
      'sources.documentNoAccess',
      'The document could not be attached: you do not have access to it.'
    ),
    notFound: t(
      'sources.documentNotFound',
      'The document could not be attached: it was not found. It may have been moved or deleted.'
    ),
    failed: t(
      'sources.documentAttachFailed',
      'The document could not be attached. Please try again.'
    )
  }[kind];
}

/**
 * Answers of the chat file endpoint that are about the document or the system it comes from, not
 * about storing it: reported in the chat, because the browser could not fetch it either. Every
 * other refusal (a quota, no text, a file store that is down, a type the server cannot read) is the
 * server's own limit on storing, and the browser path still attaches the document, as it did before
 * the server fetched documents. `SCAN_REJECTED` stays a refusal: the security scan said no.
 */
const SOURCE_REFUSALS = new Set([
  'SOURCE_FORBIDDEN',
  'SOURCE_GONE',
  'SOURCE_UNAVAILABLE',
  'SOURCE_INVALID',
  'SOURCE_FAILED',
  'SCAN_REJECTED'
]);

/** Whether the server's refusal is final (see {@link SOURCE_REFUSALS}) and not a reason to fall back. */
function isFinalRefusal(err) {
  if (SOURCE_REFUSALS.has(uploadErrorCode(err))) return true;
  const status = (err?.response || err?.originalError?.response)?.status;
  return status === 401 || status === 403 || status === 404;
}

/** Codes of a refusal that means the system the document comes from is not available. */
const UNAVAILABLE_CODES = new Set([
  'INTEGRATION_NOT_GRANTED',
  'INTEGRATION_NOT_CONFIGURED',
  'INTEGRATION_NOT_FOUND',
  'SOURCE_UNAVAILABLE'
]);

/**
 * Attach by reference: the server fetches the document, stores it and reads it; nothing passes
 * through the browser. The composer gets a stub (see `attachmentContent.js`).
 *
 * @param {Object} ctx - `{ live, doc, stale, fallbackName }` of the document
 * @param {Object} info - the probe's answer
 * @param {{kind: string, ref: Object}} source - what the server fetches
 * @param {{ephemeral?: boolean}} serverFiles
 * @returns {Promise<Object|'stale'|'fallback'>} the composer's file; `fallback`: the server cannot
 *   or may not store the file (an image or audio, a quota), so the browser fetches it; a final
 *   refusal is thrown
 */
async function attachByReference(ctx, info, source, serverFiles) {
  const { live, doc, stale, fallbackName } = ctx;
  let stored;
  try {
    stored = await uploadChatFile(
      live.chatId,
      { source },
      {
        fields: {
          ...(live.app?.id ? { appId: live.app.id } : {}),
          ...(serverFiles.ephemeral ? { ephemeral: true } : {})
        }
      }
    );
  } catch (serverError) {
    // The document or its system said no: reported by the caller. Anything else is about storing
    // it (a quota, no text, an image the server cannot read): the browser fetches it instead.
    if (isFinalRefusal(serverError)) throw serverError;
    return 'fallback';
  }
  // The route answers with the stored file itself (`201` + `Location`); `{ file }` is an older shape.
  const descriptor = stored?.file || stored;
  if (!descriptor?.id) throw new Error('No file in the response');
  if (stale()) {
    // The chat moved on: do not leave the file the server just stored behind
    deleteChatFile(live.chatId, descriptor.id).catch(() => {});
    return 'stale';
  }
  return withStoredFile(
    {
      type: 'document',
      source: doc.integration,
      integration: doc.integration,
      chatId: live.chatId,
      fileName: descriptor.name || fallbackName,
      fileSize: descriptor.originalBytes || descriptor.bytes || 0,
      fileType: descriptor.mimeType || 'application/octet-stream',
      ...displayTypeOf(live, info)
    },
    descriptor
  );
}

/** Thrown for a document the selected model cannot take; reported like a failed attach. */
class ModelCannotTakeError extends Error {}

/**
 * Attach in the browser: fetch the original through the integration's route, check that the model
 * can take it, and process it like the Nextcloud embed does (an image for a vision model, audio, or
 * a document that keeps its original next to the extracted text).
 *
 * @param {Object} ctx - see {@link attachByReference}
 * @param {Object} info - the probe's answer
 * @param {Object} uploadConfig
 * @returns {Promise<Object|'stale'>} the composer's file; a model that cannot take it throws
 *   {@link ModelCannotTakeError}
 */
async function attachInBrowser(ctx, info, uploadConfig) {
  const { live, doc, stale, fallbackName } = ctx;
  const file = await fetchIntegrationDocumentFile({
    integration: doc.integration,
    ref: documentRefOf(doc),
    fallbackName
  });
  if (stale()) return 'stale';

  const kind = documentKindOf({ contentType: file.type, filename: file.name });
  if (!modelTakesFileKind(kind, live.currentModel)) throw new ModelCannotTakeError();

  const processed = await processCloudFile(file, uploadConfig);
  if (stale()) return 'stale';
  return {
    ...processed,
    source: doc.integration,
    integration: doc.integration,
    ...(kind === 'document' ? displayTypeOf(live, info) : {})
  };
}

/**
 * Attaches one document: by reference where the server can fetch it, else in the browser.
 *
 * @returns {Promise<Object|'stale'>}
 */
async function attachOne(ctx, info, uploadConfig) {
  const { live } = ctx;
  const serverFiles = live.serverFiles;
  // Only for a model that takes documents (a transcription model does not): the browser path
  // checks what the file really is against the model.
  const serverSource =
    serverFiles?.enabled && live.chatId && modelTakesFileKind('document', live.currentModel)
      ? serverFileSourceFor(info, ctx.doc)
      : null;
  if (serverSource) {
    const outcome = await attachByReference(ctx, info, serverSource, serverFiles);
    if (outcome !== 'fallback') return outcome;
  }
  return attachInBrowser(ctx, info, uploadConfig);
}

/**
 * Attaches one document of an installed integration to a chat, outside a link: what the iFinder
 * browser's chat destination does for each picked document. The same two ways as for a link
 * ({@link attachOne}): by reference on the server where the chat keeps its files there, else in
 * the browser. Nothing is put into the composer here: the caller adds the file it resolves with.
 *
 * @param {Object} options
 * @param {Object} options.live - `{ chatId, app, currentModel, serverFiles, t, language }`
 * @param {{documentId: string, integration: string, searchProfile?: string}} options.doc
 * @param {Object} options.info - the probe's answer (`fetchIntegrationFilesProbe`)
 * @param {Object} options.uploadConfig - `createUploadConfig(app, model)`
 * @param {string} [options.fallbackName='document'] - the name when the system gives none
 * @param {() => boolean} [options.stale] - the attach is no longer wanted (the dialog closed)
 * @returns {Promise<Object|'stale'>} the composer's file
 * @throws the failure; {@link attachFailureCodeOf} names it
 */
export function attachIntegrationDocument({
  live,
  doc,
  info,
  uploadConfig,
  fallbackName = 'document',
  stale = () => false
}) {
  return attachOne({ live, doc, stale, fallbackName }, info, uploadConfig || {});
}

/**
 * The code of a failed {@link attachIntegrationDocument}, as a batch add names a skipped
 * document (`features/ifinder-browser/review/outcome.js`): the model cannot take the file, the
 * integration is not available, no access, not found, or a failure to try again.
 *
 * @param {unknown} err
 * @returns {'MODEL_CANNOT_TAKE'|'INTEGRATION_NOT_GRANTED'|'FORBIDDEN'|'NOT_FOUND'|'UPSTREAM_ERROR'}
 */
export function attachFailureCodeOf(err) {
  if (err instanceof ModelCannotTakeError) return 'MODEL_CANNOT_TAKE';
  return {
    unavailable: 'INTEGRATION_NOT_GRANTED',
    noAccess: 'FORBIDDEN',
    notFound: 'NOT_FOUND',
    failed: 'UPSTREAM_ERROR'
  }[failureKindOf(err)];
}

/** The chat message for a document that could not be attached. */
function messageOf(err, t) {
  if (err instanceof ModelCannotTakeError) {
    return t(
      'sources.documentModelCannot',
      'The document could not be attached: the selected model cannot take this kind of file.'
    );
  }
  return failureMessageOf(failureKindOf(err), t);
}

/**
 * Attaches the documents a link names (`?documentId=…&integration=…`; `documentId` may repeat) to
 * the chat, once the app and its model are known. Each document becomes a file of its own, as with
 * several files picked from a storage provider:
 *
 * 1. ask the integration whether it hands documents to this user (the gate), and check that the
 *    app binds it (its local upload settings do not matter);
 * 2. **by reference, on the server** — when the chat keeps files on the server and the server can
 *    fetch from the integration (iFinder): post `{ source: { kind, ref } }` to the chat's file
 *    endpoint. The server fetches the original itself with the user's own rights, stores it and
 *    extracts the text; the composer holds a stub (the stored file's id), and the document never
 *    passes through the browser;
 * 3. **in the browser** — otherwise (the server keeps no chat files, the integration is not one the
 *    server can fetch from, or the file is an image or audio that has to reach a vision or audio
 *    model as bytes): fetch the original through `GET /api/integrations/:integration/files/:id/content`,
 *    check that the model can take it, and `processCloudFile` it the way the Nextcloud embed does
 *    (`useNextcloudEmbedAttachments`).
 *
 * A placeholder per document shows while they load, one after the other. A document that cannot be
 * attached is left out and says why in the chat (`addSystemMessage`, once per reason): no access,
 * not found, the integration not available, the app does not use it, or the model cannot take this
 * kind of file. Whatever happens, `onConsumed` runs at the end so the link's parameters leave the
 * address and a refresh does not attach again.
 *
 * @param {Object} options
 * @param {{documentIds: string[], integration: string, searchProfile?: string, prefill?: string}|null} options.pending
 * @param {boolean} options.ready - this chat's app is loaded and its settings picked a model
 * @param {string} [options.appId] - the route's app: a change ends a run that is under way
 * @param {string} [options.chatId] - the chat shown: a new chat ends a run that is under way
 * @param {Object} options.app
 * @param {Object|null} options.currentModel - the selected model object
 * @param {Object} options.fileUploadHandler - `useFileUploadHandler()`
 * @param {(content: string, isError?: boolean) => void} options.addSystemMessage
 * @param {{enabled: boolean, ephemeral?: boolean}} [options.serverFiles] - whether the chat keeps
 *   files on the server (`useChatFilePreUpload().enabled`) and whether the chat is temporary
 * @param {(refs: string[]) => void} [options.onIntegrationBound] - the tool references of the app's
 *   binding for the integration the document comes from: the chat switches them on, whatever the
 *   user's default for the app says, because the link came from that system
 * @param {() => void} options.onConsumed
 */
/** The entries of a composer selection, which holds one file, a list of them or none. */
const entriesOf = selection => [selection].flat().filter(Boolean);

/** The composer selection of `entries`: none, the one, or the list. */
function selectionOf(entries) {
  if (entries.length === 0) return null;
  return entries.length === 1 ? entries[0] : entries;
}

/**
 * The selection with `from` replaced by `to` (left out when `to` is null). Unchanged when `from`
 * is no longer in it: the user removed it meanwhile, and what they removed stays removed.
 *
 * @param {Object|Object[]|null} selection - what the composer holds now
 * @param {Object} from - an entry, compared by identity
 * @param {Object|null} to
 * @returns {Object|Object[]|null}
 */
export function replaceEntry(selection, from, to) {
  const entries = entriesOf(selection);
  if (!entries.includes(from)) return selection;
  return selectionOf(entries.flatMap(entry => (entry === from ? [to].filter(Boolean) : [entry])));
}

/**
 * The selection without the entries in `gone`, compared by identity; everything else stays.
 *
 * @param {Object|Object[]|null} selection
 * @param {Set<Object>} gone
 * @returns {Object|Object[]|null}
 */
export function removeEntries(selection, gone) {
  const entries = entriesOf(selection);
  const kept = entries.filter(entry => !gone.has(entry));
  return kept.length === entries.length ? selection : selectionOf(kept);
}

/**
 * Attaches the documents one after the other, each in place of its placeholder; one that fails is
 * reported and left out, and the others go on.
 *
 * @returns {Promise<'done'|'stale'>} `stale` when the run stopped because it is stale
 */
async function attachEach({ live, docs, placeholders, info, uploadConfig, stale, say, settle }) {
  for (let i = 0; i < docs.length; i += 1) {
    // A single document's `prefill` may be its name; for several it is only the message.
    const fallbackName = (docs.length === 1 && docs[i].prefill) || 'document';
    const ctx = { live, doc: docs[i], stale, fallbackName };
    let outcome;
    try {
      outcome = await attachOne(ctx, info, uploadConfig);
    } catch (err) {
      if (stale()) return 'stale';
      console.error('Failed to fetch and attach the document:', err);
      say(messageOf(err, live.t));
      outcome = null;
    }
    if (outcome === 'stale' || stale()) return 'stale';
    settle(placeholders[i], outcome);
  }
  return 'done';
}

export default function useIntegrationDocumentAttachment({
  pending,
  ready,
  appId,
  chatId,
  app,
  currentModel,
  fileUploadHandler,
  addSystemMessage,
  serverFiles,
  onIntegrationBound,
  onConsumed
}) {
  const { t, i18n } = useTranslation();
  const liveRef = useRef({});
  // Read through a ref so a re-render (a new handler object, a model that finished loading) neither
  // restarts nor cancels a download that is under way.
  useEffect(() => {
    liveRef.current = {
      pending,
      appId,
      chatId,
      app,
      currentModel,
      fileUploadHandler,
      addSystemMessage,
      serverFiles,
      onIntegrationBound,
      onConsumed,
      t,
      language: i18n.language
    };
  });

  const key = pendingDocumentKey(pending);
  const attachedKeyRef = useRef(null);
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    if (!key || !ready || attachedKeyRef.current === key) return;
    attachedKeyRef.current = key;

    const run = async () => {
      const live = liveRef.current;
      const { pending, fileUploadHandler: uploader } = live;
      const docs = pendingDocumentsOf(pending);
      const startedAppId = live.app?.id;
      const startedRouteAppId = live.appId;
      const startedChatId = live.chatId;
      // What this run started for is gone: the chat was left, a new chat started, another app
      // opened, or other documents are pending. It then touches neither the attachments nor the
      // address.
      const stale = () => {
        const now = liveRef.current;
        return (
          !mountedRef.current ||
          pendingDocumentKey(now.pending) !== key ||
          now.app?.id !== startedAppId ||
          now.appId !== startedRouteAppId ||
          now.chatId !== startedChatId
        );
      };
      // Messages go out once per reason, however many documents share it.
      const said = new Set();
      const say = message => {
        if (!message || said.has(message)) return;
        said.add(message);
        live.addSystemMessage?.(message, true);
      };
      // What this run put into the composer: a placeholder per document, each replaced by its file
      // as it arrives or dropped when it cannot be attached. Every change applies to what the
      // composer holds at that moment, by entry, so a file the user removed meanwhile stays
      // removed and their own files stay. A stale run takes away only the placeholders still
      // waiting, so none stays as an endless spinner.
      const placeholders = docs.map(doc => ({
        type: 'document',
        source: doc.integration,
        fileName:
          (docs.length === 1 && doc.prefill) ||
          live.t('attachedFiles.loading', 'Loading document...'),
        fileSize: 0,
        fileType: 'application/octet-stream',
        loading: true
      }));
      const waiting = new Set(placeholders);
      const settle = (placeholder, file) => {
        waiting.delete(placeholder);
        uploader.setSelectedFile(prev => replaceEntry(prev, placeholder, file));
      };
      const dropPlaceholders = () => {
        const gone = new Set(waiting);
        waiting.clear();
        liveRef.current.fileUploadHandler?.setSelectedFile?.(prev => removeEntries(prev, gone));
      };

      try {
        // A message sent while the documents load would go out without them (the composer holds
        // Send while an attachment is processing), whether the user presses it or the link
        // auto-sends.
        uploader.setAttachmentProcessing?.(BUSY_ID, true);
        const uploadConfig = uploader.createUploadConfig(live.app, live.currentModel) || {};
        uploader.setSelectedFile(selectionOf(placeholders));

        // The probe is the gate: not installed, not configured or not granted ends here.
        const info = await fetchIntegrationFilesProbe({ integration: pending.integration });
        if (stale()) {
          dropPlaceholders();
          return;
        }
        // An installed integration's documents go only to an app that binds it: the binding is
        // what lets the app receive them (as with a storage provider's files), whatever its local
        // upload settings say. A provider that is not an installation (`project`) keeps its own rules.
        if (info?.definition && !appBindsIntegration(live.app, info)) {
          dropPlaceholders();
          say(
            live.t(
              'sources.documentAppNotBound',
              'The document could not be attached: this app does not use the system it comes from.'
            )
          );
          return;
        }
        // The link came from that system, so its tools are on in this chat even when the user's
        // default for the app has them off (or the binding is available only).
        const boundRefs = boundToolRefsFor(live.app, info);
        if (boundRefs.length > 0) liveRef.current.onIntegrationBound?.(boundRefs);

        const result = await attachEach({
          live,
          docs,
          placeholders,
          info,
          uploadConfig,
          stale,
          say,
          settle
        });
        if (result === 'stale') dropPlaceholders();
      } catch (err) {
        console.error('Failed to fetch and attach the document:', err);
        dropPlaceholders();
        if (stale()) return;
        say(failureMessageOf(failureKindOf(err), live.t));
      } finally {
        // Also when the run is stale: the flag is this run's, and nothing else clears it.
        uploader.setAttachmentProcessing?.(BUSY_ID, false);
        // The latest callback: it reads the address as it is now, not as it was when this run
        // started, so it cannot bring back a setting the user removed meanwhile. Not at all when
        // the run is stale: the address belongs to something else by then.
        if (!stale()) liveRef.current.onConsumed?.();
      }
    };

    void run();
  }, [key, ready]);
}
