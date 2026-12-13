// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useEffect, useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import Button from '../../../shared/components/Button';

/**
 * The small panel thumbs down opens: "What went wrong?", an optional comment,
 * Send and Cancel.
 *
 * A non-modal `role="dialog"` named by its heading, anchored to the thumb
 * (the caller positions it with `usePopoverPanel`, which also closes it on
 * Escape or a press outside and returns the focus to the thumb). Opening it
 * moves the focus to the comment field. Send records the rating; Cancel,
 * Escape and a press outside record nothing.
 *
 * A failed send keeps the panel open and shows the reason under the comment
 * field, which it describes. The caller says it through the page's one live
 * region (`useAnnounce()`), like `MessageFeedbackDialog`.
 *
 * @param {Object} props
 * @param {Object} props.panelProps - `usePopoverPanel()` of the thumb
 * @param {(comment: string) => void} props.onSend - Records thumbs down with the comment
 * @param {() => void} props.onCancel - Closes without a record
 * @param {boolean} [props.sending=false] - The feedback is being sent
 * @param {string|null} [props.error=null] - Why the last send failed
 * @returns {JSX.Element}
 */
export default function FeedbackPopover({
  panelProps,
  onSend,
  onCancel,
  sending = false,
  error = null
}) {
  const { t } = useTranslation();
  const baseId = useId();
  const headingId = `${baseId}-heading`;
  const commentId = `${baseId}-comment`;
  const errorId = `${baseId}-error`;
  const [comment, setComment] = useState('');
  const commentRef = useRef(null);

  useEffect(() => {
    commentRef.current?.focus();
  }, []);

  const submit = event => {
    event.preventDefault();
    if (sending) return;
    onSend(comment.trim());
  };

  return (
    <div
      ref={panelProps.panelRef}
      id={panelProps.panelId}
      role="dialog"
      aria-labelledby={headingId}
      style={panelProps.panelStyle}
      data-testid="feedback-popover"
      className={`absolute ${panelProps.side === 'bottom' ? 'top-full mt-2' : 'bottom-full mb-2'} start-0 z-30 w-72 max-w-[calc(100vw-2rem)] overflow-y-auto rounded-card border border-line bg-surface-raised p-3 text-start text-fg shadow-lg`}
    >
      <form onSubmit={submit} aria-busy={sending || undefined}>
        <h2 id={headingId} className="mb-2 text-sm font-semibold text-fg">
          {t('feedback.whatWentWrong', 'What went wrong?')}
        </h2>
        <label htmlFor={commentId} className="sr-only">
          {t('feedback.commentOptional', 'Optional comment')}
        </label>
        <textarea
          id={commentId}
          ref={commentRef}
          value={comment}
          onChange={event => setComment(event.target.value)}
          readOnly={sending}
          rows={3}
          aria-describedby={error ? errorId : undefined}
          placeholder={t('feedback.commentOptional', 'Optional comment')}
          className="mb-2 w-full rounded-control border border-line-control bg-surface p-2 text-sm text-fg placeholder-fg-placeholder focus:border-focus focus:outline-hidden focus:ring-2 focus:ring-focus"
        />
        {error && (
          <p
            id={errorId}
            data-testid="feedback-popover-error"
            className="mb-2 rounded-control bg-danger-subtle px-2 py-1.5 text-xs text-danger"
          >
            {error}
          </p>
        )}
        <div className="flex justify-end gap-2">
          <Button variant="secondary" size="sm" onClick={onCancel} disabled={sending}>
            {t('feedback.cancel', 'Cancel')}
          </Button>
          <Button type="submit" size="sm" loading={sending}>
            {t('feedback.send', 'Send')}
          </Button>
        </div>
      </form>
    </div>
  );
}
