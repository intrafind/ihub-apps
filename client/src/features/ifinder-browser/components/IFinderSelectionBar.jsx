// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useId, useLayoutEffect, useRef, useState } from 'react';
import { useBrowserTranslation } from '../wording';
import Icon from '../../../shared/components/Icon';
import IFinderSelectionPopover from './IFinderSelectionPopover';
import {
  CONTROL_HEIGHT_CLASS,
  LINK_BUTTON_CLASS,
  PRIMARY_BUTTON_CLASS,
  SECONDARY_BUTTON_CLASS
} from './buttonClasses';

const LINK = `px-2 py-1 ${LINK_BUTTON_CLASS}`;

/**
 * The secondary actions (View, Clear, Add now): inline from 640 px up
 * (`display: contents`, they join the footer's row); on a phone a row of
 * their own below "3 selected", shown only while "More" is open.
 */
const SECONDARY_ACTIONS_CLASS =
  'flex-wrap items-center gap-2 max-sm:order-last max-sm:basis-full sm:contents';

/**
 * Whether a control is rendered now: it has a box (not inside a `display:
 * none` ancestor such as the closed "More" row). Read at the moment focus
 * moves, not from a media query taken earlier.
 *
 * @param {HTMLElement|null} node
 * @returns {boolean}
 */
function isRendered(node) {
  return Boolean(node) && node.getClientRects().length > 0;
}

/** The offer to restore a stored selection: primary-950 text on primary-50, primary-100 on primary-950 at 40 % in dark mode. */
const RESTORE_NOTE_CLASS =
  'bg-indigo-50 text-indigo-950 dark:bg-indigo-950/40 dark:text-indigo-100'; // palette-ok: no token has these pairs (bg-primary-subtle is primary-900 at 30 % in dark mode)

/**
 * The footer of the browser (frontend.md 1.2; mockup s2 ⑥): what is selected
 * ("12 selected · from 2 profiles"), View, Clear with Undo, the destination's
 * usage meter (a slot, so the browser imports nothing from `features/projects`),
 * the restore offer of a stored selection, "Review and add (n)" once S6c
 * passes `onReview`, and "Add now" for one to three documents (the visible
 * twin of Ctrl/Cmd+Enter, frontend.md 1.8), and Cancel left of it once the
 * dialog passes `onCancel` (its `requestClose`: the discard question and the
 * busy rule of the dialog apply). Cancel and "Review and add" share one height
 * (`CONTROL_HEIGHT_CLASS.footer`).
 *
 * The restore offer names a count only, never a title; nothing is selected
 * until "Restore" (plan decision 10).
 *
 * On a phone (below 640 px) the footer stays two short rows so the cards keep
 * the screen (UI brief 16 follow-up): the meter, then "3 selected" and
 * "Review and add (3)" on one row. "from 2 profiles" is left out there, and
 * View, Clear and Add now sit behind "More" (a disclosure button,
 * `aria-expanded`), which shows them as a row of their own. Cancel is left
 * out there too: the dialog's ✕ closes it the same way, and the row keeps
 * room for "Review and add".
 *
 * Focus never falls to the page when the pressed control goes away
 * (frontend.md 1.9): Clear → Undo; Undo, Discard and a finished Restore → the
 * selection count; removing the last entry in View closes it → the count.
 * Closing View returns to View, or to "More" when View is hidden by then (a
 * phone whose "More" row was closed while the list was open).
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
 * @param {() => void} [props.onCancel] - Cancel: closes the dialog (its `requestClose`).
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
  adding = false,
  onCancel
}) {
  const { t } = useBrowserTranslation();
  const [viewOpen, setViewOpen] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);
  const moreId = useId();
  const viewRef = useRef(null);
  const moreRef = useRef(null);
  const countRef = useRef(null);
  const undoRef = useRef(null);
  /** `'count'` or `'undo'`: focused after the next render, once it exists. */
  const focusTargetRef = useRef(null);
  const [focusRequest, setFocusRequest] = useState(0);
  const count = entries.length;

  // An emptied selection closes View; it must not open again (and take focus)
  // when something is selected later.
  if (viewOpen && count === 0) setViewOpen(false);
  // Nothing to act on: the phone's "More" row closes with it.
  if (moreOpen && count === 0) setMoreOpen(false);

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
    const view = viewRef.current;
    const more = moreRef.current;
    // Focus on a hidden button is lost: below 640 px View sits behind "More".
    (!isRendered(view) && isRendered(more) ? more : view)?.focus();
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
    <div
      className="relative border-t border-line bg-surface px-3 py-2"
      data-testid="ifinder-footer"
    >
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
        <div className="ml-auto flex flex-wrap items-center gap-2 max-sm:ml-0 max-sm:w-full">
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
            <span
              ref={countRef}
              tabIndex={-1}
              className="text-sm text-fg tabular-nums focus:outline-none focus-visible:ring-2 focus-visible:ring-focus"
            >
              <span className="font-semibold">
                {t('ifinderBrowser.selection.count', { count })}
              </span>
              {count > 0 && (
                <span className="text-fg-tertiary max-sm:hidden">
                  {' · '}
                  {t('ifinderBrowser.selection.fromProfiles', { count: profileCount })}
                </span>
              )}
            </span>
          )}
          <button
            ref={moreRef}
            type="button"
            aria-expanded={moreOpen}
            aria-controls={moreId}
            onClick={() => setMoreOpen(open => !open)}
            disabled={count === 0}
            title={t('ifinderBrowser.selection.more')}
            className={`mr-auto inline-flex items-center justify-center p-1 sm:hidden pointer-coarse:min-h-11 pointer-coarse:min-w-11 ${LINK_BUTTON_CLASS}`}
          >
            <Icon name="ellipsis-vertical" size="sm" aria-hidden="true" />
            <span className="sr-only">{t('ifinderBrowser.selection.more')}</span>
          </button>
          <div id={moreId} className={`${moreOpen ? 'flex' : 'hidden'} ${SECONDARY_ACTIONS_CLASS}`}>
            {!(cleared && count === 0) && (
              <>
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
          </div>
          {onCancel && (
            <button
              type="button"
              onClick={onCancel}
              className={`inline-flex items-center px-4 max-sm:hidden ${CONTROL_HEIGHT_CLASS.footer} ${SECONDARY_BUTTON_CLASS}`}
            >
              {t('common.cancel')}
            </button>
          )}
          {onReview && (
            <button
              ref={reviewButtonRef}
              type="button"
              onClick={onReview}
              disabled={count === 0 || adding}
              className={`inline-flex items-center gap-1 px-4 max-sm:px-3 ${CONTROL_HEIGHT_CLASS.footer} ${PRIMARY_BUTTON_CLASS}`}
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
