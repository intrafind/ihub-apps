// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Why a document could not be translated. `code` is stable; `message` says
 * what the person can do. Never holds text of the document.
 */
export class TranslationError extends Error {
  /**
   * @param {string} code
   * @param {string} message
   * @param {{ cause?: Error }} [options]
   */
  constructor(code, message, options) {
    super(message, options);
    this.name = 'TranslationError';
    this.code = code;
  }
}
