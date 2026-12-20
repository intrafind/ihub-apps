// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useTranslation } from 'react-i18next';
import { kindLabel, percent } from './evalUi';

/**
 * The result of one detector of an evaluation run (#4433): per kind, how many
 * passages were expected, found right, missed and invented, with precision
 * and recall. The counts are buttons that open the texts behind them. A kind
 * the detector cannot find says "not covered" and is left out of the totals.
 *
 * @param {Object} props
 * @param {Object} props.detector - A detector of a finished run
 * @param {string} props.title
 * @param {(filter: {detector: string, kind?: string, outcome: string}) => void} props.onOpen
 */
export default function EvalResultTable({ detector, title, onOpen }) {
  const { t } = useTranslation();
  const overall = detector?.overall || {};
  const kinds = Object.entries(detector?.byKind || {});

  const countButton = (value, kind, outcome) => {
    if (!value) return <span className="text-fg-muted">0</span>;
    const outcomeLabel = t(`admin.guardrails.evaluation.outcome.${outcome}`, outcome);
    return (
      <button
        type="button"
        className="font-medium text-fg-strong underline decoration-dotted underline-offset-2 hover:decoration-solid"
        onClick={() => onOpen({ detector: detector.key, kind, outcome })}
        aria-label={t(
          'admin.guardrails.evaluation.table.openCount',
          '{{outcome}}: {{count}} for {{kind}}. Show the texts',
          {
            outcome: outcomeLabel,
            count: value,
            kind: kind
              ? kindLabel(kind, t)
              : t('admin.guardrails.evaluation.table.all', 'all kinds')
          }
        )}
      >
        {value}
      </button>
    );
  };

  return (
    <section
      className="rounded-lg border border-line bg-surface"
      aria-label={title}
      data-testid={`eval-result-${detector.key}`}
    >
      <header className="flex flex-wrap items-baseline justify-between gap-2 border-b border-line px-4 py-3">
        <h3 className="font-medium text-fg-strong">{title}</h3>
        <p className="text-sm text-fg-muted">
          {t(
            'admin.guardrails.evaluation.table.summary',
            'Precision {{precision}} · Recall {{recall}} · Characters hidden {{chars}} · Texts that would leak: {{leaking}}',
            {
              precision: percent(overall.precision, t),
              recall: percent(overall.recall, t),
              chars: percent(overall.charsCovered, t),
              leaking: overall.textsLeaking ?? 0
            }
          )}
          {detector.errors > 0 && (
            <span className="ml-2 text-danger">
              {t('admin.guardrails.evaluation.table.errors', {
                count: detector.errors,
                defaultValue: '{{count}} texts failed'
              })}
            </span>
          )}
        </p>
      </header>
      <div className="overflow-x-auto">
        <table className="min-w-full text-sm">
          <thead>
            <tr className="text-left text-xs uppercase tracking-wide text-fg-muted">
              <th scope="col" className="px-4 py-2 font-medium">
                {t('admin.guardrails.evaluation.table.kind', 'Kind')}
              </th>
              <th scope="col" className="px-3 py-2 text-right font-medium">
                {t('admin.guardrails.evaluation.table.expected', 'Expected')}
              </th>
              <th scope="col" className="px-3 py-2 text-right font-medium">
                {t('admin.guardrails.evaluation.outcome.right', 'Right')}
              </th>
              <th scope="col" className="px-3 py-2 text-right font-medium">
                {t('admin.guardrails.evaluation.outcome.missed', 'Missed')}
              </th>
              <th scope="col" className="px-3 py-2 text-right font-medium">
                {t('admin.guardrails.evaluation.outcome.invented', 'Invented')}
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
            {kinds.map(([kind, row]) => (
              <tr key={kind}>
                <th scope="row" className="px-4 py-2 text-left font-normal text-fg">
                  {kindLabel(kind, t)}
                  {row.few && (
                    <span className="block text-xs text-fg-muted">
                      {t(
                        'admin.guardrails.evaluation.table.few',
                        'Few examples: treat as a rough guide'
                      )}
                    </span>
                  )}
                </th>
                <td className="px-3 py-2 text-right tabular-nums">{row.expected ?? 0}</td>
                {row.covered === false ? (
                  <td colSpan={5} className="px-4 py-2 text-right text-fg-muted">
                    {t('admin.guardrails.evaluation.table.notCovered', 'Not covered')}
                  </td>
                ) : (
                  <>
                    <td className="px-3 py-2 text-right tabular-nums">
                      {countButton(row.right, kind, 'right')}
                    </td>
                    <td className="px-3 py-2 text-right tabular-nums">
                      {countButton(row.missed, kind, 'missed')}
                    </td>
                    <td className="px-3 py-2 text-right tabular-nums">
                      {countButton(row.invented, kind, 'invented')}
                    </td>
                    <td className="px-3 py-2 text-right tabular-nums">
                      {percent(row.precision, t)}
                    </td>
                    <td className="px-4 py-2 text-right tabular-nums">{percent(row.recall, t)}</td>
                  </>
                )}
              </tr>
            ))}
          </tbody>
          <tfoot>
            <tr className="border-t border-line font-medium">
              <th scope="row" className="px-4 py-2 text-left">
                {t('admin.guardrails.evaluation.table.total', 'Covered kinds')}
              </th>
              <td className="px-3 py-2 text-right tabular-nums">{overall.expected ?? 0}</td>
              <td className="px-3 py-2 text-right tabular-nums">
                {countButton(overall.right, undefined, 'right')}
              </td>
              <td className="px-3 py-2 text-right tabular-nums">
                {countButton(overall.missed, undefined, 'missed')}
              </td>
              <td className="px-3 py-2 text-right tabular-nums">
                {countButton(overall.invented, undefined, 'invented')}
              </td>
              <td className="px-3 py-2 text-right tabular-nums">{percent(overall.precision, t)}</td>
              <td className="px-4 py-2 text-right tabular-nums">{percent(overall.recall, t)}</td>
            </tr>
          </tfoot>
        </table>
      </div>
    </section>
  );
}
