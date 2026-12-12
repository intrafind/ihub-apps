// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useCallback, useRef } from 'react';
import useAppChat from '../../chat/hooks/useAppChat';
import useStoredChatHydration from '../../chat/hooks/useStoredChatHydration';
import { useEmbeddedHost, applyHostContextFlags } from '../contexts/EmbeddedHostContext';
import { usePlatformConfig } from '../../../shared/contexts/PlatformConfigContext';
import { preUploadAvailable, resolveUploadMode } from '../../chat/utils/chatFileUpload';
import {
  buildHostItems,
  buildImageDataFromMailAttachments,
  buildFileDataFromMailAttachments,
  collectAttachmentsForSend
} from '../utilities/buildChatApiMessages';
import { keepsOriginals, omitRepeatedOriginals } from '../utilities/hostItemFiles';
import { fetchCurrentMailEml } from '../utilities/outlookMailContext';

/**
 * Combines manual upload data with email attachment data.
 * Both manual uploads and email attachments should be included together.
 *
 * @param {Object|Array|null} manualData - Data from manual file upload (single object)
 * @param {Array|null} mailData - Data from email attachments (array)
 * @returns {Object|Array|null} Combined data (single object or array)
 */
function combineUploadData(manualData, mailData) {
  // If both are present, combine them into an array
  if (manualData && mailData) {
    // Ensure manualData is in array format for combination
    const manualArray = Array.isArray(manualData) ? manualData : [manualData];
    return [...manualArray, ...mailData];
  }

  // If only manual data exists, return it as-is
  if (manualData) {
    return manualData;
  }

  // If only mail data exists, return it
  if (mailData) {
    return mailData;
  }

  // Neither exists
  return null;
}

/**
 * Wraps useAppChat with Outlook-specific message enrichment.
 *
 * Intercepts sendMessage to:
 * 1. Read the current Outlook mail context (body + attachments)
 * 2. Send the item (email, page, meeting) as apiMessage.hostContext — or, when the
 *    chat stores its files on the server, as chat files in apiMessage.fileData
 *    (`origin: 'email' | 'meeting' | 'page'`), so it outlives the turn
 * 3. Combine manual uploads with mail attachment images in apiMessage.imageData
 * 4. Combine manual uploads with mail attachment documents in apiMessage.fileData
 *
 * The displayMessage is left unchanged (shows what the user typed in the UI,
 * without the email body). Only the apiMessage sent to the server carries
 * the host context.
 *
 * The chat is stored server-side like one started in the web app: the request
 * carries only the new message, a kept chat shows up in the history, and a
 * stored chat opened in the pane is hydrated from the store (see
 * useStoredChatHydration).
 *
 * @param {Object} options
 * @param {string} options.appId - App ID
 * @param {string} options.chatId - Chat session ID
 * @param {Function} [options.onMessageComplete] - Forwarded to useAppChat
 * @param {Function} [options.onMessageAccepted] - Forwarded to useAppChat: called with the
 *   chat id once the server has the turn, i.e. once the chat is in the store
 * @param {boolean} [options.ephemeral=false] - Whether a chat this adapter starts is a
 *   temporary one (not kept in the history)
 * @param {boolean} [options.isFreshChat=false] - Whether the pane minted this chat and has
 *   not sent anything in it yet, so there is nothing stored to fetch
 * @param {Object} [options.fileUploadConfig] - The app's `upload.fileUpload` block; carries the
 *   Word review options (tracked changes, comments) for mail attachments
 * @param {Object} [options.app] - The app; its `uploads.storageMode` overrides the platform's
 * @param {Function} [options.onSendRefused] - Forwarded to useAppChat: the server asked for the
 *   AI-use notice and the user closed the dialog; called with the message that was not sent
 * @param {boolean} [options.toolApprovals=false] - Forwarded to useAppChat: the surface draws
 *   tool approval cards and answers them with `submitToolApproval`. Without it the server
 *   refuses every tool call that needs approval (APPROVAL_REQUIRED_NO_USER).
 * @returns {Object} useAppChat's result with the enriched `sendMessage`, plus
 *   `storedChatSettings` and `storedChatVariables` — the settings and the app
 *   variables a reopened chat was last answered with.
 */
