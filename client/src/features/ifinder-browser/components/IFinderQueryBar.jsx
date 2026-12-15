// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useId } from 'react';
import { useBrowserTranslation } from '../wording';
import Icon from '../../../shared/components/Icon';
import IFinderScopeSelect from './IFinderScopeSelect';
import { PRIMARY_BUTTON_CLASS } from './buttonClasses';
import { ERROR_TEXT_CLASS } from './toneClasses';

/**
 * The search row: "Search in", the query field and Search (frontend.md 1.2;
 * mockup s2). A `role="search"` form, so Enter in the field runs the search at
 * once; it never picks a suggestion (autocomplete is v1.1).
 *
 * When iFinder cannot read the query (`QUERY_SYNTAX`), the field is
 * `aria-invalid` and the reason stands under it, linked by
 * `aria-describedby`.
 *
 * The field has a real (visually hidden) `<label>`; the browser's own clear
 * button of a search field is hidden, the "Clear search" button replaces it.
 * ↓ in the field enters the result list at row 1 (`onArrowDown`, frontend.md 1.9).
 *
 * @param {Object} props
 * @param {import('../contract').IFinderProfileListing} props.listing
 * @param {string|null} props.profileId
 * @param {(profileId: string) => void} props.onProfileChange
 * @param {string} props.query
 * @param {(query: string) => void} props.onQueryChange
 * @param {() => void} props.onSubmit
 * @param {string|null} [props.queryError] - Text under the field (query syntax).
 * @param {number} props.selectionCount
 * @param {import('react').Ref<HTMLInputElement>} [props.inputRef]
 * @param {import('react').RefObject<HTMLButtonElement>} [props.scopeButtonRef]
 * @param {() => boolean} [props.onArrowDown] - ↓ in the field; `true` when it moved focus.
 * @returns {JSX.Element}
 */
export default function IFinderQueryBar({
  listing,
  profileId,
  onProfileChange,
  query,
  onQueryChange,
  onSubmit,
  queryError,
  selectionCount,
  inputRef,
  scopeButtonRef,
  onArrowDown
}) {
  const { t } = useBrowserTranslation();
  const errorId = useId();
  const hintId = useId();
  const inputId = useId();

  return (
    <form
      role="search"
      onSubmit={event => {
        event.preventDefault();
        onSubmit();
      }}
      className="space-y-1"
    >
      <div className="flex flex-col rounded-md border border-line-control bg-surface focus-within:ring-2 focus-within:ring-focus sm:flex-row sm:items-stretch">
        <IFinderScopeSelect
          listing={listing}
          value={profileId}
          onChange={onProfileChange}
          selectionCount={selectionCount}
          buttonRef={scopeButtonRef}
        />
        <div className="flex min-w-0 flex-1 items-center gap-1 border-t border-subtle-strong pl-3 sm:border-t-0 sm:border-l">
          <Icon name="search" size="sm" className="shrink-0 text-fg-muted" aria-hidden="true" />
          <label htmlFor={inputId} className="sr-only">
            {t('ifinderBrowser.query.label')}
          </label>
          <input
            ref={inputRef}
            id={inputId}
            type="search"
            value={query}
            onChange={event => onQueryChange(event.target.value)}
            onKeyDown={event => {
              const plain = !event.shiftKey && !event.altKey && !event.ctrlKey && !event.metaKey;
              if (event.key === 'ArrowDown' && plain && onArrowDown?.()) event.preventDefault();
            }}
            placeholder={t('ifinderBrowser.query.placeholder')}
            aria-invalid={queryError ? true : undefined}
            aria-describedby={queryError ? `${errorId} ${hintId}` : hintId}
            maxLength={1000}
            className="min-w-0 flex-1 bg-transparent py-2 text-sm text-fg placeholder:text-fg-subtle focus:outline-none pointer-coarse:min-h-11 [&::-webkit-search-cancel-button]:appearance-none"
          />
          {query && (
            <button
              type="button"
              onClick={() => onQueryChange('')}
              aria-label={t('ifinderBrowser.query.clear')}
              className="rounded p-1 text-fg-muted hover:text-fg-item pointer-coarse:min-h-11 pointer-coarse:min-w-11"
            >
              <Icon name="x-mark" size="sm" aria-hidden="true" />
            </button>
          )}
          <button type="submit" className={`m-1 px-4 py-1.5 ${PRIMARY_BUTTON_CLASS}`}>
            {t('ifinderBrowser.query.submit')}
          </button>
        </div>
      </div>
      {queryError && (
        <p id={errorId} className={`text-sm ${ERROR_TEXT_CLASS}`}>
          {queryError}
        </p>
      )}
      <p id={hintId} className="text-xs text-fg-tertiary">
        {t('ifinderBrowser.query.hint')}
      </p>
    </form>
  );
}
