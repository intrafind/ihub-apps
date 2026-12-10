// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useId, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import Icon from '../../../shared/components/Icon';
import useOverlayStack from '../../../shared/hooks/useOverlayStack';
import { useFocusTrap } from '../../../shared/hooks/useFocusTrap';
import { PRIMARY_BUTTON_CLASS } from './buttonClasses';

/**
 * The filters on a phone (below 640 px, frontend.md 1.10; mockup s7): a
 * bottom sheet over the browser instead of the panel under "Filters (n)".
 *
 * - A dialog of its own: its heading "Filters" takes focus when it opens and
 *   focus stays inside it (`useFocusTrap`); everything under it is inert (the
 *   caller sets `inert` on the browser).
 * - Escape closes it through the overlay stack (the add dialog stays open);
 *   so do the close button and "Show 143 results", which also says how many
 *   results the filters leave. The caller puts focus back on "Filters (n)".
 * - Filters apply at once, as in the rail; the sheet only shows them.
 *
 * @param {Object} props
 * @param {number} props.total - Results of the current search.
 * @param {() => void} props.onClose
 * @param {(headingRef: import('react').RefObject<HTMLElement>) => import('react').ReactNode} props.children -
 *   Renders the facet panel; the panel gets the sheet's heading as its title, so it shows
 *   no second "Filters" heading.
 * @returns {JSX.Element}
 *
 * @example
 * <IFinderFilterSheet total={search.total} onClose={closeSheet}>
 *   {headingRef => <IFinderFacetPanel titleRef={headingRef} … />}
 * </IFinderFilterSheet>
 */
export default function IFinderFilterSheet({ total, onClose, children }) {
  const { t } = useTranslation();
  const headingId = useId();
  const sheetRef = useRef(null);
  const headingRef = useRef(null);
  useOverlayStack(true, onClose);
  // The caller returns focus to "Filters (n)"; the trap must not move it back.
  useFocusTrap(sheetRef, {
    isActive: true,
    initialFocusRef: headingRef,
    returnFocusOnDeactivate: false
  });

  return (
    <div className="absolute inset-0 z-30 flex flex-col justify-end bg-gray-900/40 dark:bg-black/60">
      <div
        ref={sheetRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={headingId}
        data-testid="ifinder-filter-sheet"
        className="flex max-h-[85%] min-h-0 flex-col rounded-t-xl border-t border-gray-200 bg-white text-gray-900 shadow-xl dark:border-gray-600 dark:bg-gray-800 dark:text-gray-100"
      >
        <div className="flex items-center justify-between gap-2 border-b border-gray-200 px-4 py-3 dark:border-gray-700">
          <h3
            id={headingId}
            ref={headingRef}
            tabIndex={-1}
            className="font-semibold focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500"
          >
            {t('ifinderBrowser.facets.title')}
          </h3>
          <button
            type="button"
            onClick={onClose}
            aria-label={t('ifinderBrowser.facets.close')}
            className="min-h-11 min-w-11 rounded p-2 text-gray-600 hover:bg-gray-100 hover:text-gray-900 dark:text-gray-400 dark:hover:bg-gray-700 dark:hover:text-gray-100"
          >
            <Icon name="x-mark" size="md" aria-hidden="true" />
          </button>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto p-4">{children(headingRef)}</div>
        <div className="border-t border-gray-200 p-3 dark:border-gray-700">
          <button
            type="button"
            onClick={onClose}
            className={`min-h-11 w-full px-4 py-2 ${PRIMARY_BUTTON_CLASS}`}
          >
            {t('ifinderBrowser.facets.apply', { count: total })}
          </button>
        </div>
      </div>
    </div>
  );
}
