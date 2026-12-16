// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import Icon from '../../../shared/components/Icon';
import { formatFileSize } from '../utils/cloudFileProcessing';
import { canSaveExtractedAudio, saveExtractedAudio } from '../utils/extractedAudio';
import {
  canDownloadFile,
  canDownloadText,
  contentLineOf,
  downloadableFile,
  saveAttachmentFile,
  saveAttachmentText
} from '../utils/attachmentContent';
import { recognitionOf, recognitionTitle } from '../utils/textRecognition';
import { answerOriginLabel, answerOriginOf } from '../utils/answerOrigin';

// Auto-collapse the list by default once it reaches this many files. Below the
// threshold the list stays fully expanded with no collapse chrome — a 1-3 file
// list is comfortable to show and the layout pain (chat input pushed off-screen)
// only starts around 4+ rows. Mirrors the override pattern in OfficeContextStrip
// (issue #1467), one row higher because rows here are ~40px on a taller surface.
const AUTO_COLLAPSE_THRESHOLD = 4;

/**
 * Why the server could not recognize the text of an image (#3986). Such an image holds no text
 * the model could read, so unlike other files it is not sent with the message.
 */
function recognitionErrorText(code, t) {
  switch (code) {
    case 'OCR_UNAVAILABLE':
      return t(
        'attachedFiles.errors.recognition.unavailable',
        'Text recognition is not available right now; this image is not sent'
      );
    case 'OCR_FAILED':
      return t(
        'attachedFiles.errors.recognition.failed',
        'The text of this image could not be recognized; it is not sent. Please try again later'
      );
    case 'OCR_NO_TEXT':
      return t(
        'attachedFiles.errors.recognition.noText',
        'No text was found in this image; it is not sent'
      );
    default:
      return t(
        'attachedFiles.errors.recognition.notSaved',
        'Could not be saved to the chat, so its text was not recognized; this image is not sent'
      );
  }
}

/**
 * Why a file could not be saved to the chat. It is still sent with the
 * message, so this is a hint, not a stop — except for an image whose text the
 * server was to recognize, which has nothing else to send.
 */
function uploadErrorText(code, t, file) {
  if (file?.recognizeOnUpload === true) return recognitionErrorText(code, t);
  switch (code) {
    case 'OCR_UNAVAILABLE':
      return t(
        'attachedFiles.errors.ocrUnavailable',
        'Text recognition is not available right now; the file is sent with the message only'
      );
    case 'OCR_FAILED':
      return t(
        'attachedFiles.errors.ocrFailed',
        'The text of the scanned pages could not be recognized; the file is sent with the message only'
      );
    case 'OCR_NO_TEXT':
      return t(
        'attachedFiles.errors.ocrNoText',
        'No text was found on the scanned pages; the file is sent with the message only'
      );
    case 'QUOTA_CHAT_FILES':
    case 'QUOTA_CHAT_BYTES':
      return t(
        'attachedFiles.errors.chatQuota',
        'This chat has no room for more saved files; the file is sent with the message only'
      );
    case 'QUOTA_USER_BYTES':
    case 'QUOTA_SERVER_BYTES':
      return t(
        'attachedFiles.errors.storageQuota',
        'Your file storage is full; the file is sent with the message only'
      );
    case 'QUOTA_FILE_BYTES':
      return t(
        'attachedFiles.errors.fileTooLarge',
        'Too large to save; the file is sent with the message only'
      );
    case 'PROXY_BODY_LIMIT':
      return t(
        'attachedFiles.errors.proxyBodyLimit',
        'Too large for the connection to $t(product.nameShort), so it was not saved to the chat; the file is sent with the message only'
      );
    case 'UNSUPPORTED_TYPE':
      return t(
        'attachedFiles.errors.unsupportedType',
        'This file type cannot be saved to the chat; the file is sent with the message only'
      );
    case 'NO_TEXT':
    case 'EXTRACTION_FAILED':
      return t(
        'attachedFiles.errors.unreadable',
        'The server could not read this file, so it was not saved to the chat; the file is sent with the message only'
      );
    case 'SCAN_REJECTED':
      return t(
        'attachedFiles.errors.scanRejected',
        'Rejected by the security scan, so it was not saved to the chat; the file is sent with the message only'
      );
    default:
      return t(
        'attachedFiles.errors.notSaved',
        'Could not be saved to the chat; the file is sent with the message only'
      );
  }
}

