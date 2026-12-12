// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * What a log line may say about a failed call to another system: its HTTP
 * status, its code and its kind. Never the message: a message can name what
 * was asked for ("Document not found: <id>", "No download link found for
 * document: <id>") or, from older paths, the request URL with its query.
 *
 * @module utils/errorFacts
 */

/**
 * The loggable facts of an error.
 *
 * @param {unknown} error - Whatever was thrown.
 * @returns {{status?: number, code?: string, errorType: string}} the status when
 *   it is an integer, the code when it is a string, and the error's name
 *   (`Error` when it has none)
 *
 * @example
 * logger.error('Integration content failed', { component: 'files', ...errorFacts(error) });
 * // { component: 'files', status: 500, errorType: 'Error' }
 */
export function errorFacts(error) {
  return {
    ...(Number.isInteger(error?.status) ? { status: error.status } : {}),
    ...(typeof error?.code === 'string' ? { code: error.code } : {}),
    errorType: typeof error?.name === 'string' ? error.name : 'Error'
  };
}
