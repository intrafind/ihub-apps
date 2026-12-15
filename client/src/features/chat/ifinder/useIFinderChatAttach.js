// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { fetchIntegrationFilesProbe } from '../../../api/endpoints/integrationFiles';
import { uploadChatFile } from '../../../api';
import { useOptionalAuth } from '../../../shared/contexts/authContextValue';
import { getLocalizedContent } from '../../../utils/localizeContent';
import { appCanTakeDocument } from '../../apps/utils/pendingDocument';
import {
  attachFailureCodeOf,
  attachIntegrationDocument
} from '../../apps/hooks/useIntegrationDocumentAttachment';
import { buildChatDestination } from '../../ifinder-browser/destinations/chatDestination';
import { modelTakesFileKind } from '../../../shared/utils/modelInputCapabilities';
import { uploadErrorCode, withStoredFile } from '../utils/chatFileUpload';

/** The installation the iFinder browser and its routes use (`/api/integrations/ifinder/*`). */
export const IFINDER_INTEGRATION = 'ifinder';

/** The id under which an attach reports itself as busy to the composer. */
const BUSY_ID = 'ifinder-browser';

/**
 * The probe's answer per user, for the life of the page: one request however
 * often a chat opens. `null` when iFinder does not hand documents to the user
 * or could not be asked. A failed probe is not kept: the next chat asks again,
 * so a moment without the server (a network blip, a session being renewed)
 * does not hide the entry until the page is reloaded.
 */
const probes = new Map();

function probeFor(userId) {
  if (!probes.has(userId)) {
    probes.set(
      userId,
      fetchIntegrationFilesProbe({ integration: IFINDER_INTEGRATION }).catch(() => {
        probes.delete(userId);
        return null;
      })
    );
  }
  return probes.get(userId);
}

/** Forget the probes (tests; a user who signs in again starts afresh by id anyway). */
export function resetIFinderProbesForTests() {
  probes.clear();
}

/** The entries of a composer selection, which holds one file, a list of them or none. */
const entriesOf = selection => [selection].flat().filter(Boolean);

/** The composer selection of `entries`: none, the one, or the list. */
const selectionOf = entries =>
  entries.length === 0 ? null : entries.length === 1 ? entries[0] : entries;

/**
 * The code a document that was not attached is named with in the batch answer: the
 * attach's own reason, or `QUOTA_FILES` for a chat that holds no more files.
 *
 * @param {unknown} error
 * @returns {string}
 */
function skippedCodeOf(error) {
  if (/^QUOTA_/.test(uploadErrorCode(error))) return 'QUOTA_FILES';
  return attachFailureCodeOf(error);
}

/**
 * The text of a search that could not be attached, by the server's code
 * (`ifinder-query` chat file source).
 *
 * @param {unknown} error
 * @param {Function} t
 * @returns {string}
 */
export function searchErrorMessage(error, t) {
  const code = uploadErrorCode(error);
  const known = {
    SOURCE_FORBIDDEN: 'ifinderBrowser.chatAttach.errors.forbidden',
    SOURCE_GONE: 'ifinderBrowser.chatAttach.errors.empty',
    SOURCE_INVALID: 'ifinderBrowser.chatAttach.errors.invalid',
    SOURCE_UNAVAILABLE: 'ifinderBrowser.chatAttach.errors.unavailable'
  }[code];
  if (known) return t(known);
  if (/^QUOTA_/.test(code)) return t('ifinderBrowser.chat.outcome.reason.QUOTA');
  return t('ifinderBrowser.chat.review.saveFailed');
}

