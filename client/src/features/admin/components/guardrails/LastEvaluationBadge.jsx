// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import Icon from '../../../../shared/components/Icon';
import { percent } from './evalUi';

/**
 * The newest evaluation result of a guardrail (#4433): precision and recall on
 * an evaluation set, marked *Stale* when its detectors changed since. Shown in
 * the guardrail list and in the confirmation before a guardrail starts to warn
 * or block; there, a guardrail without a result gets a link to evaluate it
 * first.
 *
 * @param {Object} props
 * @param {string} props.guardrailId
 * @param {Object|null|undefined} props.result - From `fetchLastEvalResult`: `null` when never
 *   evaluated, `undefined` while loading
 * @param {'row'|'confirm'} [props.variant='row']
 * @param {boolean} [props.canEvaluate=true] - False for a guardrail with no pattern detector,
 *   which an evaluation cannot measure: no "Evaluate first" link then
 */
export default function LastEvaluationBadge({
  guardrailId,
  result,
  variant = 'row',
  canEvaluate = true
}) {
  const { t } = useTranslation();
  if (result === undefined) return null;
  const evaluateHref = `/admin/guardrails/evaluation?guardrail=${encodeURIComponent(guardrailId)}`;
  if (result === null) {
    if (variant !== 'confirm' || !canEvaluate) return null;
    return (
      <p className="text-sm text-fg-muted" data-testid="last-evaluation-none">
        {t(
          'admin.guardrails.evaluation.badge.none',
          'This guardrail was never measured on sample texts.'
        )}{' '}
        <Link to={evaluateHref} className="font-medium underline hover:no-underline">
          {t('admin.guardrails.evaluation.badge.evaluateFirst', 'Evaluate first')}
        </Link>
      </p>
    );
  }
  const { overall = {}, stale, runId, errors = 0 } = result;
  const numbers = t(
    'admin.guardrails.evaluation.badge.numbers',
    'Precision {{precision}}, recall {{recall}}',
    { precision: percent(overall.precision, t), recall: percent(overall.recall, t) }
  );
  return (
    <span
      className={`inline-flex flex-wrap items-center gap-1.5 ${
        variant === 'confirm' ? 'text-sm' : 'text-xs'
      } text-fg-muted`}
      data-testid="last-evaluation"
    >
      <Icon name="beaker" size="sm" />
      <Link
        to={`/admin/guardrails/evaluation/runs/${encodeURIComponent(runId)}`}
        className="underline hover:no-underline"
      >
        {t('admin.guardrails.evaluation.badge.label', 'Last evaluation')}
      </Link>
      <span>{numbers}</span>
      {errors > 0 && (
        <span className="rounded-full bg-warning-subtle px-2 py-0.5 text-xs font-medium text-warning">
          {t('admin.guardrails.evaluation.badge.incomplete', {
            count: errors,
            defaultValue: 'Incomplete: {{count}} texts not checked'
          })}
        </span>
      )}
      {stale && (
        <span
          className="rounded-full bg-warning-subtle px-2 py-0.5 text-xs font-medium text-warning"
          title={t(
            'admin.guardrails.evaluation.badge.staleHint',
            'The detectors changed after this evaluation. Run it again.'
          )}
        >
          {t('admin.guardrails.evaluation.badge.stale', 'Stale')}
        </span>
      )}
    </span>
  );
}
