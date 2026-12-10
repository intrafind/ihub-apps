// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useTranslation } from 'react-i18next';
import Icon from '../../../shared/components/Icon';

/**
 * The note above the documents after the iFinder browser added some (plan
 * S6c; UX 4.12): "12 documents added from iFinder · Undo · Show".
 *
 * - It stays until it is dismissed or undone: no timeout (WCAG 2.2.1), so
 *   Undo can be reached at any pace.
 * - It is not a live region: the page says the same through its announcer
 *   (`useAnnounce`, K15) when it appears and after Undo.
 * - Undo removes exactly the items the add created (`added.items`), one after
 *   the other; those that could not be removed stay listed here as
 *   "3 documents could not be removed.", with Undo for them again.
 *
 * @param {Object} props
 * @param {{items: Object[], failed: number}} props.added - The items that came in, and
 *   how many of them an Undo could not remove.
 * @param {boolean} props.busy - An Undo runs.
 * @param {() => void} props.onUndo
 * @param {() => void} props.onShow - Scroll the first new row into view.
 * @param {() => void} props.onDismiss
 * @returns {JSX.Element}
 */
export default function IFinderAddedBanner({ added, busy, onUndo, onShow, onDismiss }) {
  const { t } = useTranslation();
  const count = added.items.length;
  const linkClass =
    'rounded px-2 py-1 font-medium text-indigo-700 underline-offset-2 hover:underline focus:outline-hidden focus-visible:ring-2 focus-visible:ring-indigo-500 disabled:opacity-50 pointer-coarse:min-h-11 dark:text-indigo-300';
  return (
    <div
      data-testid="ifinder-added-banner"
      className="mb-3 flex flex-wrap items-center gap-2 rounded-lg border border-indigo-200 bg-indigo-50 px-3 py-2 text-sm text-indigo-950 dark:border-indigo-800 dark:bg-indigo-950/40 dark:text-indigo-100"
    >
      <Icon name="check-circle" size="sm" aria-hidden="true" className="shrink-0" />
      <span className="flex-1">
        {added.failed > 0
          ? t('projects.items.undoFailed', { count: added.failed })
          : t('projects.items.addedFromIFinder', { count })}
      </span>
      <button type="button" onClick={onUndo} disabled={busy} className={linkClass}>
        {t('projects.items.undoAdd', 'Undo')}
      </button>
      <button type="button" onClick={onShow} disabled={busy} className={linkClass}>
        {t('projects.items.showAdded', 'Show')}
      </button>
      <button
        type="button"
        onClick={onDismiss}
        disabled={busy}
        aria-label={t('projects.items.dismissBanner', 'Dismiss')}
        className="rounded p-1 text-indigo-800 hover:bg-indigo-100 focus:outline-hidden focus-visible:ring-2 focus-visible:ring-indigo-500 pointer-coarse:min-h-11 pointer-coarse:min-w-11 dark:text-indigo-200 dark:hover:bg-indigo-900/60"
      >
        <Icon name="x-mark" size="sm" aria-hidden="true" />
      </button>
    </div>
  );
}