/**
 * Attach from iFinder in a chat (concept `ifinder-project-browser`, 11.2): whether the "+" menu
 * offers "iFinder documents…", the dialog's open state, and the chat destination the browser adds
 * to.
 *
 * **Offered** to a signed-in user in a chat app that binds iFinder, when iFinder hands documents
 * to this user (`GET /api/integrations/ifinder/files`, asked once per page) and the model takes
 * documents: the same rule as a document handed over from iFinder by a link. The probe is asked
 * only when the server lists iFinder among the chat's integrations (`GET
 * /api/integrations/scopes`, which does so when iFinder is configured, bound to the app and
 * granted to the user): an app without iFinder sends no request that would answer 404.
 *
 * **Documents** are attached one by one, as a link's documents are
 * (`attachIntegrationDocument`): by reference on the server where the chat keeps its files there,
 * else in the browser. The files go into the composer together once all are done; one that cannot
 * be attached is named in the browser's review with its reason, and the others are attached.
 *
 * **A search** is offered where the chat keeps its files on the server: the server runs it with
 * the user's rights and stores the text of its best documents as one file
 * (`{ source: { kind: 'ifinder-query', ref, name } }`).
 *
 * @param {Object} options
 * @param {Object|null} options.app
 * @param {string|null} options.chatId
 * @param {Object|null} options.currentModel - the selected model object
 * @param {Object} options.fileUploadHandler - `useFileUploadHandler()`
 * @param {{enabled: boolean, ephemeral?: boolean}} options.serverFiles
 * @param {Array<{id: string}>} [options.scopeIntegrations] - The chat's integrations as
 *   `useIntegrationScopes` lists them
 * @returns {{available: boolean, mounted: boolean, open: () => void, close: () => void,
 *   isOpen: boolean,
 *   destination: import('../../ifinder-browser/destinations/chatDestination').ChatDestination|null,
 *   userId: string}}
 */
