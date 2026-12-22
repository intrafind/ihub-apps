// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { uploadErrorCode } from '../../chat/utils/chatFileUpload';
import { projectErrorMessage } from '../../projects/utils/projectErrors';

/** The text of a code of the task's file endpoint, or null for one it does not send. */
function knownErrorText(code, t) {
  switch (code) {
    case 'QUOTA_FILE_BYTES':
      return t('scheduledTasks.files.errors.fileTooLarge', 'The file is too large.');
    case 'QUOTA_CHAT_FILES':
    case 'QUOTA_CHAT_BYTES':
      return t(
        'scheduledTasks.files.errors.taskQuota',
        'This task has reached its limit for attached files. Remove one first.'
      );
    case 'QUOTA_USER_BYTES':
    case 'QUOTA_SERVER_BYTES':
      return t('scheduledTasks.files.errors.storageFull', 'The file storage is full.');
    case 'UNSUPPORTED_TYPE':
      return t('scheduledTasks.files.errors.unsupported', 'This file type is not supported.');
    case 'NO_TEXT':
      return t('scheduledTasks.files.errors.noText', 'The file contains no readable text.');
    case 'SCAN_REJECTED':
      return t(
        'scheduledTasks.files.errors.rejected',
        'The file was rejected by the security scan.'
      );
    case 'UPLOADS_DISABLED':
      return t('scheduledTasks.files.errors.disabled', 'File uploads are switched off.');
    case 'BINARY_UPLOAD_NOT_ALLOWED':
      return t(
        'scheduledTasks.files.errors.textOnly',
        'This installation stores only text: files are read in the browser first.'
      );
    case 'SOURCE_FORBIDDEN':
      return t(
        'scheduledTasks.files.errors.sourceForbidden',
        'You have no access to this source, or your account is not connected to it.'
      );
    case 'PAGE_NOT_ACCESSIBLE':
      return t(
        'scheduledTasks.files.errors.pageNotAccessible',
        'Not every user of the task may open this iHub page.'
      );
    case 'SOURCE_GONE':
      return t('scheduledTasks.files.errors.sourceGone', 'The source was not found.');
    case 'SOURCE_UNAVAILABLE':
      return t(
        'scheduledTasks.files.errors.sourceUnavailable',
        'This kind of source is not available right now.'
      );
    case 'SOURCE_INVALID':
      return t('scheduledTasks.files.errors.sourceInvalid', 'This source cannot be used here.');
    case 'SOURCE_FAILED':
      return t(
        'scheduledTasks.files.errors.sourceFailed',
        'The source could not be read. Try again in a moment.'
      );
    default:
      return null;
  }
}

/**
 * Why a source could not be added to a scheduled task, in words.
 *
 * @param {string} code - Server error code (`QUOTA_*`, `SOURCE_*`, `UNSUPPORTED_TYPE`, …).
 * @param {Function} t
 * @returns {string}
 */
export function taskFileErrorText(code, t) {
  return (
    knownErrorText(code, t) ||
    t('scheduledTasks.files.errors.failed', 'The file could not be attached.')
  );
}

/**
 * The text of a failed call of the source dialog: the task's file endpoint, or
 * one of the pickers of the projects API.
 *
 * @param {Error} error
 * @param {Function} t
 * @returns {string}
 */
export function sourceErrorMessage(error, t) {
  return knownErrorText(uploadErrorCode(error), t) || projectErrorMessage(error, t);
}
