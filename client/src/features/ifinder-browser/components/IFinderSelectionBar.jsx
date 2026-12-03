// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import Icon from '../../../shared/components/Icon';
import IFinderSelectionPopover from './IFinderSelectionPopover';

const LINK =
  'rounded px-2 py-1 text-sm font-medium text-indigo-700 hover:underline disabled:opacity-60 pointer-coarse:min-h-11 dark:text-indigo-300';

/**
 * The footer of the browser (frontend.md 1.2; mockup s2 ⑥): what is selected
 * ("12 selected · from 2 profiles"), View, Clear with Undo, the destination's
 * usage meter (a slot, so the browser imports nothing from `features/projects`),
 * the restore offer of a stored selection, and "Review and add (n)" once S6c
 * passes `onReview`.
 *
 * The restore offer names a count only, never a title; nothing is selected
 * until "Restore" (plan decision 10).
 *
 * @param {Object} props
 * @param {import('../hooks/useSelection').SelectionEntry[]} props.entries
 * @param {number} props.profileCount
 * @param {(documentId: string) => void} props.onRemove
 * @param {() => void} props.onClear
 * @param {boolean} props.cleared - Just cleared: shows "Selection cleared." and Undo.
 * @param {() => void} props.onUndoClear
 * @param {{count: number}|null} props.restoreOffer
 * @param {() => void} props.onRestore
 * @param {() => void} props.onDiscardRestore
 * @param {boolean} props.restoring
 * @param {string[]} props.restoreMessages - What a restore left out, as text.
 * @param {import('react').ReactNode} [props.usage] - E.g. `<ProjectUsageBar pending={n} />` (S6c).
 * @param {() => void} [props.onReview] - "Review and add (n)" (S6c).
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
  onReview
}) {
  const { t } = useTranslation();
  const [viewOpen, setViewOpen] = useState(false);
  const viewRef = useRef(null);
  const count = entries.length;

  const closeView = () => {
    setViewOpen(false);
    viewRef.current?.focus();
  };

  return (
    <div className="relative border-t border-gray-200 bg-white px-3 py-2 dark:border-gray-700 dark:bg-gray-800">
      {restoreOffer && (
        <div className="mb-2 flex flex-wrap items-center gap-2 rounded-md bg-indigo-50 px-3 py-2 text-sm text-indigo-950 dark:bg-indigo-950/40 dark:text-indigo-100">
          <Icon name="information-circle" size="sm" aria-hidden="true" />
          <span className="flex-1">
            {t('ifinderBrowser.selection.restore', { count: restoreOffer.count })}
          </span>
          <button
            type="button"
            onClick={onRestore}
            disabled={restoring}
            className="rounded-md bg-indigo-600 px-3 py-1 text-sm font-medium text-white hover:bg-indigo-700 disabled:opacity-60 pointer-coarse:min-h-11 dark:bg-indigo-500 dark:hover:bg-indigo-400"
          >
            {t('ifinderBrowser.selection.restoreAction')}
          </button>
          <button type="button" onClick={onDiscardRestore} disabled={restoring} className={LINK}>
            {t('ifinderBrowser.selection.restoreDiscard')}
          </button>
        </div>
      )}
      {restoreMessages.length > 0 && (
        <ul className="mb-2 space-y-1 text-sm text-gray-700 dark:text-gray-300">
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
              <span className="text-sm text-gray-700 dark:text-gray-300">
                {t('ifinderBrowser.selection.cleared')}
              </span>
              <button type="button" onClick={onUndoClear} className={LINK}>
                {t('ifinderBrowser.selection.undo')}
              </button>
            </>
          ) : (
            <>
              <span className="text-sm text-gray-900 tabular-nums dark:text-gray-100">
                <span className="font-semibold">
                  {t('ifinderBrowser.selection.count', { count })}
                </span>
                {count > 0 && (
                  <span className="text-gray-600 dark:text-gray-400">
                    {' · '}
                    {t('ifinderBrowser.selection.fromProfiles', { count: profileCount })}
                  </span>
                )}
              </span>
              <button
                ref={viewRef}
                type="button"
                aria-expanded={viewOpen}
                onClick={() => setViewOpen(open => !open)}
                disabled={count === 0}
                className={LINK}
              >
                {t('ifinderBrowser.selection.view')}
              </button>
              <button type="button" onClick={onClear} disabled={count === 0} className={LINK}>
                {t('ifinderBrowser.selection.clear')}
              </button>
            </>
          )}
          {onReview && (
            <button
              type="button"
              onClick={onReview}
              disabled={count === 0}
              className="inline-flex items-center gap-1 rounded-md bg-indigo-600 px-4 py-2 text-sm font-medium text-white hover:bg-indigo-700 disabled:opacity-60 pointer-coarse:min-h-11 dark:bg-indigo-500 dark:hover:bg-indigo-400"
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
          onRemove={onRemove}
          onClear={() => {
            onClear();
            closeView();
          }}
          onClose={closeView}
        />
      )}
    </div>
  );
}
