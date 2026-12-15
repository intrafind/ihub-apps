// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useTranslation } from 'react-i18next';
import Icon from '../../../shared/components/Icon';

const CHIP =
  'flex min-w-0 shrink items-center gap-1 rounded-full bg-indigo-50 py-1 pl-2 pr-1 text-xs font-medium text-indigo-700 dark:bg-indigo-900/40 dark:text-indigo-300';

/**
 * The name a chip shows for a search: the name the user gave it, else its words, else the
 * number of its filters.
 *
 * @param {{name?: string, query?: string, filterCount?: number}} search
 * @param {Function} t
 * @returns {string}
 */
export function attachedSearchLabel(search, t) {
  if (search.name) return search.name;
  const query = (search.query || '').trim();
  if (query && query !== '*') return query;
  return search.filterCount
    ? t('ifinderBrowser.chatAttach.searchUnnamedFilters', { count: search.filterCount })
    : t('ifinderBrowser.chatAttach.searchUnnamed');
}

/**
 * The searches attached to the chat, under the composer: "Search in: Contracts 2026", with a
 * button that removes the search. While one is attached, the integration's searches run only
 * inside it (`integrationSearches`).
 *
 * @param {Object} props
 * @param {Array<{integrationId: string, name?: string, query?: string, filterCount?: number}>}
 *   props.searches
 * @param {(integrationId: string) => void} [props.onRemove]
 * @param {boolean} [props.disabled]
 * @returns {JSX.Element|null}
 */
export default function AttachedSearchChips({ searches = [], onRemove, disabled = false }) {
  const { t } = useTranslation();
  if (!Array.isArray(searches) || searches.length === 0) return null;
  return (
    <>
      {searches.map(search => {
        const label = attachedSearchLabel(search, t);
        return (
          <span
            key={search.integrationId}
            data-chip={`search-${search.integrationId}`}
            className={CHIP}
            title={t('ifinderBrowser.chatAttach.searchChipTitle', { name: label })}
          >
            <Icon name="magnifying-glass" size="xs" aria-hidden="true" />
            <span className="shrink-0">{t('ifinderBrowser.chatAttach.searchChip')}</span>
            <span className="max-w-[12rem] truncate">{label}</span>
            {typeof onRemove === 'function' && (
              <button
                type="button"
                onClick={() => onRemove(search.integrationId)}
                disabled={disabled}
                aria-label={t('ifinderBrowser.chatAttach.removeSearch', { name: label })}
                className="ml-0.5 rounded-full p-0.5 hover:bg-indigo-100 disabled:opacity-50 dark:hover:bg-indigo-900/60"
              >
                <Icon name="x" size="xs" aria-hidden="true" />
              </button>
            )}
          </span>
        );
      })}
    </>
  );
}
