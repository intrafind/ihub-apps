// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useLayoutEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import Icon from '../../../../shared/components/Icon';
import FileTypeTile, { fileTypeLabelOf } from '../FileTypeTile';
import { displayTitleOf, formatBytes } from '../../format';
import { groupByProfile } from '../../review/checks';

/**
 * The selected documents of the review, grouped by the profile each was found
 * in (UX 4.9), each with a remove button. A group is a list under a heading
 * that names the profile and its count. Titles come from memory (the search
 * the user ticked them in); an entry without one shows "Untitled document",
 * never its id.
 *
 * Removing an entry moves focus to the remove button now in its place (the
 * next entry's, else the previous one's), else to `fallbackFocusRef`.
 *
 * @param {Object} props
 * @param {import('../../hooks/useSelection').SelectionEntry[]} props.entries
 * @param {(profileId: string|null) => string} props.profileNameOf
 * @param {(documentId: string) => void} [props.onRemove] - Without it, no remove buttons.
 * @param {Set<string>} [props.dimmedIds] - Entries shown as "left out" (already in the project).
 * @param {import('react').RefObject<HTMLElement>} [props.fallbackFocusRef]
 * @returns {JSX.Element}
 */
export default function ReviewEntryList({
  entries,
  profileNameOf,
  onRemove,
  dimmedIds,
  fallbackFocusRef
}) {
  const { t, i18n } = useTranslation();
  const listRef = useRef(null);
  const removedAtRef = useRef(null);
  const groups = groupByProfile(entries);

  // After the render without the removed entry; acts only on a removal.
  useLayoutEffect(() => {
    const at = removedAtRef.current;
    if (at === null) return;
    removedAtRef.current = null;
    const buttons = listRef.current?.querySelectorAll('button[data-remove]') ?? [];
    const next = buttons[Math.min(at, buttons.length - 1)];
    (next ?? fallbackFocusRef?.current)?.focus();
  });

  let position = -1;
  return (
    <div ref={listRef} className="space-y-3">
      {groups.map(group => {
        const name = profileNameOf(group.profile);
        return (
          <section key={group.profile ?? ''} aria-label={name}>
            <h4 className="mb-1 text-sm font-semibold text-gray-900 dark:text-gray-100">
              {name}{' '}
              <span className="font-normal text-gray-600 dark:text-gray-400">
                ({group.entries.length})
              </span>
            </h4>
            <ul className="divide-y divide-gray-200 rounded-md border border-gray-200 dark:divide-gray-700 dark:border-gray-700">
              {group.entries.map(entry => {
                position += 1;
                const index = position;
                const title = displayTitleOf(entry, t);
                const dimmed = dimmedIds?.has(entry.documentId) === true;
                const size = formatBytes(entry.sizeBytes, i18n.language);
                return (
                  <li key={entry.documentId} className="flex items-center gap-2 px-3 py-2">
                    <FileTypeTile fileType={entry.fileType} size="sm" />
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-sm text-gray-900 dark:text-gray-100">{title}</p>
                      <p className="truncate text-xs text-gray-600 dark:text-gray-400">
                        {[fileTypeLabelOf(t, entry.fileType), size, entry.path?.join(' › ')]
                          .filter(Boolean)
                          .join(' · ')}
                        {dimmed && (
                          <span className="ml-2 font-medium text-gray-700 dark:text-gray-300">
                            {t('ifinderBrowser.results.inProject')}
                          </span>
                        )}
                      </p>
                    </div>
                    {onRemove && (
                      <button
                        type="button"
                        data-remove
                        onClick={() => {
                          removedAtRef.current = index;
                          onRemove(entry.documentId);
                        }}
                        aria-label={t('ifinderBrowser.review.removeEntry', { title })}
                        className="rounded p-1 text-gray-600 hover:bg-gray-100 hover:text-gray-900 pointer-coarse:min-h-11 pointer-coarse:min-w-11 dark:text-gray-400 dark:hover:bg-gray-700 dark:hover:text-gray-100"
                      >
                        <Icon name="x-mark" size="sm" aria-hidden="true" />
                      </button>
                    )}
                  </li>
                );
              })}
            </ul>
          </section>
        );
      })}
    </div>
  );
}
