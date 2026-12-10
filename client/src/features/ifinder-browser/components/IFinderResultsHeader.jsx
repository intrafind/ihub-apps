// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useId } from 'react';
import { useTranslation } from 'react-i18next';
import { SECONDARY_BUTTON_CLASS } from './buttonClasses';

/**
 * The count line of a result, as text: "143 results for "rahmenvertrag" in
 * Verträge (SharePoint)", or "143 documents in …" for a browse without a
 * query. One key per variant, so each language orders the parts itself.
 *
 * @param {(key: string, options?: Object) => string} t
 * @param {{q: string, total: number, profileName: string|null}} result
 * @returns {string}
 */
export function countTextOf(t, { q, total, profileName }) {
  if (q) {
    return profileName
      ? t('ifinderBrowser.results.forQueryInProfile', {
          count: total,
          query: q,
          profile: profileName
        })
      : t('ifinderBrowser.results.forQuery', { count: total, query: q });
  }
  return profileName
    ? t('ifinderBrowser.results.allInProfile', { count: total, profile: profileName })
    : t('ifinderBrowser.results.all', { count: total });
}

/**
 * The sort the server applies when none is sent: newest first for a browse
 * (`q: ''`), relevance for a query (plan 4.2). The sort control shows it
 * until the user picks one; the first offered option when the server's
 * default is not offered.
 *
 * @param {Array<{id: string}>} sortOptions
 * @param {boolean} browsing - The shown list was searched without a query.
 * @returns {string|null}
 */
export function defaultSortOf(sortOptions, browsing) {
  const wanted = browsing ? '-modificationDate' : 'relevance';
  if (sortOptions.some(option => option.id === wanted)) return wanted;
  return sortOptions[0]?.id ?? null;
}

/**
 * The line above the results (frontend.md 1.2): the count (also the name of
 * the result list, `headingId`), the sort, "Select all shown", and "Keep this
 * search" when the destination keeps searches (`onKeepSearch`, S7). Sort labels are the profile's own and render as text.
 *
 * @param {Object} props
 * @param {string} props.headingId
 * @param {string} props.countText
 * @param {Array<{id: string, label: string}>} props.sortOptions
 * @param {string|null} props.sort - The chosen sort; `null` shows the server's default.
 * @param {boolean} props.browsing - The shown list was searched without a query.
 * @param {(sort: string) => void} props.onSortChange
 * @param {() => void} props.onSelectPage - Selects every hit loaded so far.
 * @param {boolean} props.canSelectPage
 * @param {() => void} [props.onKeepSearch]
 * @param {import('react').Ref<HTMLButtonElement>} [props.keepSearchButtonRef] - Focus returns
 *   here from the search review.
 * @param {import('react').ReactNode} [props.filtersButton] - "Filters (n)" where the rail is folded.
 * @returns {JSX.Element}
 */
export default function IFinderResultsHeader({
  headingId,
  countText,
  sortOptions,
  sort,
  browsing,
  onSortChange,
  onSelectPage,
  canSelectPage,
  onKeepSearch,
  keepSearchButtonRef,
  filtersButton
}) {
  const { t } = useTranslation();
  const sortId = useId();
  const button = `px-3 py-1.5 ${SECONDARY_BUTTON_CLASS}`;

  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-2 px-3 py-2">
      {/* On a phone the count takes a row of its own and a long query wraps
          anywhere, so it never runs under "Filters" and "Sort". */}
      <h3
        id={headingId}
        className="min-w-0 flex-1 text-sm font-semibold text-gray-900 [overflow-wrap:anywhere] max-sm:basis-full dark:text-gray-100"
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
            value={sort ?? defaultSortOf(sortOptions, browsing)}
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
        <button type="button" ref={keepSearchButtonRef} onClick={onKeepSearch} className={button}>
          {t('ifinderBrowser.results.keepSearch')}
        </button>
      )}
    </div>
  );
}
