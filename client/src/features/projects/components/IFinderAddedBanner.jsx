// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useTranslation } from 'react-i18next';
import Icon from '../../../shared/components/Icon';

/**
 * The banner's colours: a primary tint with its own text (primary-950 on
 * primary-50, primary-100 on primary-950 at 40 % in dark mode), as the
 * browser's restore note, with a primary-200/primary-800 edge.
 */
const BANNER_CLASS =
  'border-indigo-200 bg-indigo-50 text-indigo-950 dark:border-indigo-800 dark:bg-indigo-950/40 dark:text-indigo-100'; // palette-ok: no token has these pairs (bg-primary-subtle is primary-900 at 30 % in dark mode)

/** Undo and Show: primary-700 text, primary-300 in dark mode, as the browser's link buttons. */
const LINK_TEXT_CLASS = 'text-indigo-700 dark:text-indigo-300'; // palette-ok: no token has primary-700/primary-300 (text-primary-fg is primary-600/primary-400)

/** The dismiss button on the tint: primary-800 icon, primary-100 hover; primary-200 and primary-900 at 60 % in dark mode. */
const DISMISS_CLASS =
  'text-indigo-800 hover:bg-indigo-100 dark:text-indigo-200 dark:hover:bg-indigo-900/60'; // palette-ok: no token has these pairs on the banner's tint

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
  const linkClass = `rounded px-2 py-1 font-medium underline-offset-2 hover:underline focus:outline-hidden focus-visible:ring-2 focus-visible:ring-focus disabled:opacity-50 pointer-coarse:min-h-11 ${LINK_TEXT_CLASS}`;
  return (
    <div
      data-testid="ifinder-added-banner"
      className={`mb-3 flex flex-wrap items-center gap-2 rounded-lg border px-3 py-2 text-sm ${BANNER_CLASS}`}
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
        className={`rounded p-1 focus:outline-hidden focus-visible:ring-2 focus-visible:ring-focus pointer-coarse:min-h-11 pointer-coarse:min-w-11 ${DISMISS_CLASS}`}
      >
        <Icon name="x-mark" size="sm" aria-hidden="true" />
      </button>
    </div>
  );
}
