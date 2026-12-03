// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useEffect, useId } from 'react';
import { useTranslation } from 'react-i18next';
import { useIFinderFacetValues } from '../hooks/useIFinderFacetValues';
import { NOTICES, noticeKindOf } from '../errorStates';

/**
 * One facet value as a checkbox: the label as text, the count in tabular
 * numerals; the accessible name says both ("PDF, 64 documents").
 *
 * @param {Object} props
 * @param {{value: string, label: string, count: number}} props.value
 * @param {boolean} props.checked
 * @param {() => void} props.onChange
 * @returns {JSX.Element}
 */
export function FacetCheckbox({ value, checked, onChange }) {
  const { t } = useTranslation();
  return (
    <li>
      <label className="flex cursor-pointer items-center gap-2 rounded px-1 py-1 text-sm hover:bg-gray-50 pointer-coarse:min-h-11 dark:hover:bg-gray-700/50">
        <input
          type="checkbox"
          checked={checked}
          onChange={onChange}
          aria-label={t('ifinderBrowser.facets.value', { label: value.label, count: value.count })}
          className="h-4 w-4 rounded border-gray-500 text-indigo-600 focus:ring-indigo-500 dark:border-gray-400 dark:bg-gray-700"
        />
        <span className="min-w-0 flex-1 truncate text-gray-900 dark:text-gray-100">
          {value.label}
        </span>
        <span aria-hidden="true" className="text-xs text-gray-600 tabular-nums dark:text-gray-400">
          {value.count}
        </span>
      </label>
    </li>
  );
}

/**
 * Every value of one terms facet (E4), behind "Show more": a field narrows
 * them by their beginning, the list scrolls, "Show less" folds it again
 * (frontend.md 1.6). Loaded once on mount; counts are taken without the
 * facet's own filter.
 *
 * @param {Object} props
 * @param {{id: string, label: string}} props.facet
 * @param {string|null} props.profileId
 * @param {string} props.q
 * @param {import('../filters').BrowserFilter[]} props.filters
 * @param {string} [props.lang]
 * @param {(value: string) => boolean} props.isChecked
 * @param {(value: string, label: string) => void} props.onToggle
 * @param {() => void} props.onShowLess
 * @returns {JSX.Element}
 */
export default function IFinderFacetValues({
  facet,
  profileId,
  q,
  filters,
  lang,
  isChecked,
  onToggle,
  onShowLess
}) {
  const { t } = useTranslation();
  const inputId = useId();
  const values = useIFinderFacetValues({ profileId, facetId: facet.id, q, filters, lang });
  const { load } = values;

  useEffect(() => {
    load();
  }, [load]);

  const kind = noticeKindOf(values.error);

  return (
    <div className="space-y-2">
      <input
        id={inputId}
        type="search"
        value={values.prefix}
        onChange={event => values.setPrefix(event.target.value)}
        aria-label={t('ifinderBrowser.facets.filterValues', { facet: facet.label })}
        placeholder={t('ifinderBrowser.facets.filterValues', { facet: facet.label })}
        className="w-full rounded-md border border-gray-500 bg-white px-2 py-1 text-sm text-gray-900 dark:border-gray-400 dark:bg-gray-700 dark:text-gray-100"
      />
      {values.status === 'loading' && values.items.length === 0 && (
        <p className="text-sm text-gray-600 dark:text-gray-400">
          {t('ifinderBrowser.states.searching')}
        </p>
      )}
      {kind && (
        <p className="text-sm text-red-700 dark:text-red-300">
          {t(NOTICES[kind].titleKey, { seconds: values.error.retryAfter ?? 0 })}
        </p>
      )}
      <ul
        aria-busy={values.status === 'loading'}
        className={`max-h-64 overflow-y-auto ${values.status === 'loading' ? 'opacity-60' : ''}`}
      >
        {values.items.map(value => (
          <FacetCheckbox
            key={value.value}
            value={value}
            checked={isChecked(value.value)}
            onChange={() => onToggle(value.value, value.label)}
          />
        ))}
      </ul>
      <button
        type="button"
        onClick={onShowLess}
        className="text-sm font-medium text-indigo-700 hover:underline pointer-coarse:min-h-11 dark:text-indigo-300"
      >
        {t('ifinderBrowser.facets.showLess')}
      </button>
    </div>
  );
}
