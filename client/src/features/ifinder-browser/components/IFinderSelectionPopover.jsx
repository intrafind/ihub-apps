// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useEffect, useId, useLayoutEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import Icon from '../../../shared/components/Icon';
import useOverlayStack from '../../../shared/hooks/useOverlayStack';
import FileTypeTile from './FileTypeTile';
import { LINK_BUTTON_CLASS } from './buttonClasses';
import { displayTitleOf } from '../format';

/**
 * "View": the selected documents in a panel above the footer (mockup 2c),
 * each with a remove button, and "Clear". A non-modal dialog: its heading
 * takes focus when it opens, Escape closes it through the overlay stack, and
 * the caller puts focus back on the "View" button (`onClose`).
 *
 * Removing an entry moves focus to the remove button that takes its place
 * (the next entry's, else the previous one's), else to the heading; the caller
 * closes the panel when the last entry goes.
 *
 * Titles here come from memory, from the search the user ticked them in; an
 * entry without a title shows "Untitled document", never its id.
 *
 * @param {Object} props
 * @param {import('../hooks/useSelection').SelectionEntry[]} props.entries
 * @param {number} props.profileCount
 * @param {(documentId: string) => void} props.onRemove
 * @param {() => void} props.onClear
 * @param {() => void} props.onClose
 * @returns {JSX.Element}
 */
export default function IFinderSelectionPopover({
  entries,
  profileCount,
  onRemove,
  onClear,
  onClose
}) {
  const { t } = useTranslation();
  const headingId = useId();
  const headingRef = useRef(null);
  const listRef = useRef(null);
  /** The position of a removed entry: focus goes to the remove button now there. */
  const removedAtRef = useRef(null);
  useOverlayStack(true, onClose);

  useEffect(() => {
    headingRef.current?.focus();
  }, []);

  // After the render without the removed entry. Runs after every render on
  // purpose; it acts only on a removal.
  useLayoutEffect(() => {
    const at = removedAtRef.current;
    if (at === null) return;
    removedAtRef.current = null;
    const buttons = listRef.current?.querySelectorAll('button[data-remove]') ?? [];
    const next = buttons[Math.min(at, buttons.length - 1)];
    (next ?? headingRef.current)?.focus();
  });

  return (
    <div
      role="dialog"
      aria-labelledby={headingId}
      className="absolute right-3 bottom-full z-20 mb-2 w-96 max-w-[calc(100vw-2rem)] rounded-md border border-gray-200 bg-white shadow-lg dark:border-gray-600 dark:bg-gray-800"
    >
      <div className="flex items-center justify-between gap-2 border-b border-gray-200 px-3 py-2 dark:border-gray-600">
        <h3
          id={headingId}
          ref={headingRef}
          tabIndex={-1}
          className="text-sm text-gray-900 focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 dark:text-gray-100"
        >
          <span className="font-semibold">
            {t('ifinderBrowser.selection.count', { count: entries.length })}
          </span>{' '}
          <span className="text-gray-600 dark:text-gray-400">
            {t('ifinderBrowser.selection.fromProfiles', { count: profileCount })}
          </span>
        </h3>
        <div className="flex items-center gap-1">
          <button type="button" onClick={onClear} className={`px-2 py-1 ${LINK_BUTTON_CLASS}`}>
            {t('ifinderBrowser.selection.clear')}
          </button>
          <button
            type="button"
            onClick={onClose}
            aria-label={t('common.close')}
            className="rounded p-1 text-gray-500 hover:bg-gray-100 pointer-coarse:min-h-11 pointer-coarse:min-w-11 dark:text-gray-400 dark:hover:bg-gray-700"
          >
            <Icon name="x-mark" size="sm" aria-hidden="true" />
          </button>
        </div>
      </div>
      <ul ref={listRef} className="max-h-72 overflow-y-auto py-1">
        {entries.map((entry, index) => {
          const title = displayTitleOf(entry, t);
          return (
            <li key={entry.documentId} className="flex items-center gap-2 px-3 py-1.5">
              <FileTypeTile fileType={entry.fileType} size="sm" />
              <span className="min-w-0 flex-1 truncate text-sm text-gray-900 dark:text-gray-100">
                {title}
              </span>
              <button
                type="button"
                data-remove
                onClick={() => {
                  removedAtRef.current = index;
                  onRemove(entry.documentId);
                }}
                aria-label={t('ifinderBrowser.selection.removeEntry', { title })}
                className="rounded p-1 text-gray-500 hover:bg-gray-100 hover:text-gray-800 pointer-coarse:min-h-11 pointer-coarse:min-w-11 dark:text-gray-400 dark:hover:bg-gray-700 dark:hover:text-gray-100"
              >
                <Icon name="x-mark" size="sm" aria-hidden="true" />
              </button>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