export default function useIFinderChatAttach({
  app,
  chatId,
  currentModel,
  fileUploadHandler,
  serverFiles,
  scopeIntegrations
}) {
  const { t, i18n } = useTranslation();
  const auth = useOptionalAuth();
  const user = auth?.user;
  const userId = user?.id ?? 'anonymous';
  const signedIn = Boolean(user?.id) && userId !== 'anonymous' && !user?.isAnonymous;
  // The probe's answer, and for whom: an answer for another user is never used.
  const [probe, setProbe] = useState({ userId: null, info: null });
  const [isOpen, setIsOpen] = useState(false);
  // The dialog (and the browser's chunk) is loaded the first time it opens, then kept.
  const [mounted, setMounted] = useState(false);

  // Only where the server lists iFinder for this app and user: no request for the others.
  const mayBind = Boolean(
    Array.isArray(scopeIntegrations) &&
    scopeIntegrations.some(integration => integration?.id === IFINDER_INTEGRATION)
  );
  useEffect(() => {
    if (!signedIn || !mayBind) return undefined;
    let cancelled = false;
    probeFor(userId).then(answer => {
      if (!cancelled) setProbe({ userId, info: answer });
    });
    return () => {
      cancelled = true;
    };
  }, [signedIn, mayBind, userId]);
  const info = signedIn && mayBind && probe.userId === userId ? probe.info : null;

  const available = Boolean(
    signedIn &&
    info &&
    appCanTakeDocument(app, info) &&
    currentModel &&
    modelTakesFileKind('document', currentModel)
  );

  // Read through a ref: the destination stays the same object while the chat re-renders, so the
  // browser does not start over; an attach reads the chat as it is when it runs.
  const liveRef = useRef({});
  useEffect(() => {
    liveRef.current = { app, chatId, currentModel, fileUploadHandler, serverFiles, info, t, i18n };
  });

  const addToComposer = useCallback(files => {
    if (files.length === 0) return;
    liveRef.current.fileUploadHandler?.setSelectedFile?.(prev =>
      selectionOf([...entriesOf(prev), ...files])
    );
  }, []);

  const attachDocuments = useCallback(
    async (entries, { signal } = {}) => {
      const live = liveRef.current;
      const uploader = live.fileUploadHandler;
      const context = {
        chatId: live.chatId,
        app: live.app,
        currentModel: live.currentModel,
        serverFiles: live.serverFiles,
        t: live.t,
        language: live.i18n?.language
      };
      const uploadConfig = uploader?.createUploadConfig?.(live.app, live.currentModel) || {};
      const files = [];
      const added = [];
      const skipped = [];
      uploader?.setAttachmentProcessing?.(BUSY_ID, true);
      try {
        for (const entry of entries) {
          if (signal?.aborted) {
            skipped.push({ documentId: entry.documentId, code: 'ABORTED' });
            continue;
          }
          try {
            const file = await attachIntegrationDocument({
              live: context,
              doc: {
                documentId: entry.documentId,
                integration: IFINDER_INTEGRATION,
                ...(entry.profile ? { searchProfile: entry.profile } : {})
              },
              info: live.info,
              uploadConfig,
              fallbackName: entry.fileName || entry.title || 'document',
              stale: () => Boolean(signal?.aborted)
            });
            if (file === 'stale') {
              skipped.push({ documentId: entry.documentId, code: 'ABORTED' });
              continue;
            }
            files.push({ ...file, ifinderDocumentId: entry.documentId });
            added.push(entry.documentId);
          } catch (error) {
            skipped.push({ documentId: entry.documentId, code: skippedCodeOf(error) });
          }
        }
      } finally {
        // What was attached is in the chat, also when the attach was left half way.
        addToComposer(files);
        uploader?.setAttachmentProcessing?.(BUSY_ID, false);
      }
      return {
        items: files.map(file => ({
          id: file.fileId || file.ifinderDocumentId,
          ref: { documentId: file.ifinderDocumentId }
        })),
        added,
        alreadyMember: [],
        skipped
      };
    },
    [addToComposer]
  );

  const attachSearch = useCallback(
    async ({ ref, name }) => {
      const live = liveRef.current;
      const stored = await uploadChatFile(
        live.chatId,
        { source: { kind: 'ifinder-query', ref, name } },
        {
          fields: {
            ...(live.app?.id ? { appId: live.app.id } : {}),
            ...(live.serverFiles?.ephemeral ? { ephemeral: true } : {})
          }
        }
      );
      // The route answers with the stored file itself (`201` + `Location`).
      const descriptor = stored?.file || stored;
      if (!descriptor?.id) throw new Error('No file in the response');
      const label = getLocalizedContent(live.info?.name, live.i18n?.language);
      const file = withStoredFile(
        {
          type: 'document',
          source: IFINDER_INTEGRATION,
          integration: IFINDER_INTEGRATION,
          chatId: live.chatId,
          fileName: descriptor.name || name,
          fileSize: descriptor.originalBytes || descriptor.bytes || 0,
          fileType: descriptor.mimeType || 'text/plain',
          displayType: live.t('ifinderBrowser.chatAttach.searchType', {
            name: label || 'iFinder'
          })
        },
        descriptor
      );
      addToComposer([file]);
      return file;
    },
    [addToComposer]
  );

  const searches = Boolean(serverFiles?.enabled && chatId);
  const selected = fileUploadHandler?.selectedFile;
  const attachedIds = useMemo(
    () =>
      entriesOf(selected)
        .map(file => file?.ifinderDocumentId)
        .filter(Boolean),
    [selected]
  );
  const attachedKey = attachedIds.join('\u0000');
  const appName = getLocalizedContent(app?.name, i18n.language) || '';

  const destination = useMemo(
    () =>
      available
        ? buildChatDestination({
            chatId,
            appId: app?.id,
            attachDocuments,
            attachSearch: searches ? attachSearch : undefined,
            existingDocumentIds: attachedKey ? attachedKey.split('\u0000') : [],
            errorMessage: error => searchErrorMessage(error, liveRef.current.t),
            name: appName
          })
        : null,
    [available, chatId, app?.id, attachDocuments, attachSearch, searches, attachedKey, appName]
  );

  const open = useCallback(() => {
    setMounted(true);
    setIsOpen(true);
  }, []);
  const close = useCallback(() => setIsOpen(false), []);

  return {
    available,
    mounted: mounted && available,
    isOpen: isOpen && available,
    open,
    close,
    destination,
    userId
  };
}
