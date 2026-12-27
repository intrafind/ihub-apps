// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/** Where an export of chats can stand (**Admin → Governance**, `docs/chat-export.md`). */
export const CHAT_EXPORT_STATUSES = Object.freeze(['queued', 'running', 'done', 'failed']);

/** Whether an export is still being written. */
export const isActiveChatExport = status => status === 'queued' || status === 'running';

/** Why an export failed: what the page has a sentence for. */
export const CHAT_EXPORT_FAILURES = Object.freeze([
  /** Too little free disk space. */
  'EXPORT_NO_SPACE',
  /** The person who started it is no member of Governance any more. */
  'EXPORT_RIGHT_LOST',
  /** Anything else. */
  'EXPORT_FAILED'
]);