function useOfficeChatAdapter({
  appId,
  chatId,
  onMessageComplete,
  onMessageAccepted,
  ephemeral = false,
  isFreshChat = false,
  fileUploadConfig,
  app,
  onSendRefused,
  toolApprovals = false
}) {
  const chat = useAppChat({
    appId,
    chatId,
    onMessageComplete,
    onMessageAccepted,
    ephemeral,
    onSendRefused,
    toolApprovals,
    // The add-in and the extension are installed apart from the server and keep the
    // app chat POST, whose contract does not change (#3777).
    messagesRoute: false
  });
  const { chatSettings: storedChatSettings, chatVariables: storedChatVariables } =
    useStoredChatHydration({ chat, chatId, isFreshChat });
  const host = useEmbeddedHost();
  const { platformConfig } = usePlatformConfig() ?? {};
  const uploads = platformConfig?.uploads;
  // Originals (an email's .eml, an attachment's bytes) this chat has already sent.
  const sentOriginalsRef = useRef({ chatId: null, sent: new Set() });

  const sendMessage = useCallback(
    async ({ displayMessage, apiMessage, params, sendChatHistory, messageMetadata }) => {
      // The host adapter returns either the current Outlook mail item
      // (in the taskpane) or the active browser tab's text + selection
      // (in the extension's side panel). Both shapes share
      // { bodyText, attachments } so the rest of this function is
      // host-agnostic.
      //
      // `params.hostContextOverride` lets the caller pass a pre-resolved
      // (and user-edited) context — e.g. the `OfficeMailContextBanner` lets
      // users drop individual attachments before send, and forwards the
      // edited snapshot here so we don't double-fetch the email and so the
      // user's removals are honored.
      let ctx = params?.hostContextOverride || null;
      if (!ctx) {
        ctx = { available: false, bodyText: null, attachments: [] };
        try {
          ctx = await host.readMessageContext();
        } catch {
          // Context unavailable (compose mode without a selected item,
          // chrome:// page, etc.) — proceed without it.
        }
      }

      // Apply the user's per-message opt-out flags from the chat input's
      // `+` menu. `applyHostContextFlags` clears `bodyText` / `attachments`
      // for every toggle the host adapter declared whose flag is `false`.
      // No-op when the host has no toggles or the user hasn't touched any.
      ctx = applyHostContextFlags(ctx, host.contextToggles, params?.hostContextFlags);

      // Pinned emails ride alongside the current item: either the user
      // clicked "Pin this email" on a previously-open message, or they
      // Ctrl-selected multiple emails and bulk-pulled them via the
      // Mailbox 1.15+ multi-select API. Both paths feed the same shape.
      // Calendar (appointment) items don't have a pin-emails flow today
      // so this list will be empty when itemKind === 'appointment'.
      const pinnedEmails = Array.isArray(params?.pinnedEmails) ? params.pinnedEmails : [];

      // The host item goes to the server as structured `hostContext`; the
      // server renders it — with the attachments below — as tagged blocks
      // around the typed text (<content type="email" origin="open">, or
      // type="page" in the extension, type="meeting" on a calendar item). `content` stays
      // exactly what the user typed. Calendar items have no pin flow.
      const isAppointment = ctx?.itemKind === 'appointment';
      const pinnedForSend = isAppointment ? [] : pinnedEmails;

      // A chat that stores its files keeps the host item with the chat: as files
      // the email, meeting or page is listed in the Files drawer, obeys quotas and
      // retention, and is still there on the next turn, after a reload and on
      // another device. Otherwise it travels as `hostContext` with this message only.
      const storage = preUploadAvailable({ uploads, chatId })
        ? {
            mode: resolveUploadMode(uploads, app),
            ...(Number.isFinite(uploads?.quotas?.maxFileBytes)
              ? { maxFileBytes: uploads.quotas.maxFileBytes }
              : {})
          }
        : null;
      if (sentOriginalsRef.current.chatId !== chatId) {
        sentOriginalsRef.current = { chatId, sent: new Set() };
      }

      // The open email as Outlook's own RFC 5322 message, when the mode keeps
      // originals and there is a body to keep (a body the user excluded stays out).
      const isMail = !isAppointment && ctx?.itemKind !== 'page' && ctx?.available !== false;
      const emlBase64 =
        storage && keepsOriginals(storage) && isMail && ctx?.bodyText
          ? await fetchCurrentMailEml(
              ctx.itemId ?? null,
              (ctx.attachments ?? []).map(a => a?.id)
            ).catch(() => null)
          : null;

      // The server renders either form as tagged blocks around the typed text
      // (<content type="email" origin="open">, or type="page" in the extension,
      // type="meeting" on a calendar item). `content` stays exactly what the user
      // typed. Calendar items have no pin flow.
      const { hostContext, fileData: hostItemFiles } = buildHostItems({
        item: ctx,
        currentItemId: ctx?.itemId ?? null,
        pinned: pinnedForSend,
        storage,
        emlBase64
      });

      // Combine manual uploads with attachments harvested from the host
      // (email attachments in Outlook, none today in the extension; this
      // path stays untouched because attachments is just an empty array).
      // Pinned emails' attachments are now included too — previously they
      // were stored when the user clicked "Add this email" but never
      // forwarded to the model. See issue #1467.
      const mergedAttachments = isAppointment
        ? []
        : collectAttachmentsForSend(ctx.attachments, pinnedEmails, ctx.itemId ?? null);
      const hostImageData = await buildImageDataFromMailAttachments(mergedAttachments);
      const hostAttachmentFiles = await buildFileDataFromMailAttachments(
        mergedAttachments,
        fileUploadConfig,
        storage
      );
      const hostFileData = omitRepeatedOriginals(
        [...(hostItemFiles ?? []), ...(hostAttachmentFiles ?? [])],
        sentOriginalsRef.current.sent
      );

      const combinedImageData = combineUploadData(apiMessage.imageData, hostImageData);
      const combinedFileData = combineUploadData(
        apiMessage.fileData,
        hostFileData.length ? hostFileData : null
      );

      // hostContextFlags + pinnedEmails are client-only signals — strip
      // them before forwarding so they don't show up in the outgoing
      // chat-completion request body. `hostContext` carries the pinned
      // emails into the prompt instead.

      const {
        hostContextFlags: _hostContextFlags,
        hostContextOverride: _hostContextOverride,
        pinnedEmails: _pinnedEmails,
        ...paramsForServer
      } = params || {};

      chat.sendMessage({
        displayMessage,
        apiMessage: {
          ...apiMessage,
          hostContext,
          imageData: combinedImageData,
          fileData: combinedFileData
        },
        params: paramsForServer,
        sendChatHistory,
        messageMetadata
      });
    },
    [chat, chatId, host, fileUploadConfig, uploads, app]
  );

  return { ...chat, sendMessage, storedChatSettings, storedChatVariables };
}

export default useOfficeChatAdapter;
