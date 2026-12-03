// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useId } from 'react';
import { useTranslation } from 'react-i18next';

/**
 * The count line of a result, as text: "143 results for "rahmenvertrag"
 * in Verträge (SharePoint)", or "143 documents in …" for a browse without a
 * query.
 *
 * @param {(key: string, options?: Object) => string} t
 * @param {{q: string, total: number, profileName: string|null}} result
 * @returns {string}
 */
export function countTextOf(t, { q, total, profileName }) {
  const count = q
    ? t('ifinderBrowser.results.forQuery', { count: total, query: q })
    : t('ifinderBrowser.results.all', { count: total });
  return profileName
    ? `${count} ${t('ifinderBrowser.results.inProfile', { profile: profileName })}`
    : count;
}

/**
 * The line above the results (frontend.md 1.2): the count (also the name of
 * the result list, `headingId`), the sort, "Select page", and "Keep this
 * search" when the destination keeps searches (`onKeepSearch`, wired in S6c/S7).
 * Sort labels are the profile's own and render as text.
 *
 * @param {Object} props
 * @param {string} props.headingId
 * @param {string} props.countText
 * @param {Array<{id: string, label: string}>} props.sortOptions
 * @param {string|null} props.sort
 * @param {(sort: string) => void} props.onSortChange
 * @param {() => void} props.onSelectPage
 * @param {boolean} props.canSelectPage
 * @param {() => void} [props.onKeepSearch]
 * @param {import('react').ReactNode} [props.filtersButton] - "Filters (n)" where the rail is folded.
 * @returns {JSX.Element}
 */
export default function IFinderResultsHeader({
  headingId,
  countText,
  sortOptions,
  sort,
  onSortChange,
  onSelectPage,
  canSelectPage,
  onKeepSearch,
  filtersButton
}) {
  const { t } = useTranslation();
  const sortId = useId();
  const button =
    'rounded-md border border-gray-500 px-3 py-1.5 text-sm font-medium text-gray-900 hover:bg-gray-50 disabled:opacity-60 pointer-coarse:min-h-11 dark:border-gray-400 dark:text-gray-100 dark:hover:bg-gray-700';

  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-2 px-3 py-2">
      <h3
        id={headingId}
        className="min-w-0 flex-1 text-sm font-semibold text-gray-900 dark:text-gray-100"
      >
        {countText}
      </h3>
      {filtersButton}
      {sortOptions.length > 0 && (
        <div className="flex items-center gap-1 text-sm">
          <label htmlFor={sortId} className="text-gray-700 dark:text-gray-300">
            {t('ifinderBrowser.results.sort')}
          </label>
          <select
            id={sortId}
            value={sort ?? sortOptions[0].id}
            onChange={event => onSortChange(event.target.value)}
            className="rounded-md border border-gray-500 bg-white py-1 pr-7 pl-2 text-sm text-gray-900 pointer-coarse:min-h-11 dark:border-gray-400 dark:bg-gray-700 dark:text-gray-100"
          >
            {sortOptions.map(option => (
              <option key={option.id} value={option.id}>
                {option.label}
              </option>
            ))}
          </select>
        </div>
      )}
      <button type="button" onClick={onSelectPage} disabled={!canSelectPage} className={button}>
        {t('ifinderBrowser.results.selectPage')}
      </button>
      {onKeepSearch && (
        <button type="button" onClick={onKeepSearch} className={button}>
          {t('ifinderBrowser.results.keepSearch')}
        </button>
      )}
    </div>
  );
}
