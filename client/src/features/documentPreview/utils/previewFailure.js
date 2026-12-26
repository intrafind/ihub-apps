// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Why a document's preview could not be shown, read from the failed content
 * request (`GET /api/integrations/:integration/files/:id/content`).
 *
 * @module features/documentPreview/utils/previewFailure
 */

/** The i18n keys of the reasons (picked, so the i18n test checks them). */
export const PREVIEW_FAILURE_KEYS = Object.freeze({
  tooLarge: 'documentPreview.unavailable.tooLarge',
  unsupported: 'documentPreview.unavailable.unsupported',
  noAccess: 'documentPreview.unavailable.noAccess',
  notFound: 'documentPreview.unavailable.notFound',
  temporary: 'documentPreview.unavailable.temporary',
  failed: 'documentPreview.unavailable.failed'
});

const REASON_BY_STATUS = Object.freeze({
  401: 'noAccess',
  403: 'noAccess',
  404: 'notFound',
  408: 'temporary',
  413: 'tooLarge',
  415: 'unsupported',
  429: 'temporary',
  502: 'temporary',
  503: 'temporary',
  504: 'temporary'
});

/**
 * The reason of a failed content request. A request that got no answer (the
 * network, a timeout) is temporary; a status that says nothing more, such as
 * the 500 of a failed conversion, is `failed`.
 *
 * @param {Error & {response?: {status?: number}}} error
 * @returns {keyof typeof PREVIEW_FAILURE_KEYS}
 */
export function previewFailureOf(error) {
  const status = (error?.response || error?.originalError?.response)?.status;
  if (!status) return 'temporary';
  return REASON_BY_STATUS[status] || 'failed';
}

/** Whether trying again can help: not for a reason that stays the same. */
export function canRetryPreview(reason) {
  return reason === 'temporary' || reason === 'failed';
}
