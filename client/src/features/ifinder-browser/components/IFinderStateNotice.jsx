// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import Icon from '../../../shared/components/Icon';
import { PRIMARY_BUTTON_CLASS, SECONDARY_BUTTON_CLASS } from './buttonClasses';
import { ERROR_TEXT_CLASS } from './toneClasses';
import { knownNoticeKind, NOTICES, noticeTitleOf, supportLineOf } from '../errorStates';

const TONES = Object.freeze({
  error: {
    box: 'border-red-200 bg-red-50 dark:border-red-800 dark:bg-red-900/20', // palette-ok: no token has red-50 with red-900 at 20 % (bg-danger-subtle is 30 %) or the red-200/red-800 edge
    icon: 'exclamation-triangle',
    iconClass: ERROR_TEXT_CLASS
  },
  warning: {
    box: 'border-amber-200 bg-warning-subtle dark:border-amber-800', // palette-ok: no token has the amber-200/amber-800 edge
    icon: 'exclamation-triangle',
    iconClass: 'text-amber-700 dark:text-amber-300' // palette-ok: no token has amber-700/amber-300 (text-warning is amber-700/amber-400)
  },
  info: {
    box: 'border-subtle-strong bg-surface-muted dark:bg-surface-muted/40',
    icon: 'information-circle',
    iconClass: 'text-fg-secondary'
  }
});

/**
 * Seconds left until a rate-limited search may run again, counting down.
 *
 * @param {number} seconds
 * @returns {number}
 */
function useCountdown(seconds) {
  const [left, setLeft] = useState(seconds);
  const [from, setFrom] = useState(seconds);
  if (from !== seconds) {
    setFrom(seconds);
    setLeft(seconds);
  }
  useEffect(() => {
    if (left <= 0) return undefined;
    const timer = setTimeout(() => setLeft(value => value - 1), 1000);
    return () => clearTimeout(timer);
  }, [left]);
  return left;
}

/**
 * A state of the browser that replaces or tops the results (frontend.md
 * 1.11; mockup s7): iFinder unreachable, no profiles, no grant, a timeout, a
 * rate limit, a profile taken away, …
 *
 * The text comes from the notice kind (`errorStates.js`), chosen by the
 * problem's code. The server's `detail` and the error's `message` are never
 * shown. A server error shows the code, the time and, when the server sent
 * one, the request id in small monospace text for support. "Try again" waits
 * out `Retry-After`; at 0 s the title says "Try again now".
 *
 * Status is icon plus words; colour is never the only signal. The notice is
 * not a live region (K15): the browser announces its title through
 * `useAnnounce` when it appears.
 *
 * A notice with an `action` (`NOTICES`) offers its remedy as the first
 * button, "Remove the filter" or "Use the default sort", when the caller
 * passes `onAction`; the button calls `onAction(notice.action)`.
 *
 * A kind the notice does not know renders as "unavailable" (`knownNoticeKind`).
 *
 * @param {Object} props
 * @param {string} props.kind - A key of `NOTICES`.
 * @param {import('../contract').IFinderBrowserError|null} [props.error]
 * @param {Object} [props.params] - Interpolation values (`profile`, `fallback`).
 * @param {number} [props.selectionCount=0]
 * @param {() => void} [props.onRetry]
 * @param {() => void} [props.onUploadInstead] - "Upload files instead" (`onRequestTab('upload')`).
 * @param {(action: 'removeFilter'|'resetSort') => void} [props.onAction] - The notice's remedy.
 * @returns {JSX.Element}
 */
export default function IFinderStateNotice({
  kind,
  error = null,
  params = {},
  selectionCount = 0,
  onRetry,
  onUploadInstead,
  onAction
}) {
  const { t, i18n } = useTranslation();
  const shownKind = knownNoticeKind(kind);
  const notice = NOTICES[shownKind];
  const tone = TONES[notice.tone];
  const waitSeconds = useCountdown(shownKind === 'rateLimited' ? (error?.retryAfter ?? 0) : 0);
  const [seenAt] = useState(() => new Date());
  const values = { count: selectionCount, seconds: Math.max(waitSeconds, 0), ...params };
  const remedy = notice.action && onAction ? notice : null;
  const hasButtons =
    Boolean(remedy) || (notice.retry && onRetry) || (notice.uploadInstead && onUploadInstead);

  return (
    <div className={`flex gap-3 rounded-md border p-4 ${tone.box}`} data-notice={shownKind}>
      <Icon
        name={tone.icon}
        size="md"
        className={`shrink-0 ${tone.iconClass}`}
        aria-hidden="true"
      />
      <div className="min-w-0 flex-1 space-y-2">
        <p className="font-semibold text-fg">{noticeTitleOf(shownKind, values, t)}</p>
        {notice.bodyKey && <p className="text-sm text-fg-secondary">{t(notice.bodyKey, values)}</p>}
        {hasButtons && (
          <div className="flex flex-wrap gap-2">
            {remedy && (
              <button
                type="button"
                onClick={() => onAction(remedy.action)}
                className={`px-3 py-1.5 ${PRIMARY_BUTTON_CLASS}`}
              >
                {t(remedy.actionKey)}
              </button>
            )}
            {notice.retry && onRetry && (
              <button
                type="button"
                onClick={onRetry}
                disabled={waitSeconds > 0}
                className={`inline-flex items-center gap-1 px-3 py-1.5 ${PRIMARY_BUTTON_CLASS}`}
              >
                <Icon name="arrow-path" size="sm" aria-hidden="true" />
                {t('ifinderBrowser.states.retry')}
              </button>
            )}
            {notice.uploadInstead && onUploadInstead && (
              <button
                type="button"
                onClick={onUploadInstead}
                className={`px-3 py-1.5 ${SECONDARY_BUTTON_CLASS}`}
              >
                {t('ifinderBrowser.states.uploadInstead')}
              </button>
            )}
          </div>
        )}
        {notice.showCode && error && (
          <p className="font-mono text-xs text-fg-secondary">
            {supportLineOf(error, seenAt, i18n.language, t)}
          </p>
        )}
      </div>
    </div>
  );
}
