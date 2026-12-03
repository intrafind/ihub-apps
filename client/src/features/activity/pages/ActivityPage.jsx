// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useEffect, useId, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import Icon from '../../../shared/components/Icon';
import { useAnnounce } from '../../../shared/announce/AnnouncerProvider';
import { useNow } from '../../tasks/hooks/useScheduledTasks';
import ActivityRow from '../components/ActivityRow';
import { markStopping, PAGE_POLL_MS, useMyActivity } from '../hooks/useMyActivity';
import { rowTitle, rowsOf } from '../activityFormat';

/**
 * One section of the page: an `<h2>` with its count, then its rows.
 *
 * @param {Object} props
 * @param {string} props.label
 * @param {Object[]} props.rows
 * @param {string|null} [props.empty] - Shown when there is no row; without it the section is left out
 * @param {string} [props.emptyTestId] - The test id of the text shown when there is no row
 * @param {string} props.testId
 * @param {Object} props.rowProps - Passed to every row
 */
function ActivitySection({ label, rows, empty = null, emptyTestId, testId, rowProps }) {
  const headingId = useId();
  if (rows.length === 0 && !empty) return null;
  return (
    <section aria-labelledby={headingId} className="mt-8" data-testid={testId}>
      <h2
        id={headingId}
        className="flex items-center gap-2 text-lg font-semibold text-gray-900 dark:text-gray-100"
      >
        <span>{label}</span>
        <span
          className="inline-flex min-w-[1.5rem] justify-center rounded-full bg-gray-100 dark:bg-gray-800 px-2 py-0.5 text-sm font-medium text-gray-800 dark:text-gray-200"
          data-testid={`${testId}-count`}
        >
          {rows.length}
        </span>
      </h2>
      {rows.length === 0 ? (
        <p className="mt-3 text-sm text-gray-600 dark:text-gray-400" data-testid={emptyTestId}>
          {empty}
        </p>
      ) : (
        <ul className="mt-3 divide-y divide-gray-200 dark:divide-gray-700 rounded-lg border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-900 px-4 py-4">
          {rows.map(row => (
            <ActivityRow key={row.runId} row={row} {...rowProps} />
          ))}
        </ul>
      )}
    </section>
  );
}

/**
 * `/activity` — the signed-in person's own running and waiting work: what
 * needs them (an approval, a question, a run that stopped and waits for their
 * choice) and what is running, across chats and scheduled tasks. A row opens
 * the chat or task where it is answered; the page answers nothing itself.
 * Asks every 10 s while it is open and the tab is visible.
 *
 * @returns {JSX.Element}
 */
export default function ActivityPage() {
  const { t } = useTranslation();
  const announce = useAnnounce();
  const now = useNow(30_000);
  const { items, loaded, error, refresh } = useMyActivity({ pollMs: PAGE_POLL_MS });
  const needsYou = rowsOf(items, 'needs_you');
  const running = rowsOf(items, 'running');

  // Say once when something new needs the person, not on the first load.
  const seenRef = useRef(null);
  useEffect(() => {
    if (!loaded || error) return;
    const ids = new Set(needsYou.map(row => row.runId));
    if (seenRef.current) {
      const added = needsYou.filter(row => !seenRef.current.has(row.runId));
      if (added.length === 1) {
        announce(
          t('activity.announce.needsYou', '{{title}} needs you.', { title: rowTitle(t, added[0]) })
        );
      } else if (added.length > 1) {
        announce(
          t('activity.announce.needsYouMany', '{{count}} more things need you.', {
            count: added.length
          })
        );
      }
    }
    seenRef.current = ids;
  }, [announce, error, loaded, needsYou, t]);

  // A failed load is said once through the page's live region, not by a second one.
  const failed = loaded && Boolean(error);
  useEffect(() => {
    if (failed) announce(t('activity.error', 'Activity could not be loaded.'));
  }, [announce, failed, t]);

  const rowProps = {
    now,
    onRetry: refresh,
    // Marked at once; the next answer of the server says how it stands (one
    // asked before the stop cannot take the mark back, see `markStopping`).
    onStopped: runId => {
      markStopping(runId);
      refresh();
    }
  };
  const nothing = loaded && !error && items.length === 0;

  return (
    <div className="min-h-full px-4 sm:px-6 py-8">
      <div className="max-w-4xl mx-auto">
        <h1 className="text-2xl font-semibold text-gray-900 dark:text-gray-100">
          {t('activity.title', 'Activity')}
        </h1>
        <p className="mt-1 text-sm text-gray-600 dark:text-gray-400">
          {t(
            'activity.intro',
            'What runs for you and what waits for you, across your chats and scheduled tasks. A row opens the chat or task it belongs to.'
          )}
        </p>

        {!loaded && (
          <div className="mt-8" aria-busy="true" data-testid="activity-loading">
            <p className="text-sm text-gray-600 dark:text-gray-400">
              {t('activity.loading', 'Loading activity…')}
            </p>
            <div className="mt-3 space-y-3" aria-hidden="true">
              {[0, 1, 2].map(index => (
                <div
                  key={index}
                  className="h-16 rounded-lg bg-gray-100 dark:bg-gray-800 motion-safe:animate-pulse"
                />
              ))}
            </div>
          </div>
        )}

        {loaded && error && (
          <div
            className="mt-8 flex flex-wrap items-center gap-3 rounded-lg border border-red-200 dark:border-red-800 bg-red-50 dark:bg-red-900/20 p-4 text-sm text-red-800 dark:text-red-200"
            data-testid="activity-error"
          >
            <Icon name="exclamation-triangle" size="sm" />
            <span className="flex-1 min-w-0">
              {t('activity.error', 'Activity could not be loaded.')}
            </span>
            <button
              type="button"
              onClick={refresh}
              className="rounded-md border border-red-300 dark:border-red-700 bg-white dark:bg-gray-900 px-3 py-1.5 font-medium text-red-800 dark:text-red-200 hover:bg-red-50 dark:hover:bg-gray-800 focus:outline-hidden focus-visible:ring-2 focus-visible:ring-red-500"
            >
              {t('activity.retry', 'Try again')}
            </button>
          </div>
        )}

        {loaded && !error && (
          <>
            <ActivitySection
              label={t('activity.sections.needsYou', 'Needs you')}
              rows={needsYou}
              empty={t('activity.empty.needsYou', 'Nothing needs you.')}
              testId="activity-needs-you"
              rowProps={rowProps}
            />
            {/* Both sections are always there, each with its count, so a
                heading always says whether something runs. */}
            <ActivitySection
              label={t('activity.sections.running', 'Running')}
              rows={running}
              empty={
                nothing
                  ? t(
                      'activity.empty.all',
                      'Nothing is running. Answers that go on without you and your scheduled tasks appear here while they run.'
                    )
                  : t('activity.empty.running', 'Nothing is running.')
              }
              emptyTestId={nothing ? 'activity-empty' : 'activity-running-empty'}
              testId="activity-running"
              rowProps={rowProps}
            />
          </>
        )}
      </div>
    </div>
  );
}
