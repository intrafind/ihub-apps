// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useTranslation } from 'react-i18next';
import { percent } from './evalUi';

/**
 * Precision and recall of one detector at each confidence threshold (#4433):
 * an entity model or NER service gives each finding a confidence, and a
 * guardrail that keeps only confident findings invents fewer but misses more.
 * Shown only for a detector whose findings carry a confidence.
 *
 * @param {Object} props
 * @param {Array<{threshold: number, precision: number|null, recall: number|null}>} props.rows
 * @param {string} props.title - The detector's name
 * @param {number|null} [props.minScore] - The model's own minimum: it drops finds
 *   below it, so lower minimums were not measured
 */
export default function EvalThresholdTable({ rows, title, minScore }) {
  const { t } = useTranslation();
  if (!Array.isArray(rows) || rows.length === 0) return null;
  const headingId = `eval-thresholds-${title.replace(/[^a-z0-9]+/gi, '-').toLowerCase()}`;
  return (
    <section
      className="rounded-lg border border-line bg-surface"
      aria-labelledby={headingId}
      data-testid="eval-thresholds"
    >
      <header className="border-b border-line px-4 py-3">
        <h3 id={headingId} className="font-medium text-fg-strong">
          {t('admin.guardrails.evaluation.thresholds.title', 'By confidence: {{detector}}', {
            detector: title
          })}
        </h3>
        <p className="mt-1 max-w-3xl text-sm text-fg-muted">
          {t(
            'admin.guardrails.evaluation.thresholds.hint',
            'The model gives each finding a confidence between 0 and 1. If only findings at or above a minimum count, fewer are invented and more are missed.'
          )}
        </p>
        {typeof minScore === 'number' && minScore > 0 && (
          <p className="mt-1 max-w-3xl text-sm text-fg-muted">
            {t(
              'admin.guardrails.evaluation.thresholds.modelMinimum',
              'This model passes on only findings at or above {{minimum}}, so lower minimums were not measured.',
              { minimum: minScore }
            )}
          </p>
        )}
      </header>
      <div className="overflow-x-auto">
        <table className="min-w-full text-sm">
          <thead>
            <tr className="text-left text-xs uppercase tracking-wide text-fg-muted">
              <th scope="col" className="px-4 py-2 font-medium">
                {t('admin.guardrails.evaluation.thresholds.minimum', 'Minimum confidence')}
              </th>
              <th scope="col" className="px-3 py-2 text-right font-medium">
                {t('admin.guardrails.evaluation.table.precision', 'Precision')}
              </th>
              <th scope="col" className="px-4 py-2 text-right font-medium">
                {t('admin.guardrails.evaluation.table.recall', 'Recall')}
              </th>
            </tr>
          </thead>
          <tbody className="divide-y divide-line">
            {rows.map(row => (
              <tr key={row.threshold}>
                <th scope="row" className="px-4 py-2 text-left font-normal tabular-nums text-fg">
                  {row.threshold.toFixed(1)}
                </th>
                <td className="px-3 py-2 text-right tabular-nums">{percent(row.precision, t)}</td>
                <td className="px-4 py-2 text-right tabular-nums">{percent(row.recall, t)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}
