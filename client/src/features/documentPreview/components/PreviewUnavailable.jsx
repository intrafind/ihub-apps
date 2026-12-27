// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import Icon from '../../../shared/components/Icon';
import { useAnnounce } from '../../../shared/announce/AnnouncerProvider';
import { PREVIEW_FAILURE_KEYS, canRetryPreview } from '../utils/previewFailure';

const ACTION_CLASS =
  'inline-flex items-center gap-1.5 rounded-md border border-line-control px-3 py-1.5 text-sm font-medium text-fg hover:bg-surface-muted disabled:opacity-60 pointer-coarse:min-h-11';

/** Says a text once through the page's live region. */
function useAnnounceOnce(text) {
  const announce = useAnnounce();
  useEffect(() => {
    announce(text);
  }, [announce, text]);
}

/**
 * Shown when a document has neither a PDF preview nor a text: the reason, and
 * only the actions that can work. "Try again" is offered for a reason that can
 * pass, "Open original" for a source with a web address, "Download" unless the
 * document is gone or the user may not open it.
 *
 * @param {Object} props
 * @param {string} props.reason - A key of `PREVIEW_FAILURE_KEYS`.
 * @param {() => void} props.onRetry
 * @param {(() => void)|null} [props.onOpen] - Absent: the source has no address to open.
 * @param {() => void} props.onDownload
 * @param {boolean} [props.downloading=false]
 */
export function PreviewUnavailable({
  reason,
  onRetry,
  onOpen = null,
  onDownload,
  downloading = false
}) {
  const { t } = useTranslation();
  const heading = t('documentPreview.unavailable.title');
  const text = t(PREVIEW_FAILURE_KEYS[reason]);
  useAnnounceOnce(`${heading}. ${text}`);
  return (
    <div className="flex flex-1 items-start justify-center p-6" data-testid="preview-unavailable">
      <div className="w-full max-w-md rounded-lg border border-line bg-surface p-5">
        <p className="flex items-center gap-2 font-semibold text-fg">
          <Icon name="document-text" size="md" aria-hidden="true" className="shrink-0" />
          {heading}
        </p>
        <p className="mt-1 text-sm text-fg-secondary">{text}</p>
        <div className="mt-4 flex flex-wrap gap-2">
          {canRetryPreview(reason) && (
            <button type="button" className={ACTION_CLASS} onClick={onRetry}>
              <Icon name="refresh" size="sm" aria-hidden="true" />
              {t('documentPreview.unavailable.retry')}
            </button>
          )}
          {onOpen && (
            <button type="button" className={ACTION_CLASS} onClick={onOpen}>
              <Icon name="external-link" size="sm" aria-hidden="true" />
              {t('documentPreview.unavailable.openOriginal')}
            </button>
          )}
          {reason !== 'notFound' && reason !== 'noAccess' && (
            <button
              type="button"
              className={ACTION_CLASS}
              onClick={onDownload}
              disabled={downloading}
            >
              <Icon name="download" size="sm" aria-hidden="true" />
              {t('sources.download')}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

/**
 * The line above a text that stands in for a PDF that could not be made: why,
 * and "Try again" when that can help.
 *
 * @param {Object} props
 * @param {string} props.reason - A key of `PREVIEW_FAILURE_KEYS`.
 * @param {() => void} props.onRetry
 */
export function TextInsteadOfPreview({ reason, onRetry }) {
  const { t } = useTranslation();
  const text = `${t(PREVIEW_FAILURE_KEYS[reason])} ${t('documentPreview.unavailable.showingText')}`;
  useAnnounceOnce(text);
  return (
    <div
      className="flex flex-none flex-wrap items-center gap-x-3 gap-y-1 border-b border-line bg-surface-muted px-4 py-2 text-sm text-fg-secondary"
      data-testid="preview-text-instead"
    >
      <span className="min-w-0 flex-1 basis-60">{text}</span>
      {canRetryPreview(reason) && (
        <button
          type="button"
          className="shrink-0 font-medium text-fg underline pointer-coarse:min-h-11"
          onClick={onRetry}
        >
          {t('documentPreview.unavailable.retry')}
        </button>
      )}
    </div>
  );
}
