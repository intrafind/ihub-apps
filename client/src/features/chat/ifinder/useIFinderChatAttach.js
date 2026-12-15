// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { fetchIntegrationFilesProbe } from '../../../api/endpoints/integrationFiles';
import { useOptionalAuth } from '../../../shared/contexts/authContextValue';
import { getLocalizedContent } from '../../../utils/localizeContent';
import { appCanTakeDocument } from '../../apps/utils/pendingDocument';
import {
  attachFailureCodeOf,
  attachIntegrationDocument
} from '../../apps/hooks/useIntegrationDocumentAttachment';
import { buildChatDestination } from '../../ifinder-browser/destinations/chatDestination';
import { modelTakesFileKind } from '../../../shared/utils/modelInputCapabilities';
import { uploadErrorCode } from '../utils/chatFileUpload';
import { MAX_SEARCH_NAME_LENGTH } from '../../ifinder-browser/review/savedSearch';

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
 * The search a chat keeps from what the browser's "Attach this search" hands over: the query,
 * the filters and the profile, under the name the user gave it. Nothing else: the chat searches
 * inside it and takes no best N or order from it.
 *
 * @param {{ref: Object, name?: string}} search - `destination.saveSearch`'s argument
 * @param {string|null} [fallbackProfile] - The chat's iFinder profile, for a search without one
 * @returns {{name?: string, query: string, searchProfile: string, filters?: Object[]}}
 * @throws {Error} for a search without a profile
 */
export function chatSearchOf({ ref, name } = {}, fallbackProfile = null) {
  const searchProfile = ref?.searchProfile || fallbackProfile;
  if (!searchProfile) throw new Error('The search has no search profile');
  const filters = Array.isArray(ref?.filters) && ref.filters.length > 0 ? ref.filters : null;
  // The server takes names up to the browser's limit; a longer one would refuse every turn.
  const shown = typeof name === 'string' ? name.trim().slice(0, MAX_SEARCH_NAME_LENGTH) : '';
  return {
    ...(shown ? { name: shown } : {}),
    query: typeof ref?.query === 'string' ? ref.query : '',
    searchProfile,
    ...(filters ? { filters } : {})
  };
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
 * **A search** is kept with the chat, not read into it: its query, filters and profile go to
 * `onAttachSearch`, and the chat sends them with every turn (`integrationSearches`), so each
 * iFinder search of the chat runs only inside it. The composer shows it until it is removed.
 *
 * @param {Object} options
 * @param {Object|null} options.app
 * @param {string|null} options.chatId
 * @param {Object|null} options.currentModel - the selected model object
 * @param {Object} options.fileUploadHandler - `useFileUploadHandler()`
 * @param {{enabled: boolean, ephemeral?: boolean}} options.serverFiles
 * @param {Array<{id: string, current?: string}>} [options.scopeIntegrations] - The chat's
 *   integrations as `useIntegrationScopes` lists them
 * @param {(search: Object) => void} [options.onAttachSearch] - Keeps a search with the chat
 *   ({@link chatSearchOf}); without it the browser offers documents only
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
  scopeIntegrations,
  onAttachSearch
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
    liveRef.current = {
      app,
      chatId,
      currentModel,
      fileUploadHandler,
      serverFiles,
      info,
      t,
      i18n,
      onAttachSearch,
      ifinderProfile:
        scopeIntegrations?.find(integration => integration?.id === IFINDER_INTEGRATION)?.current ??
        null
    };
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

  const attachSearch = useCallback(async ({ ref, name }) => {
    const live = liveRef.current;
    const search = chatSearchOf({ ref, name }, live.ifinderProfile);
    live.onAttachSearch(search);
    return { id: 'chat-search', ref, name: search.name || name };
  }, []);

  const searches = typeof onAttachSearch === 'function';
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
