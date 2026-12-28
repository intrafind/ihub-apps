// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useTranslation } from 'react-i18next';

/**
 * The progress of a For each in the run view: one row with a bar and the
 * counts ("180 of 240 done, 3 failed"), however many items there are, and the
 * items that failed under it, each with its number, its label, the step it
 * failed at and why. The server counts (`GET /api/runs/{runId}/plan`).
 *
 * @param {Object} props
 * @param {Object} props.step - A plan step with `progress` (with `round` and `maxRounds` while
 *   a For each of one item repeats), `failedItems` and `failedItemsMore`.
 */
function ForEachRunRow({ step }) {
  const { t } = useTranslation();
  const progress = step?.progress;
  if (!progress) return null;
  const { total, done, failed, running = 0, waiting = 0, skipped = 0 } = progress;
  const failedItems = Array.isArray(step.failedItems) ? step.failedItems : [];
  const more = step.failedItemsMore || 0;
  // Items over the limit stay empty in the bar: it is full only when every item was worked through.
  const all = total + skipped;
  const share = value => (all > 0 ? `${Math.round((value / all) * 1000) / 10}%` : '0%');
  const { round, maxRounds } = progress;
  const counts = [
    // One item worked on round by round ("until it holds"): which round runs.
    round && maxRounds
      ? t('workflows.forEachRun.round', 'Round {{round}} of at most {{maxRounds}}', {
          round,
          maxRounds
        })
      : t('workflows.forEachRun.done', '{{done}} of {{total}} done', { done, total }),
    failed > 0 && t('workflows.forEachRun.failed', '{{count}} failed', { count: failed }),
    running > 0 && t('workflows.forEachRun.running', '{{count}} running', { count: running }),
    waiting > 0 && t('workflows.forEachRun.waiting', '{{count}} waiting', { count: waiting }),
    skipped > 0 &&
      t('workflows.forEachRun.skipped', '{{count}} left out by the limit', { count: skipped })
  ].filter(Boolean);
  const listId = `for-each-failed-${step.id}`;

  return (
    <div className="mt-1.5 ml-9" data-testid={`for-each-row-${step.id}`}>
      <div
        role="progressbar"
        aria-label={t('workflows.forEachRun.label', 'Items of {{title}}', { title: step.title })}
        aria-valuemin={0}
        aria-valuemax={all}
        aria-valuenow={done}
        aria-valuetext={counts.join(', ')}
        className="flex h-1.5 w-full overflow-hidden rounded-full bg-track"
      >
        <span className="h-full bg-success" style={{ width: share(done - failed) }} />
        <span className="h-full bg-danger" style={{ width: share(failed) }} />
      </div>
      <p className="mt-1 text-xs text-fg-muted-strong tabular-nums">{counts.join(' · ')}</p>
      {failedItems.length > 0 && (
        <details className="mt-1 group">
          <summary className="cursor-pointer text-xs font-medium text-danger">
            {t('workflows.forEachRun.showFailed', 'Show the failed items ({{count}})', {
              count: failed
            })}
          </summary>
          <ul id={listId} className="mt-1 space-y-1 border-l border-line pl-3">
            {failedItems.map(item => (
              <li key={item.number} className="text-xs">
                <span className="font-medium text-fg">
                  {item.label
                    ? t('workflows.forEachRun.itemNamed', 'Item {{number}}: {{label}}', {
                        number: item.number,
                        label: item.label
                      })
                    : t('workflows.forEachRun.item', 'Item {{number}}', { number: item.number })}
                </span>
                {item.stepTitle && (
                  <span className="text-fg-muted">
                    {' '}
                    {t('workflows.forEachRun.at', 'at “{{step}}”', { step: item.stepTitle })}
                  </span>
                )}
                {item.message && (
                  <span className="block wrap-break-word text-fg-muted-strong">{item.message}</span>
                )}
              </li>
            ))}
            {more > 0 && (
              <li className="text-xs text-fg-muted">
                {t('workflows.forEachRun.more', 'and {{count}} more', { count: more })}
              </li>
            )}
          </ul>
        </details>
      )}
    </div>
  );
}

export default ForEachRunRow;
