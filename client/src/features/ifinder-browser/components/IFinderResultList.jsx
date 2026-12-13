// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useCallback, useEffect, useId, useImperativeHandle, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import IFinderResultRow, { RESULT_CARD_CLASS } from './IFinderResultRow';
import { SECONDARY_BUTTON_CLASS } from './buttonClasses';
import { BUSY_TEXT_AFTER_MS, MAX_RESULTS, PAGE_SIZE } from '../config';
import { useRovingListbox } from '../hooks/useRovingListbox';

/** Placeholder rows while the first page loads; hidden from screen readers. */
const SKELETON_ROWS = 5;

/**
 * The cards in a column with the gap between them (UI brief 16). The listbox
 * and the skeleton share it, so the first page replaces the placeholders
 * without a jump.
 */
const CARD_LIST_CLASS = 'flex flex-col gap-1.5 p-2';

/** The sunken background the cards sit on. */
const SUNKEN_CLASS = 'bg-sunken';

/**
 * The result list: a multi-select `listbox` with roving focus (frontend.md
 * 1.2, 1.8, 1.9), "Load more", the position line and the truncation note.
 *
 * The paging block ("Showing 1–20 of 64", "Load 20 more", "Selection is kept
 * across pages and profiles") and the truncation note sit at the end of the
 * scrolling list, after the last card, not below it: they are read where the
 * list ends and take no height from the cards while the user looks at them
 * (UI brief 16 follow-up; on a phone the footer is left the meter and the
 * selection). They are outside the `listbox`, which holds options only.
 *
 * While a search runs the previous hits stay, the list is `aria-busy` and
 * dimmed, and after {@link BUSY_TEXT_AFTER_MS} "Searching…" shows. Skeleton
 * rows (hidden from screen readers) appear only when there is nothing to keep.
 *
 * Focus: PageDown on the last row and the "Load more" button both put focus on
 * the first new row once it arrives. "Load more" is disabled while a search
 * runs, and asks nothing while one waits for its debounce (`onLoadMore`
 * returns `false`).
 *
 * The listbox is rendered only while it has options: before the first search
 * there is no results heading to name it, and an unnamed, empty listbox is
 * an axe violation. A visually hidden hint names the keys (`aria-describedby`).
 *
 * @param {Object} props
 * @param {import('../contract').IFinderHit[]} props.hits
 * @param {number} props.total
 * @param {boolean} props.hasMore
 * @param {boolean} props.truncated
 * @param {'idle'|'loading'|'loadingMore'|'ready'|'error'} props.status
 * @param {number} props.generation - Changes with every new first page.
 * @param {string} props.labelledBy - Id of the results heading (the list's name).
 * @param {(hit: import('../contract').IFinderHit) => boolean} props.isSelected
 * @param {(hit: import('../contract').IFinderHit) => 'inProject'|'notSelectable'|'noRoom'|null} props.disabledReasonOf
 * @param {(index: number, modifiers: {shift: boolean}) => void} props.onToggle
 * @param {(index: number) => void} props.onExtend
 * @param {() => void} props.onSelectPage
 * @param {(index: number) => void} props.onPreview
 * @param {() => boolean} props.onLoadMore
 * @param {(index: number) => void} [props.onActiveChange]
 * @param {number|null} props.previewedIndex
 * @param {import('react').Ref<{focusIndex: (index: number) => void}>} [props.apiRef]
 *   `focusIndex` focuses a row; ↓ in the query field uses it to enter the list.
 * @param {boolean} [props.compact=false] - A phone (below 640 px): the cards take the small file type tile.
 * @returns {JSX.Element}
 */
