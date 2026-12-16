// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useId, useRef } from 'react';
import { useBrowserTranslation } from '../wording';
import Icon from '../../../shared/components/Icon';
import useOverlayStack from '../../../shared/hooks/useOverlayStack';
import { useFocusTrap } from '../../../shared/hooks/useFocusTrap';
import { PRIMARY_BUTTON_CLASS } from './buttonClasses';

/** The dimmed browser behind the sheet: gray-900 at 40 %, black at 60 % in dark mode. */
const SHEET_SCRIM_CLASS = 'bg-gray-900/40 dark:bg-black/60'; // palette-ok: no scrim token has this pair (bg-scrim is black at 50 %, 70 % in dark mode)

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
  const { t } = useBrowserTranslation();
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
    <div className={`absolute inset-0 z-30 flex flex-col justify-end ${SHEET_SCRIM_CLASS}`}>
      <div
        ref={sheetRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={headingId}
        data-testid="ifinder-filter-sheet"
        className="flex max-h-[85%] min-h-0 flex-col rounded-t-xl border-t border-subtle-strong bg-surface text-fg shadow-xl"
      >
        <div className="flex items-center justify-between gap-2 border-b border-line px-4 py-3">
          <h3
            id={headingId}
            ref={headingRef}
            tabIndex={-1}
            className="font-semibold focus:outline-none focus-visible:ring-2 focus-visible:ring-focus"
          >
            {t('ifinderBrowser.facets.title')}
          </h3>
          <button
            type="button"
            onClick={onClose}
            aria-label={t('ifinderBrowser.facets.close')}
            className="min-h-11 min-w-11 rounded p-2 text-fg-tertiary hover:bg-subtle hover:text-fg"
          >
            <Icon name="x-mark" size="md" aria-hidden="true" />
          </button>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto p-4">{children(headingRef)}</div>
        <div className="border-t border-line p-3">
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
