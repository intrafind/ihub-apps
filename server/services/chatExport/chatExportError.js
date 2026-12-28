// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/** Why an export ended early: `code` is one of `CHAT_EXPORT_FAILURES`, or `EXPORT_GONE`. */
export class ChatExportError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'ChatExportError';
    this.code = code;
  }
}
