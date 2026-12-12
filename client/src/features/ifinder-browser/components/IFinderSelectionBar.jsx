// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useLayoutEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import Icon from '../../../shared/components/Icon';
import IFinderSelectionPopover from './IFinderSelectionPopover';
import { LINK_BUTTON_CLASS, PRIMARY_BUTTON_CLASS } from './buttonClasses';

const LINK = `px-2 py-1 ${LINK_BUTTON_CLASS}`;

/** The offer to restore a stored selection: primary-950 text on primary-50, primary-100 on primary-950 at 40 % in dark mode. */
const RESTORE_NOTE_CLASS =
  'bg-indigo-50 text-indigo-950 dark:bg-indigo-950/40 dark:text-indigo-100'; // palette-ok: no token has these pairs (bg-primary-subtle is primary-900 at 30 % in dark mode)

/**
 * The footer of the browser (frontend.md 1.2; mockup s2 ⑥): what is selected
 * ("12 selected · from 2 profiles"), View, Clear with Undo, the destination's
 * usage meter (a slot, so the browser imports nothing from `features/projects`),
 * the restore offer of a stored selection, "Review and add (n)" once S6c
 * passes `onReview`, and "Add now" for one to three documents (the visible
 * twin of Ctrl/Cmd+Enter, frontend.md 1.8).
 *
 * The restore offer names a count only, never a title; nothing is selected
 * until "Restore" (plan decision 10).
 *
 * Focus never falls to the page when the pressed control goes away
 * (frontend.md 1.9): Clear → Undo; Undo, Discard and a finished Restore → the
 * selection count; removing the last entry in View closes it → the count.
 * View closes itself when the selection becomes empty, and does not open
 * again on its own.
 *
 * @param {Object} props
 * @param {import('../hooks/useSelection').SelectionEntry[]} props.entries
 * @param {number} props.profileCount
 * @param {(documentId: string) => void} props.onRemove
 * @param {() => void} props.onClear
 * @param {boolean} props.cleared - Just cleared: shows "Selection cleared." and Undo.
 * @param {() => void} props.onUndoClear
 * @param {{count: number}|null} props.restoreOffer
 * @param {() => Promise<import('../hooks/useSelection').RestoreOutcome|undefined>} props.onRestore
 * @param {() => void} props.onDiscardRestore
 * @param {boolean} props.restoring
 * @param {string[]} props.restoreMessages - What a restore left out, as text.
 * @param {import('react').ReactNode} [props.usage] - E.g. `<ProjectUsageBar pending={n} />` (S6c).
 * @param {() => void} [props.onReview] - "Review and add (n)" (S6c).
 * @param {import('react').Ref<HTMLButtonElement>} [props.reviewButtonRef] - "Review and add":
 *   focus returns there from the review step.
 * @param {() => void} [props.onAddNow] - "Add now": offered while it is passed.
 * @param {boolean} [props.adding] - An add runs: both buttons wait.
 * @returns {JSX.Element}
 */
