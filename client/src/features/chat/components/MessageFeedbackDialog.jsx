// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useEffect, useId, useRef } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import Modal from '../../../shared/components/Modal';
import Button from '../../../shared/components/Button';
import StarRating from '../../../shared/components/StarRating';
import Icon from '../../../shared/components/Icon';
import { useAnnounce } from '../../../shared/announce/AnnouncerProvider';
import { usePortalContainer } from '../../../shared/contexts/PortalContainerContext';

/**
 * The dialog that asks for a comment after a user rated an answer.
 *
 * Presentation only: the parent (`ChatMessage`) owns the rating, the comment
 * and the submission. Built on the shared `Modal`, so it is a named
 * `role="dialog"` with `aria-modal`, the focus moves into the comment field
 * and returns to the star that opened it, Tab stays inside, and Escape closes
 * it (after a "Discard changes?" question once a comment was typed). A failed
 * submission shows as an inline message next to the comment field (which it
 * describes), not a browser alert. The error is said through the page's one
 * live region (`useAnnounce()`), not a region of its own
 * (tests/unit/client/live-region-ratchet.test.jsx); the thank-you note takes
 * the focus, so it is read out as well.
 *
 * Rendered through a portal to `<body>`, so it is not part of the chat's live
 * region and no transformed ancestor clips its fixed backdrop.
 *
 * @param {Object} props
 * @param {boolean} props.isOpen - Whether the dialog is shown.
 * @param {number} props.rating - The rating (0–5, half stars allowed).
 * @param {(rating: number) => void} props.onRatingChange - Changes the rating.
 * @param {string} props.comment - The comment typed so far.
 * @param {(comment: string) => void} props.onCommentChange - Changes the comment.
 * @param {boolean} props.submitting - The feedback is being sent.
 * @param {boolean} props.submitted - The feedback was sent; shows the thank-you note.
 * @param {string|null} props.error - Why sending failed, shown inline; null when it did not.
 * @param {(event: import('react').FormEvent) => void} props.onSubmit - Sends the feedback.
 * @param {() => void} props.onClose - Closes the dialog without sending.
 * @returns {JSX.Element|null}
 */
export default function MessageFeedbackDialog({
  isOpen,
  rating,
  onRatingChange,
  comment,
  onCommentChange,
  submitting,
  submitted,
  error,
  onSubmit,
  onClose
}) {
  const portalContainer = usePortalContainer();
  const { t } = useTranslation();
  const baseId = useId();
  const titleId = `${baseId}-title`;
  const errorId = `${baseId}-error`;
  const commentRef = useRef(null);
  const announce = useAnnounce();

  useEffect(() => {
    if (isOpen && error) announce(error);
  }, [isOpen, error, announce]);

  // The form, which held the focus, is gone once the feedback is sent: the
  // focus moves to the thank-you note (read out as it takes the focus) until
  // the dialog closes and returns the focus to the star.
  const thankYouRef = useRef(null);
  useEffect(() => {
    if (isOpen && submitted) thankYouRef.current?.focus();
  }, [isOpen, submitted]);

  if (!isOpen || typeof document === 'undefined') return null;

  return createPortal(
    <Modal
      isOpen
      onClose={submitting ? () => {} : onClose}
      labelledBy={titleId}
      maxWidthClassName="max-w-md"
      surfaceClassName="bg-surface"
      initialFocusRef={submitted ? undefined : commentRef}
      isDirty={!submitted && !submitting && comment.trim() !== ''}
      dirtyTitle={t('feedback.ratingHeading', 'Rate this response')}
    >
      {({ requestClose }) => (
        <div className="p-6 text-fg">
          <h2 id={titleId} className="text-lg font-medium mb-4">
            {t('feedback.ratingHeading', 'Rate this response')}
          </h2>

          <div className="flex items-center justify-center mb-4">
            <StarRating
              rating={rating}
              onRatingChange={onRatingChange}
              allowHalfStars={true}
              size="w-8 h-8"
              showTooltip={true}
              readonly={submitted}
            />
          </div>

          {submitted ? (
            <div
              ref={thankYouRef}
              tabIndex={-1}
              className="text-center py-4 focus:outline-hidden"
              data-testid="feedback-thank-you"
            >
              <Icon name="check-circle" size="2xl" className="text-success mx-auto mb-2" />
              <p>{t('feedback.thankYou', 'Thank you for your feedback!')}</p>
            </div>
          ) : (
            <form onSubmit={onSubmit} aria-busy={submitting || undefined}>
              <label htmlFor={`${baseId}-comment`} className="sr-only">
                {t('feedback.commentLabel', 'Comment')}
              </label>
              <textarea
                id={`${baseId}-comment`}
                ref={commentRef}
                value={comment}
                onChange={event => onCommentChange(event.target.value)}
                readOnly={submitting}
                aria-describedby={error ? errorId : undefined}
                className="w-full p-3 mb-4 border border-line-control rounded-lg bg-surface text-fg focus:outline-hidden focus:ring-2 focus:ring-focus focus:border-focus"
                rows={4}
                placeholder={t(
                  'feedback.commentPlaceholder',
                  'Tell us more about your rating (optional)'
                )}
              />

              {error && (
                <p
                  id={errorId}
                  data-testid="feedback-error"
                  className="mb-4 rounded-md bg-danger-subtle px-3 py-2 text-sm text-danger"
                >
                  {error}
                </p>
              )}

              <div className="flex justify-end gap-3">
                <Button variant="secondary" onClick={requestClose} disabled={submitting}>
                  {t('common.cancel', 'Cancel')}
                </Button>
                <Button type="submit" loading={submitting}>
                  {submitting
                    ? t('feedback.sending', 'Sending...')
                    : t('feedback.sendFeedback', 'Send Feedback')}
                </Button>
              </div>
            </form>
          )}
        </div>
      )}
    </Modal>,
    portalContainer
  );
}
