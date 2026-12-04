// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import Icon from '../../../../../shared/components/Icon';

/**
 * Debounced search input. Controlled by `value` from the page (typically backed
 * by `useFilterState`), but debounces local typing so URL updates aren't fired
 * on every keystroke.
 */
function SearchInput({
  value,
  onChange,
  placeholder: placeholderProp,
  debounceMs = 200,
  className = '',
  autoFocus = false,
  ariaLabel
}) {
  const { t } = useTranslation();
  const placeholder = placeholderProp ?? t('admin.dataTable.search', 'Search…');
  const [local, setLocal] = useState(value);

  // Sync external value into the local debounced state.
  // eslint-disable-next-line @eslint-react/set-state-in-effect
  useEffect(() => setLocal(value), [value]);

  useEffect(() => {
    if (local === value) return undefined;
    const id = setTimeout(() => onChange(local), debounceMs);
    return () => clearTimeout(id);
  }, [local, value, onChange, debounceMs]);

  return (
    <div className={`relative inline-flex w-full sm:w-64 ${className}`}>
      <span className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-gray-500 dark:text-gray-400">
        <Icon name="search" size="sm" />
      </span>
      <input
        type="search"
        value={local}
        onChange={e => setLocal(e.target.value)}
        placeholder={placeholder}
        aria-label={ariaLabel || placeholder}
        autoFocus={autoFocus}
        className="w-full pl-8 pr-8 py-2 text-sm rounded-md border border-admin-control-border dark:border-admin-control-border-dark bg-white dark:bg-gray-900 text-gray-900 dark:text-gray-100 placeholder-gray-500 dark:placeholder-gray-400 focus:outline-hidden focus:ring-2 focus:ring-indigo-500"
      />
      {local && (
        <button
          type="button"
          onClick={() => {
            setLocal('');
            onChange('');
          }}
          aria-label={t('admin.dataTable.clearSearch', 'Clear search')}
          className="absolute right-1 top-1/2 inline-flex h-6 w-6 -translate-y-1/2 items-center justify-center rounded-sm text-gray-500 hover:text-gray-700 focus:outline-hidden focus:ring-2 focus:ring-indigo-500 dark:text-gray-400 dark:hover:text-gray-300"
        >
          <Icon name="x" size="sm" />
        </button>
      )}
    </div>
  );
}

export default SearchInput;
