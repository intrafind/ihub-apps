// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import Icon from '../../../shared/components/Icon';
import { formatTokenCount } from '../../admin/utils/tokenStats';
import { localizedText } from '../utils/projectItems';

/**
 * The budget line: the project's share of what a prompt loads in full, and
 * where that budget comes from. The server measures against a model (the user
 * estimate: the user's default model, else the first model they may use; the
 * admin estimate: the platform's default model): 40 % of its context window,
 * capped by the platform limit (`loadAllMaxTokens`) only when an admin set one.
 * `budgetLimitedBy` says which bound won:
 *
 * - `model` names the model ("21 % of the 51.2K tokens GPT-5 (the default
 *   model) loads in full");
 * - `platform` names the admin's limit ("… a prompt may load in full (platform
 *   limit)"), also when there is no model;
 * - `fallback`: no model or no context window and no limit, 50,000 tokens
 *   assumed ("… tokens assumed for a prompt (no model with a known context
 *   window)").
 *
 * @param {(key: string, fallback: string, options: Object) => string} t
 * @param {{share?: number, budgetTokens: number, budgetModel?: {id: string, name?: Object|string}|null,
 *   budgetLimitedBy?: 'model'|'platform'|'fallback'}} estimate - `POST …/estimate`.
 * @param {string} language - For the model's name.
 * @returns {string}
 */
export function budgetTextOf(t, estimate, language) {
  const percent = Math.round((estimate.share || 0) * 100);
  const budget = formatTokenCount(estimate.budgetTokens);
  const model = estimate.budgetModel;
  if (estimate.budgetLimitedBy === 'model' && model) {
    return t(
      'projects.estimate.budgetModel',
      '{{percent}} % of the {{budget}} tokens {{model}} (the default model) loads in full',
      { percent, budget, model: localizedText(model.name, language) || model.id }
    );
  }
  if (estimate.budgetLimitedBy === 'fallback') {
    return t(
      'projects.estimate.budgetFallback',
      '{{percent}} % of the {{budget}} tokens assumed for a prompt (no model with a known context window)',
      { percent, budget }
    );
  }
  return t(
    'projects.estimate.budgetPlatform',
    '{{percent}} % of the {{budget}} tokens a prompt may load in full (platform limit)',
    { percent, budget }
  );
}

/**
 * What a project-level estimate means, in words. `recommendation` is
 * `prompt`, `search` or `unknown`; `reason` says why.
 */
function useVerdictText() {
  const { t } = useTranslation();
  return (recommendation, reason) => {
    switch (`${recommendation}:${reason}`) {
      case 'prompt:comfortable':
        return t(
          'projects.estimate.verdict.comfortable',
          'Put it into the prompt. It fits the budget with room to spare: link it in "always in the prompt" mode (or "auto", which loads it).'
        );
      case 'prompt:tight':
        return t(
          'projects.estimate.verdict.tight',
          'It fits, but takes most of the budget that every linked project shares. Put it into the prompt only when it is the main knowledge of the app; otherwise let the tools search it.'
        );
      case 'search:exceeds':
        return t(
          'projects.estimate.verdict.exceeds',
          'Do not put it into the prompt. It is larger than the budget, so "auto" searches it. Link it in "search with tools" mode and pin only the few documents that must always be present.'
        );
      case 'search:dynamic':
        return t(
          'projects.estimate.verdict.dynamic',
          "Part of this project is a search that runs with the model's terms and is never loaded in full, so the project is searched, not loaded in full."
        );
      case 'search:partial':
        return t(
          'projects.estimate.verdict.partial',
          'At least one source delivered only part of its text, so the project is searched, not loaded in full.'
        );
      case 'unknown:incomplete':
        return t(
          'projects.estimate.verdict.incomplete',
          'Some documents could not be read, so the size is not complete. Fix them and estimate again.'
        );
      case 'unknown:empty':
        return t('projects.estimate.verdict.empty', 'There is no text to measure yet.');
      default:
        return '';
    }
  };
}