export default function IFinderResultList({
  hits,
  total,
  hasMore,
  truncated,
  status,
  generation,
  labelledBy,
  isSelected,
  disabledReasonOf,
  onToggle,
  onExtend,
  onSelectPage,
  onPreview,
  onLoadMore,
  onActiveChange,
  previewedIndex,
  apiRef,
  compact = false
}) {
  const { t } = useTranslation();
  const hintId = useId();
  const busy = status === 'loading' || status === 'loadingMore';
  const [showBusyText, setShowBusyText] = useState(false);

  /** The scrolling box of the cards and the paging block; PageUp/PageDown measure it. */
  const viewportRef = useRef(null);
  const roving = useRovingListbox({
    viewportRef,
    count: hits.length,
    generation,
    onToggle,
    onExtend,
    onSelectAll: onSelectPage,
    onActivate: onPreview,
    onLoadMore
  });

  useImperativeHandle(apiRef, () => ({ focusIndex: roving.focusIndex }), [roving.focusIndex]);

  // The busy text goes as soon as the search settles (derived during render).
  if (!busy && showBusyText) setShowBusyText(false);
  useEffect(() => {
    if (!busy) return undefined;
    const timer = setTimeout(() => setShowBusyText(true), BUSY_TEXT_AFTER_MS);
    return () => clearTimeout(timer);
  }, [busy]);

  useEffect(() => {
    onActiveChange?.(roving.activeIndex);
  }, [roving.activeIndex, onActiveChange]);

  const { focusIndex } = roving;
  const handleClick = useCallback(
    (index, event) => {
      focusIndex(index);
      onToggle(index, { shift: event.shiftKey });
    },
    [focusIndex, onToggle]
  );

  const handleLoadMore = () => {
    if (onLoadMore()) roving.focusAfterLoad(hits.length);
  };

  const remaining = Math.max(0, Math.min(total, MAX_RESULTS) - hits.length);
  /** Only the first {@link MAX_RESULTS} can ever be listed: the set is no larger. */
  const setSize = Math.min(total, MAX_RESULTS);

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {hits.length > 0 && (
        <span id={hintId} className="sr-only">
          {t('ifinderBrowser.results.keyboardHint')}
        </span>
      )}
      {hits.length > 0 && (
        <div
          ref={viewportRef}
          className={`min-h-48 flex-1 overflow-y-auto scroll-pb-24 ${SUNKEN_CLASS}`}
          data-testid="ifinder-result-scroll"
        >
          <div
            ref={roving.listRef}
            role="listbox"
            aria-multiselectable="true"
            tabIndex={-1}
            aria-labelledby={labelledBy}
            aria-describedby={hintId}
            aria-busy={busy}
            onKeyDown={roving.onKeyDown}
            className={`${CARD_LIST_CLASS} ${busy ? 'opacity-60' : ''}`}
          >
            {hits.map((hit, index) => (
              <IFinderResultRow
                key={hit.documentId}
                hit={hit}
                index={index}
                setSize={setSize}
                selected={isSelected(hit)}
                disabledReason={disabledReasonOf(hit)}
                previewed={previewedIndex === index}
                tabbable={index === roving.activeIndex}
                registerOption={roving.registerOption}
                onOptionFocus={roving.onOptionFocus}
                onClick={handleClick}
                onPreview={onPreview}
                tileSize={compact ? 'sm' : 'md'}
              />
            ))}
          </div>
          <div
            className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 px-3 pt-1 pb-3 text-sm text-fg-secondary"
            data-testid="ifinder-result-paging"
          >
            <span className="tabular-nums">
              {t('ifinderBrowser.results.showing', { from: 1, to: hits.length, total })}
            </span>
            {hasMore && (
              <button
                type="button"
                onClick={handleLoadMore}
                disabled={busy}
                className={`px-3 py-1.5 ${SECONDARY_BUTTON_CLASS}`}
              >
                {t('ifinderBrowser.results.loadMore', { count: Math.min(PAGE_SIZE, remaining) })}
              </button>
            )}
            <span className="basis-full text-xs text-fg-tertiary sm:basis-auto">
              {t('ifinderBrowser.results.selectionKept')}
            </span>
            {truncated && !hasMore && (
              <p className="basis-full">
                {t('ifinderBrowser.results.truncated', { max: MAX_RESULTS })}
              </p>
            )}
          </div>
        </div>
      )}
      {busy && hits.length === 0 && (
        <div
          aria-hidden="true"
          className={`${CARD_LIST_CLASS} ${SUNKEN_CLASS}`}
          data-testid="ifinder-result-skeleton"
        >
          {Array.from({ length: SKELETON_ROWS }, (_, index) => (
            <div
              key={index}
              className={`h-24 shrink-0 animate-pulse motion-reduce:animate-none ${RESULT_CARD_CLASS}`}
            />
          ))}
        </div>
      )}
      {showBusyText && (
        <p className="px-3 py-1 text-sm text-fg-secondary">
          {t('ifinderBrowser.states.searching')}
        </p>
      )}
    </div>
  );
}
