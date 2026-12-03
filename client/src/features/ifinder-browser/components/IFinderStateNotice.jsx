// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import Icon from '../../../shared/components/Icon';
import { NOTICES, supportLineOf } from '../errorStates';

const TONES = Object.freeze({
  error: {
    box: 'border-red-200 bg-red-50 dark:border-red-800 dark:bg-red-900/20',
    icon: 'exclamation-triangle',
    iconClass: 'text-red-700 dark:text-red-300'
  },
  warning: {
    box: 'border-amber-200 bg-amber-50 dark:border-amber-800 dark:bg-amber-900/20',
    icon: 'exclamation-triangle',
    iconClass: 'text-amber-700 dark:text-amber-300'
  },
  info: {
    box: 'border-gray-200 bg-gray-50 dark:border-gray-600 dark:bg-gray-700/40',
    icon: 'information-circle',
    iconClass: 'text-gray-700 dark:text-gray-300'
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
 * out `Retry-After`.
 *
 * Status is icon plus words; colour is never the only signal.
 *
 * @param {Object} props
 * @param {keyof NOTICES} props.kind
 * @param {import('../contract').IFinderBrowserError|null} [props.error]
 * @param {Object} [props.params] - Interpolation values (`profile`, `fallback`).
 * @param {number} [props.selectionCount=0]
 * @param {() => void} [props.onRetry]
 * @param {() => void} [props.onUploadInstead] - "Upload files instead" (`onRequestTab('upload')`).
 * @param {Date} [props.at] - When the error was seen.
 * @returns {JSX.Element}
 */
export default function IFinderStateNotice({
  kind,
  error = null,
  params = {},
  selectionCount = 0,
  onRetry,
  onUploadInstead,
  at
}) {
  const { t, i18n } = useTranslation();
  const notice = NOTICES[kind];
  const tone = TONES[notice.tone];
  const waitSeconds = useCountdown(kind === 'rateLimited' ? (error?.retryAfter ?? 0) : 0);
  const [seenAt] = useState(() => at ?? new Date());
  const values = { count: selectionCount, seconds: Math.max(waitSeconds, 0), ...params };

  return (
    <div className={`flex gap-3 rounded-md border p-4 ${tone.box}`} data-notice={kind}>
      <Icon
        name={tone.icon}
        size="md"
        className={`shrink-0 ${tone.iconClass}`}
        aria-hidden="true"
      />
      <div className="min-w-0 flex-1 space-y-2">
        <p className="font-semibold text-gray-900 dark:text-gray-100">
          {t(notice.titleKey, values)}
        </p>
        {notice.bodyKey && (
          <p className="text-sm text-gray-700 dark:text-gray-300">{t(notice.bodyKey, values)}</p>
        )}
        {(notice.retry || (notice.uploadInstead && onUploadInstead)) && (
          <div className="flex flex-wrap gap-2">
            {notice.retry && onRetry && (
              <button
                type="button"
                onClick={onRetry}
                disabled={waitSeconds > 0}
                className="inline-flex items-center gap-1 rounded-md bg-indigo-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-indigo-700 disabled:opacity-60 pointer-coarse:min-h-11 dark:bg-indigo-500 dark:hover:bg-indigo-400"
              >
                <Icon name="arrow-path" size="sm" aria-hidden="true" />
                {t('ifinderBrowser.states.retry')}
              </button>
            )}
            {notice.uploadInstead && onUploadInstead && (
              <button
                type="button"
                onClick={onUploadInstead}
                className="rounded-md border border-gray-500 px-3 py-1.5 text-sm font-medium text-gray-900 hover:bg-gray-50 pointer-coarse:min-h-11 dark:border-gray-400 dark:text-gray-100 dark:hover:bg-gray-700"
              >
                {t('ifinderBrowser.states.uploadInstead')}
              </button>
            )}
          </div>
        )}
        {notice.showCode && error && (
          <p className="font-mono text-xs text-gray-700 dark:text-gray-300">
            {supportLineOf(error, seenAt, i18n.language, t)}
          </p>
        )}
      </div>
    </div>
  );
}
