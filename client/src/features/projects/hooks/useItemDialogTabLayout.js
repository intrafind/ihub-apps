// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useCallback, useState } from 'react';

/** What a tab reports before it has said anything: expanded header, nothing unsaved. */
const DEFAULT_LAYOUT = Object.freeze({
  compact: false,
  isDirty: false,
  dirtyTitle: undefined,
  dirtyMessage: undefined
});

/**
 * What the active tab of the "Add item" dialog has told the dialog about
 * itself: whether the header should collapse to one row (`compact`) and
 * whether the tab holds input that closing the dialog would throw away
 * (`isDirty`, with `dirtyTitle` naming it in the discard question, or
 * `dirtyMessage` replacing that question's sentence altogether).
 *
 * Each report is kept under the id of the tab that made it, and only the
 * active tab's report is read. Switching tabs forgets all reports, so a tab
 * starts from {@link DEFAULT_LAYOUT} every time it is shown, and a report
 * that arrives late from a tab that is no longer active (after an await, or
 * from the cleanup of the tab being left) can neither collapse the header
 * nor arm the discard question of the tab the user is on now.
 *
 * @param {string|null|undefined} activeTabId - The id of the tab shown now.
 * @returns {{compact: boolean, isDirty: boolean, dirtyTitle: (string|undefined),
 *   dirtyMessage: (string|undefined),
 *   onCompactChange: (compact: boolean) => void,
 *   onDirtyChange: (isDirty: boolean, details?: {title?: string, message?: string}) => void}}
 *   The active tab's layout, and the two callbacks the dialog hands to the tab.
 *   Both callbacks are stable for as long as the same tab stays active.
 *
 * @example
 * const layout = useItemDialogTabLayout(tab?.id);
 * <Modal isDirty={layout.isDirty} dirtyTitle={layout.dirtyTitle} dirtyMessage={layout.dirtyMessage}>
 *   <BrowserTab onCompactChange={layout.onCompactChange} onDirtyChange={layout.onDirtyChange} />
 * </Modal>
 */
export function useItemDialogTabLayout(activeTabId) {
  const tabId = activeTabId ?? null;
  /** @type {[Record<string, typeof DEFAULT_LAYOUT>, Function]} */
  const [reports, setReports] = useState({});
  const [shownTabId, setShownTabId] = useState(tabId);
  // Another tab is shown: forget every report (derived state, adjusted during
  // render so the new tab's first report lands on a clean slate).
  if (shownTabId !== tabId) {
    setShownTabId(tabId);
    setReports({});
  }

  /** Merges `changes` into the report of the tab `forTabId`. */
  const report = useCallback((forTabId, changes) => {
    setReports(prev => {
      const before = prev[forTabId] || DEFAULT_LAYOUT;
      const after = { ...before, ...changes };
      const unchanged = Object.keys(after).every(key => after[key] === before[key]);
      return unchanged ? prev : { ...prev, [forTabId]: after };
    });
  }, []);

  const onCompactChange = useCallback(
    compact => report(tabId, { compact: Boolean(compact) }),
    [report, tabId]
  );
  const onDirtyChange = useCallback(
    (isDirty, { title, message } = {}) =>
      report(tabId, {
        isDirty: Boolean(isDirty),
        dirtyTitle: isDirty ? title : undefined,
        dirtyMessage: isDirty ? message : undefined
      }),
    [report, tabId]
  );

  const current = (shownTabId === tabId && reports[tabId]) || DEFAULT_LAYOUT;
  return {
    compact: current.compact,
    isDirty: current.isDirty,
    dirtyTitle: current.dirtyTitle,
    dirtyMessage: current.dirtyMessage,
    onCompactChange,
    onDirtyChange
  };
}

export default useItemDialogTabLayout;
