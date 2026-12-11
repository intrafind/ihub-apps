// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useState, useEffect, useRef } from 'react';
import Fuse from 'fuse.js';
import Icon from './Icon';
import { useTranslation } from 'react-i18next';
import { useFocusTrap } from '../hooks/useFocusTrap';

/**
 * A search dialog with a keyboard-navigable result list.
 *
 * The selected row keeps the fixed primary tint (`bg-indigo-50`), which a
 * customised surface or text colour does not move. Text on it must therefore
 * use a fixed pair too: the header here does, and `renderResult` gets
 * `{ selected }` so the caller can do the same for its own text.
 *
 * @param {Object} props
 * @param {(item: Object, state: { selected: boolean }) => import('react').ReactNode} [props.renderResult]
 *   Renders one result; `selected` is true for the row on the fixed tint.
 */
const SearchModal = ({
  isOpen,
  onClose,
  onSelect,
  items = [],
  fuseKeys = [],
  placeholder = '',
  renderResult,
  // Optional: a label per item. With no query typed, a header is shown above
  // the first item of each run of equal labels — the list is expected to be
  // sorted by group already. Search results are ranked, so they show none.
  getGroupLabel,
  maxResults = 10
}) => {
  const [query, setQuery] = useState('');
  const [results, setResults] = useState([]);
  const [selectedIndex, setSelectedIndex] = useState(0);
  const inputRef = useRef(null);
  const fuseRef = useRef(null);
  const listRef = useRef(null);
  const dialogRef = useRef(null);
  const { t } = useTranslation();

  useFocusTrap(dialogRef, {
    isActive: isOpen,
    initialFocusRef: inputRef
  });

  useEffect(() => {
    if (!isOpen) return;
    fuseRef.current = new Fuse(items, { keys: fuseKeys, threshold: 0.4 });
    setQuery('');
    setResults([]);
    setSelectedIndex(0);
  }, [isOpen, items, fuseKeys]);

  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = e => {
      if (e.key === 'Escape') {
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, onClose]);

  useEffect(() => {
    if (!isOpen) {
      setResults([]);
      return;
    }
    if (!query.trim()) {
      // Show all items when no search query (capped at reasonable limit)
      setResults(items.slice(0, maxResults));
      setSelectedIndex(0);
      return;
    }
    if (!fuseRef.current) {
      setResults([]);
      return;
    }
    const searchResults = fuseRef.current.search(query).map(r => r.item || r);
    setResults(searchResults.slice(0, maxResults));
    setSelectedIndex(0);
  }, [query, isOpen, items, maxResults]);

  useEffect(() => {
    if (!listRef.current || results.length === 0) return;

    const selectedElement = listRef.current.children[selectedIndex];
    if (selectedElement) {
      selectedElement.scrollIntoView({
        behavior: 'smooth',
        block: 'nearest'
      });
    }
  }, [selectedIndex, results]);

  const handleKeyNav = e => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setSelectedIndex(prev => Math.min(prev + 1, results.length - 1));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setSelectedIndex(prev => Math.max(prev - 1, 0));
    } else if (e.key === 'Enter' && results[selectedIndex]) {
      e.preventDefault();
      onSelect(results[selectedIndex]);
    } else if (e.key === 'Escape') {
      onClose();
    }
  };

  if (!isOpen) return null;

  return (
    <div
      ref={dialogRef}
      role="dialog"
      aria-modal="true"
      aria-label={t('search.dialogLabel', 'Search applications')}
      className="fixed inset-0 bg-black/50 flex items-start justify-center z-50 p-4"
    >
      <div className="bg-surface rounded-lg shadow-lg w-full max-w-xl mt-20">
        <div className="relative">
          <div className="absolute inset-y-0 left-0 pl-4 flex items-center pointer-events-none">
            <Icon name="search" className="text-fg-muted" />
          </div>
          <input
            ref={inputRef}
            type="text"
            value={query}
            onChange={e => setQuery(e.target.value)}
            onKeyDown={handleKeyNav}
            placeholder={placeholder}
            className="w-full pl-12 pr-12 py-3 border border-line-control rounded-lg text-base bg-control text-fg focus:ring-2 focus:ring-focus focus:border-indigo-500 placeholder-fg-placeholder"
            autoComplete="off"
            data-lpignore="true"
            data-1p-ignore="true"
          />
          {query && (
            <button
              type="button"
              onClick={() => setQuery('')}
              className="absolute inset-y-0 right-0 pr-4 flex items-center text-fg-muted hover:text-fg-muted-strong"
              aria-label={t('common.clear', 'Clear')}
            >
              <Icon name="x" className="w-5 h-5" />
            </button>
          )}
        </div>
        <ul
          ref={listRef}
          role="listbox"
          aria-label={t('search.resultsList', 'Search results')}
          className="max-h-64 overflow-y-auto"
        >
          {results.map((item, idx) => {
            const group = getGroupLabel && !query.trim() ? getGroupLabel(item) : null;
            const showHeader = group && (idx === 0 || getGroupLabel(results[idx - 1]) !== group);
            const selected = idx === selectedIndex;
            return (
              <li
                key={idx}
                role="option"
                aria-selected={selected}
                // One border colour per branch: two unprefixed border colours on one
                // element would leave the winner to the order of the built CSS.
                // The selected row keeps its fixed tint on hover, so its fixed text
                // pair stays readable.
                className={`cursor-pointer border-b last:border-b-0 ${
                  selected
                    ? 'bg-indigo-50 dark:bg-indigo-900/50 border-indigo-200 dark:border-indigo-700'
                    : 'border-line-subtle hover:bg-surface-muted'
                }`}
                onMouseDown={() => onSelect(item)}
              >
                {showHeader && (
                  <div
                    className={`px-3 pt-2 text-[0.6875rem] font-semibold uppercase tracking-wide ${
                      selected ? 'text-gray-500 dark:text-gray-400' : 'text-fg-muted'
                    }`}
                  >
                    {group}
                  </div>
                )}
                <div className="p-3">
                  {renderResult ? renderResult(item, { selected }) : JSON.stringify(item)}
                </div>
              </li>
            );
          })}
        </ul>
      </div>
    </div>
  );
};

export default SearchModal;