/**
 * Standalone component that displays a list of attached files
 * with source icon, file type icon, name, size, what the assistant gets from it
 * (the text read from a document, the page images of a scan, the size an image is
 * sent in) and remove buttons. Audio that was extracted from a video also gets a
 * button to save it as a .wav file, and a file that came from a cloud storage or
 * an integration gets buttons to download the original and, for a document, the
 * extracted text (a local file is the user's own already).
 * Always visible when files are attached, independent of uploader state.
 *
 * To keep the chat input reachable, the list:
 *   - auto-collapses to a one-line summary header at >= AUTO_COLLAPSE_THRESHOLD
 *     files (the user can expand/collapse manually via the chevron), and
 *   - caps the expanded row list with a max-height + scroll so even a manually
 *     expanded list can never push the textarea/send button off-screen.
 */
export default function AttachedFilesList({
  files,
  onRemoveFile,
  onRemoveAll,
  disabled = false,
  defaultCollapseThreshold = AUTO_COLLAPSE_THRESHOLD
}) {
  const { t, i18n } = useTranslation();

  const fileCount = files?.length || 0;
  const shouldDefaultCollapse = fileCount >= defaultCollapseThreshold;
  const [overrideExpanded, setOverrideExpanded] = useState(/** @type {boolean|null} */ (null));
  // A download that failed (the server no longer has the original, or could not be reached)
  const [downloadNotice, setDownloadNotice] = useState(/** @type {string|null} */ (null));

  // Reset the user's expand/collapse override when the number of files changes,
  // so the auto-collapse default re-applies when a 4th file lands (collapses) and
  // re-expands once removals bring the count back under the threshold. Tracked via
  // a ref so we don't bounce through a useEffect just to clear state on re-render.
  const prevCountRef = useRef(fileCount);
  if (prevCountRef.current !== fileCount) {
    prevCountRef.current = fileCount;
    if (overrideExpanded !== null) setOverrideExpanded(null);
  }

  if (!files || files.length === 0) {
    return null;
  }

  // The collapse toggle only matters when there's something to hide, so we gate
  // the header on the threshold. Below it the list always renders expanded.
  const showHeader = files.length >= defaultCollapseThreshold;
  const expanded = overrideExpanded === null ? !shouldDefaultCollapse : overrideExpanded;

  /**
   * Get source icon name based on file source
   */
  const getSourceIcon = file => {
    const source = file.source || 'local';
    if (source === 'local') return 'hard-drive';
    if (source === 'office365') return 'cloud';
    return 'cloud'; // fallback for any other cloud provider
  };

  /**
   * Get file type icon name based on file type
   */
  const getFileTypeIcon = file => {
    const type = file.type;
    if (type === 'image') return 'camera';
    if (type === 'audio') return 'microphone';
    if (type === 'document') return 'document-text';
    return 'paper-clip'; // fallback
  };

  /**
   * Get source label for accessibility
   */
  const getSourceLabel = file => {
    const source = file.source || 'local';
    if (source === 'local') return t('attachedFiles.sourceLocal', 'Local file');
    return t('attachedFiles.sourceCloud', 'Cloud file');
  };

  const download = async (task, file) => {
    setDownloadNotice(null);
    try {
      if (!(await task(file))) throw new Error('save');
    } catch (error) {
      setDownloadNotice(
        error?.status === 410 || error?.code === 'ORIGINAL_DISCARDED'
          ? t(
              'attachedFiles.downloadDiscarded',
              'The original file is no longer stored; only its text is kept.'
            )
          : t('attachedFiles.downloadFailed', 'The download failed. Please try again.')
      );
    }
  };

  // Build the always-visible summary line for the collapsed header. Total size
  // sums only resolved (non-loading) files; loading files get a separate hint.
  const loadingCount = files.filter(file => file.loading).length;
  const totalSize = files.reduce(
    (sum, file) => (file.loading ? sum : sum + (Number(file.fileSize) || 0)),
    0
  );
  let summaryLine = t('attachedFiles.summary', '{{count}} files · {{size}}', {
    count: files.length,
    size: formatFileSize(totalSize)
  });
  if (loadingCount > 0) {
    summaryLine += ` · ${t('attachedFiles.loadingCount', '{{count}} loading…', {
      count: loadingCount
    })}`;
  }

  return (
    <div className="mt-2 mb-4 border border-gray-300 dark:border-gray-600 rounded-lg bg-white dark:bg-gray-800 shadow-xs">
      {/* Collapsible header — only when the list is long enough to threaten the layout */}
      {showHeader && (
        <div className="flex items-center gap-2 px-3 py-2">
          <button
            type="button"
            onClick={() => setOverrideExpanded(!expanded)}
            className="flex-1 flex items-center gap-2 text-left hover:bg-gray-50 dark:hover:bg-gray-700/50 transition-colors rounded-md px-1 py-0.5 -ml-1"
            aria-expanded={expanded}
            aria-controls="attached-files-region"
            aria-label={
              expanded
                ? t('attachedFiles.hideList', 'Hide file list')
                : t('attachedFiles.showList', 'Show file list')
            }
          >
            <Icon
              name="paper-clip"
              size="sm"
              className="shrink-0 text-gray-500 dark:text-gray-400"
            />
            <div className="flex-1 min-w-0">
              <div className="text-sm font-medium text-gray-900 dark:text-gray-100 truncate">
                {t('attachedFiles.title', 'Attachments')}
              </div>
              <div className="text-xs text-gray-500 dark:text-gray-400 truncate" aria-live="polite">
                {summaryLine}
              </div>
            </div>
            <Icon
              name={expanded ? 'chevronUp' : 'chevronDown'}
              size="sm"
              className="shrink-0 text-gray-500"
              aria-hidden
            />
          </button>

          {/* Remove All stays reachable in the header while the list is collapsed */}
          {!expanded && (
            <button
              type="button"
              onClick={onRemoveAll}
              disabled={disabled}
              className="shrink-0 text-xs font-medium text-gray-700 dark:text-gray-300 hover:text-red-600 dark:hover:text-red-400 transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
            >
              {t('attachedFiles.removeAll', 'Remove All')}
            </button>
          )}
        </div>
      )}

      {expanded && (
        <>
          {/* Bounded scroll region — caps the height so the list can never push
              the chat input off-screen. Narrow Outlook task pane (< sm) gets
              ~4 rows (max-h-44); desktop chat gets ~6 rows (max-h-60). */}
          <div
            id="attached-files-region"
            role="list"
            tabIndex={0}
            aria-label={t('attachedFiles.regionLabel', 'Attached files')}
            className={`max-h-44 sm:max-h-60 overflow-y-auto overscroll-contain divide-y divide-gray-200 dark:divide-gray-700${
              showHeader ? ' border-t border-gray-200 dark:border-gray-700' : ''
            }`}
          >
            {files.map((file, index) => (
              <div
                key={index}
                role="listitem"
                className="flex items-center gap-3 px-3 py-2 hover:bg-gray-50 dark:hover:bg-gray-700/50 transition-colors"
              >
                {/* Source icon */}
                <div
                  className="shrink-0 text-gray-500 dark:text-gray-400"
                  title={getSourceLabel(file)}
                >
                  <Icon name={getSourceIcon(file)} size="sm" />
                </div>

                {/* File type icon or loading spinner */}
                <div className="shrink-0 text-gray-600 dark:text-gray-300">
                  {file.loading ? (
                    <svg
                      className="animate-spin h-5 w-5 text-indigo-500"
                      fill="none"
                      viewBox="0 0 24 24"
                    >
                      <circle
                        className="opacity-25"
                        cx="12"
                        cy="12"
                        r="10"
                        stroke="currentColor"
                        strokeWidth="4"
                      />
                      <path
                        className="opacity-75"
                        fill="currentColor"
                        d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z"
                      />
                    </svg>
                  ) : (
                    <Icon name={getFileTypeIcon(file)} size="md" />
                  )}
                </div>

                {/* File name and size */}
                <div className="flex-1 min-w-0">
                  <div className="text-sm font-medium text-gray-900 dark:text-gray-100 truncate">
                    {file.fileName}
                  </div>
                  <div className="text-xs text-gray-500 dark:text-gray-400">
                    {file.loading
                      ? t('attachedFiles.loading', 'Loading document...')
                      : formatFileSize(file.fileSize)}
                    {file.uploadState === 'done' && (
                      <span className="ml-2" data-testid="attached-file-stored">
                        · {t('attachedFiles.stored', 'Saved to this chat')}
                        {file.canUseAsTemplate && (
                          <span className="ml-1">
                            · {t('attachedFiles.templateReady', 'can be used as a template')}
                          </span>
                        )}
                      </span>
                    )}
                    {file.uploadState === 'error' && (
                      <output
                        className="ml-2 text-amber-700 dark:text-amber-400"
                        data-testid="attached-file-upload-error"
                      >
                        · {uploadErrorText(file.uploadError, t, file)}
                      </output>
                    )}
                  </div>
                  {answerOriginOf(file) && (
                    <div
                      className="flex items-center gap-1 text-xs text-gray-600 dark:text-gray-300"
                      data-testid="attached-file-origin"
                    >
                      <Icon
                        name="chat-bubble-left-right"
                        size="xs"
                        className="shrink-0"
                        aria-hidden="true"
                      />
                      <span className="truncate">
                        {answerOriginLabel(answerOriginOf(file), t, i18n?.language)}
                      </span>
                    </div>
                  )}
                  {contentLineOf(file, t) && (
                    <div
                      className="text-xs text-gray-500 dark:text-gray-400"
                      data-testid="attached-file-content"
                      title={recognitionTitle(recognitionOf(file), t)}
                    >
                      {contentLineOf(file, t)}
                    </div>
                  )}
                  {file.uploadState === 'uploading' && (
                    <progress
                      className="mt-1 block h-1.5 w-full overflow-hidden rounded-full accent-indigo-500"
                      max={100}
                      value={Math.round(file.uploadProgress || 0)}
                      aria-label={t('attachedFiles.uploading', 'Uploading {{name}}', {
                        name: file.fileName
                      })}
                    />
                  )}
                </div>

                {/* Save button — only for audio extracted from a video, which the
                    user does not have as a file of its own */}
                {canSaveExtractedAudio(file) && (
                  <button
                    type="button"
                    onClick={() => saveExtractedAudio(file)}
                    className="shrink-0 rounded-sm text-gray-500 dark:text-gray-400 hover:text-indigo-600 dark:hover:text-indigo-400 transition-colors p-1 focus:outline-hidden focus-visible:ring-2 focus-visible:ring-indigo-500"
                    title={t('attachedFiles.saveAudio', 'Save audio')}
                    aria-label={t('attachedFiles.saveAudioNamed', 'Save audio as {{name}}', {
                      name: file.fileName
                    })}
                  >
                    <Icon name="download" size="sm" />
                  </button>
                )}

                {/* Downloads — only for a file from a cloud storage or an integration: a local
                    file is the user's own already. The original is the file as it was handed
                    over; the text is what the assistant reads from it. */}
                {(file.source || 'local') !== 'local' && canDownloadFile(file) && (
                  <button
                    type="button"
                    onClick={() => download(saveAttachmentFile, file)}
                    className="shrink-0 rounded-sm text-gray-500 dark:text-gray-400 hover:text-indigo-600 dark:hover:text-indigo-400 transition-colors p-1 focus:outline-hidden focus-visible:ring-2 focus-visible:ring-indigo-500"
                    title={
                      downloadableFile(file)?.kind === 'sent'
                        ? t('attachedFiles.downloadSent', 'Download the image as sent to the model')
                        : t('attachedFiles.downloadOriginal', 'Download original file')
                    }
                    aria-label={t('attachedFiles.downloadOriginalNamed', 'Download {{name}}', {
                      name: file.fileName
                    })}
                  >
                    <Icon name="download" size="sm" />
                  </button>
                )}
                {(file.source || 'local') !== 'local' && canDownloadText(file) && (
                  <button
                    type="button"
                    onClick={() => download(saveAttachmentText, file)}
                    className="shrink-0 rounded-sm text-gray-500 dark:text-gray-400 hover:text-indigo-600 dark:hover:text-indigo-400 transition-colors p-1 focus:outline-hidden focus-visible:ring-2 focus-visible:ring-indigo-500"
                    title={t('attachedFiles.downloadText', 'Download the extracted text')}
                    aria-label={t(
                      'attachedFiles.downloadTextNamed',
                      'Download the extracted text of {{name}}',
                      { name: file.fileName }
                    )}
                  >
                    <Icon name="document-text" size="sm" />
                  </button>
                )}

                {/* Remove button */}
                <button
                  type="button"
                  onClick={() => onRemoveFile(index)}
                  disabled={disabled || file.loading}
                  className="shrink-0 text-gray-500 hover:text-red-600 dark:hover:text-red-400 transition-colors disabled:opacity-50 disabled:cursor-not-allowed p-1"
                  title={t('attachedFiles.remove', 'Remove file')}
                  aria-label={t('attachedFiles.remove', 'Remove file')}
                >
                  <Icon name="x" size="sm" />
                </button>
              </div>
            ))}
          </div>

          {downloadNotice && (
            <p
              role="alert"
              className="px-3 py-2 text-xs text-amber-700 dark:text-amber-400 border-t border-gray-200 dark:border-gray-700"
              data-testid="attached-file-download-error"
            >
              {downloadNotice}
            </p>
          )}

          {/* Footer with file count and remove all button — stays outside the
              scroll region so it's always visible. */}
          <div className="flex items-center justify-between px-3 py-2 border-t border-gray-200 dark:border-gray-700 bg-gray-50 dark:bg-gray-700/30">
            <div className="text-xs text-gray-600 dark:text-gray-400" aria-live="polite">
              {t('attachedFiles.filesCount', '{{count}} file(s) attached', { count: files.length })}
            </div>
            <button
              type="button"
              onClick={onRemoveAll}
              disabled={disabled}
              className="text-xs text-gray-700 dark:text-gray-300 hover:text-red-600 dark:hover:text-red-400 font-medium transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
            >
              {t('attachedFiles.removeAll', 'Remove All')}
            </button>
          </div>
        </>
      )}
    </div>
  );
}