export default function IFinderSelectionBar({
  entries,
  profileCount,
  onRemove,
  onClear,
  cleared,
  onUndoClear,
  restoreOffer,
  onRestore,
  onDiscardRestore,
  restoring,
  restoreMessages,
  usage,
  onReview,
  reviewButtonRef,
  onAddNow,
  adding = false
}) {
  const { t } = useTranslation();
  const [viewOpen, setViewOpen] = useState(false);
  const viewRef = useRef(null);
  const countRef = useRef(null);
  const undoRef = useRef(null);
  /** `'count'` or `'undo'`: focused after the next render, once it exists. */
  const focusTargetRef = useRef(null);
  const [focusRequest, setFocusRequest] = useState(0);
  const count = entries.length;

  // An emptied selection closes View; it must not open again (and take focus)
  // when something is selected later.
  if (viewOpen && count === 0) setViewOpen(false);

  const requestFocus = target => {
    focusTargetRef.current = target;
    setFocusRequest(value => value + 1);
  };

  // After the render that a request caused (the pressed control is gone by then).
  useLayoutEffect(() => {
    const target = focusTargetRef.current;
    if (!target) return;
    focusTargetRef.current = null;
    (target === 'undo' ? undoRef : countRef).current?.focus();
  }, [focusRequest]);

  const closeView = () => {
    setViewOpen(false);
    viewRef.current?.focus();
  };

  const clear = () => {
    onClear();
    setViewOpen(false);
    requestFocus('undo');
  };

  const restore = async () => {
    const outcome = await onRestore();
    if (outcome && !outcome.error && !outcome.cancelled) requestFocus('count');
  };

  return (
    <div className="relative border-t border-line bg-surface px-3 py-2">
      {restoreOffer && (
        <div
          className={`mb-2 flex flex-wrap items-center gap-2 rounded-md px-3 py-2 text-sm ${RESTORE_NOTE_CLASS}`}
        >
          <Icon name="information-circle" size="sm" aria-hidden="true" />
          <span className="flex-1">
            {t('ifinderBrowser.selection.restore', { count: restoreOffer.count })}
          </span>
          <button
            type="button"
            onClick={restore}
            disabled={restoring}
            className={`px-3 py-1 ${PRIMARY_BUTTON_CLASS}`}
          >
            {t('ifinderBrowser.selection.restoreAction')}
          </button>
          <button
            type="button"
            onClick={() => {
              onDiscardRestore();
              requestFocus('count');
            }}
            disabled={restoring}
            className={LINK}
          >
            {t('ifinderBrowser.selection.restoreDiscard')}
          </button>
        </div>
      )}
      {restoreMessages.length > 0 && (
        <ul className="mb-2 space-y-1 text-sm text-fg-secondary">
          {restoreMessages.map(message => (
            <li key={message}>{message}</li>
          ))}
        </ul>
      )}
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        {usage && <div className="min-w-48 flex-1">{usage}</div>}
        <div className="ml-auto flex flex-wrap items-center gap-2">
          {cleared && count === 0 ? (
            <>
              <span
                ref={countRef}
                tabIndex={-1}
                className="text-sm text-fg-secondary focus:outline-none focus-visible:ring-2 focus-visible:ring-focus"
              >
                {t('ifinderBrowser.selection.cleared')}
              </span>
              <button
                ref={undoRef}
                type="button"
                onClick={() => {
                  onUndoClear();
                  requestFocus('count');
                }}
                className={LINK}
              >
                {t('ifinderBrowser.selection.undo')}
              </button>
            </>
          ) : (
            <>
              <span
                ref={countRef}
                tabIndex={-1}
                className="text-sm text-fg tabular-nums focus:outline-none focus-visible:ring-2 focus-visible:ring-focus"
              >
                <span className="font-semibold">
                  {t('ifinderBrowser.selection.count', { count })}
                </span>
                {count > 0 && (
                  <span className="text-fg-tertiary">
                    {' · '}
                    {t('ifinderBrowser.selection.fromProfiles', { count: profileCount })}
                  </span>
                )}
              </span>
              <button
                ref={viewRef}
                type="button"
                aria-expanded={viewOpen}
                aria-haspopup="dialog"
                onClick={() => setViewOpen(open => !open)}
                disabled={count === 0}
                className={LINK}
              >
                {t('ifinderBrowser.selection.view')}
              </button>
              <button type="button" onClick={clear} disabled={count === 0} className={LINK}>
                {t('ifinderBrowser.selection.clear')}
              </button>
            </>
          )}
          {onAddNow && (
            <button
              type="button"
              onClick={onAddNow}
              disabled={count === 0 || adding}
              aria-keyshortcuts="Control+Enter Meta+Enter"
              title={t('ifinderBrowser.selection.fastPathHint')}
              className={LINK}
            >
              {t('ifinderBrowser.selection.addNow')}
            </button>
          )}
          {onReview && (
            <button
              ref={reviewButtonRef}
              type="button"
              onClick={onReview}
              disabled={count === 0 || adding}
              className={`inline-flex items-center gap-1 px-4 py-2 ${PRIMARY_BUTTON_CLASS}`}
            >
              {t('ifinderBrowser.selection.review', { count })}
              <Icon name="arrow-right" size="sm" aria-hidden="true" />
            </button>
          )}
        </div>
      </div>
      {viewOpen && count > 0 && (
        <IFinderSelectionPopover
          entries={entries}
          profileCount={profileCount}
          onRemove={documentId => {
            if (count === 1) requestFocus('count');
            onRemove(documentId);
          }}
          onClear={clear}
          onClose={closeView}
        />
      )}
    </div>
  );
}
