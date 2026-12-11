// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import Icon from '../../../shared/components/Icon';
import { useAnnounce } from '../../../shared/announce/AnnouncerProvider';
import { usePopoverPanel } from '../hooks/usePopoverPanel';
import FeedbackPopover from './FeedbackPopover';
import { THUMBS_DOWN_RATING, THUMBS_UP_RATING } from '../utils/feedbackStyle';

/** The answer toolbar's ghost icon button (ChatMessage's toolbar uses the same). */
export const TOOLBAR_BUTTON_CLASS =
  'inline-flex h-8 w-8 items-center justify-center rounded-md text-fg-muted transition-colors hover:bg-subtle hover:text-fg focus:outline-hidden focus-visible:ring-2 focus-visible:ring-focus disabled:opacity-50';

/**
 * Thumbs up and thumbs down under an answer (iAssistant patterns,
 * `features.feedbackStyle: 'thumbs'`).
 *
 * - **Up** records rating 5 at once. On success the thumb shows pressed and
 *   "Thanks for your feedback." is said.
 * - **Down** opens {@link FeedbackPopover}. Send records rating 1 with the
 *   optional comment; Cancel, Escape and a press outside record nothing, and
 *   the focus returns to the thumb.
 * - A failure is shown inline (next to the thumbs, or in the popover) and said
 *   through the page's live region; nothing uses `alert()`.
 *
 * Changing from up to down sends a second entry for the same message: the
 * reports count the latest one.
 *
 * The buttons carry `data-toolbar-item`, so the answer toolbar's arrow keys
 * move between them.
 *
 * @param {Object} props
 * @param {({ rating, comment }: { rating: number, comment: string }) => Promise<void>} props.onSubmit
 *   Records the feedback; rejects when it could not be sent
 * @param {'up'|'down'|null} [props.initial=null] - The thumb already recorded (a recorded
 *   thumb is not sent again; thumbs down then says so in its description)
 * @param {boolean} [props.disabled=false]
 * @returns {JSX.Element}
 */
export default function FeedbackThumbs({ onSubmit, initial = null, disabled = false }) {
  const { t } = useTranslation();
  const announce = useAnnounce();
  const [value, setValue] = useState(initial);
  const [sending, setSending] = useState(null);
  const [error, setError] = useState(null);
  const popover = usePopoverPanel('top');
  const downStateId = useId();
  const failedText = t('feedback.failed', 'Your feedback could not be sent. Try again.');

  /** Sends one rating; resolves to whether it was recorded. */
  const send = async (thumb, comment) => {
    setSending(thumb);
    setError(null);
    try {
      await onSubmit({
        rating: thumb === 'up' ? THUMBS_UP_RATING : THUMBS_DOWN_RATING,
        comment
      });
      setValue(thumb);
      announce(t('feedback.thanks', 'Thanks for your feedback.'));
      return true;
    } catch {
      setError({ thumb, text: failedText });
      announce(failedText);
      return false;
    } finally {
      setSending(null);
    }
  };

  // A thumb already recorded is not sent again: pressing it does nothing.
  const rateUp = () => {
    if (disabled || sending || value === 'up') return;
    popover.setOpen(false);
    void send('up', '');
  };

  const toggleDown = () => {
    if (disabled || sending || value === 'down') return;
    setError(null);
    popover.setOpen(open => !open);
  };

  const sendDown = async comment => {
    if (await send('down', comment)) popover.close();
  };

  const cancelDown = () => {
    setError(null);
    popover.close();
  };

  return (
    <span className="inline-flex items-center gap-0.5" data-testid="feedback-thumbs">
      <button
        type="button"
        data-toolbar-item
        className={TOOLBAR_BUTTON_CLASS}
        onClick={rateUp}
        disabled={disabled}
        aria-pressed={value === 'up'}
        aria-busy={sending === 'up' || undefined}
        aria-label={t('feedback.helpful', 'Helpful')}
        title={t('feedback.helpful', 'Helpful')}
        data-testid="feedback-thumbs-up"
      >
        <Icon name="thumbs-up" size="sm" solid={value === 'up'} />
      </button>
      <span className="relative inline-flex" ref={popover.rootRef}>
        <button
          ref={popover.buttonRef}
          type="button"
          data-toolbar-item
          className={TOOLBAR_BUTTON_CLASS}
          onClick={toggleDown}
          disabled={disabled}
          aria-haspopup="dialog"
          aria-expanded={popover.open}
          aria-controls={popover.open ? popover.panelId : undefined}
          aria-label={t('feedback.notHelpful', 'Not helpful')}
          // It opens a dialog, so it is not also a toggle: the recorded state is its description.
          aria-describedby={value === 'down' ? downStateId : undefined}
          title={t('feedback.notHelpful', 'Not helpful')}
          data-recorded={value === 'down' ? 'true' : undefined}
          data-testid="feedback-thumbs-down"
        >
          <Icon name="thumbs-down" size="sm" solid={value === 'down'} />
        </button>
        {/* Only the description of the thumb: hidden from the reading order,
            aria-describedby still reads hidden text. */}
        <span id={downStateId} hidden>
          {t('feedback.recordedDown', 'Recorded: not helpful')}
        </span>
        {popover.open && (
          <FeedbackPopover
            panelProps={popover}
            onSend={sendDown}
            onCancel={cancelDown}
            sending={sending === 'down'}
            error={error?.thumb === 'down' ? error.text : null}
          />
        )}
      </span>
      {error?.thumb === 'up' && (
        <span data-testid="feedback-thumbs-error" className="ms-1 text-xs text-danger">
          {error.text}
        </span>
      )}
    </span>
  );
}