const TONE = {
  prompt:
    'bg-green-50 dark:bg-green-900/20 border-green-200 dark:border-green-800 text-green-800 dark:text-green-200',
  search:
    'bg-amber-50 dark:bg-amber-900/20 border-amber-200 dark:border-amber-800 text-amber-800 dark:text-amber-200',
  unknown:
    'bg-gray-50 dark:bg-gray-800 border-gray-200 dark:border-gray-700 text-gray-700 dark:text-gray-300'
};

/**
 * The result of "Estimate tokens" for a project: its size in tokens against
 * the prompt budget (with where the budget comes from, {@link budgetTextOf}),
 * and the recommendation (prompt or search). The per-item advice is a column
 * of the items table.
 *
 * @param {Object} props
 * @param {Object} props.estimate - `POST …/estimate`.
 * @param {() => void} [props.onDismiss]
 * @returns {JSX.Element}
 */
function ProjectEstimatePanel({ estimate, onDismiss }) {
  const { t, i18n } = useTranslation();
  const language = i18n?.language || 'en';
  const verdictText = useVerdictText();
  const ref = useRef(null);
  // A result that lands below the fold would look as if the button did nothing.
  useEffect(() => {
    const reduceMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches;
    ref.current?.scrollIntoView?.({ block: 'nearest', behavior: reduceMotion ? 'auto' : 'smooth' });
  }, [estimate]);
  const tone = TONE[estimate.recommendation] || TONE.unknown;
  const label =
    estimate.recommendation === 'prompt'
      ? t('projects.estimate.recommendation.prompt', 'Recommendation: in the prompt')
      : estimate.recommendation === 'search'
        ? t('projects.estimate.recommendation.search', 'Recommendation: search with tools')
        : t('projects.estimate.recommendation.unknown', 'No recommendation yet');

  return (
    <section
      ref={ref}
      data-testid="project-estimate"
      role="status"
      aria-label={t('projects.estimate.title', 'Token estimate')}
      className={`rounded-lg border p-4 ${tone}`}
    >
      <div className="flex items-start gap-3">
        <Icon name="chart-bar" size="md" className="mt-0.5 shrink-0" />
        <div className="min-w-0 flex-1">
          <h3 className="text-sm font-semibold">{label}</h3>
          <p className="mt-1 text-sm">
            {t('projects.estimate.total', '~{{tokens}} tokens in total', {
              tokens: formatTokenCount(estimate.tokens)
            })}
            {' · '}
            {budgetTextOf(t, estimate, language)}
          </p>
          <p className="mt-2 text-sm">{verdictText(estimate.recommendation, estimate.reason)}</p>
          {estimate.tokens > 0 && estimate.recommendation === 'prompt' && (
            <p className="mt-2 text-xs">
              {t(
                'projects.estimate.minContext',
                'A model needs a context window of about {{tokens}} tokens to load it in full (the prompt takes at most 40 % of it).',
                { tokens: formatTokenCount(estimate.minContextWindow) }
              )}
            </p>
          )}
          {estimate.unmeasured > 0 && (
            <p className="mt-1 text-xs">
              {t('projects.estimate.unmeasured', {
                count: estimate.unmeasured,
                defaultValue_one: '{{count}} document could not be read and is not counted.',
                defaultValue_other: '{{count}} documents could not be read and are not counted.'
              })}
            </p>
          )}
          <p className="mt-2 text-xs">
            {t(
              'projects.estimate.approximate',
              'An estimate: the model counts its own tokens, within about 10–20 %.'
            )}
          </p>
        </div>
        {onDismiss && (
          <button
            type="button"
            onClick={onDismiss}
            aria-label={t('common.close', 'Close')}
            className="shrink-0 opacity-70 hover:opacity-100"
          >
            <Icon name="x" size="sm" />
          </button>
        )}
      </div>
    </section>
  );
}

export default ProjectEstimatePanel;
