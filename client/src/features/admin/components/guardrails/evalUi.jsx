// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useTranslation } from 'react-i18next';
import { getLocalizedContent } from '../../../../utils/localizeContent';

/**
 * Pieces of guardrail evaluation (#4433) the pages share: numbers as
 * percentages, the name of a kind, of a set and of a run state.
 */

/** A share as a whole percentage, or "n/a" when there is nothing to divide by. */
export function percent(value, t) {
  if (typeof value !== 'number' || Number.isNaN(value)) {
    return t('admin.guardrails.evaluation.na', 'n/a');
  }
  return `${Math.round(value * 100)} %`;
}

/** The name of a finding kind: "IBANs", "Names", or an admin's own label. */
export function kindLabel(kind, t) {
  if (typeof kind === 'string' && kind.startsWith('custom:')) {
    return t('admin.guardrails.evaluation.customKind', 'Own pattern "{{label}}"', {
      label: kind.slice(7)
    });
  }
  return t(`admin.guardrails.kind.${kind}`, kind);
}

/** The name of a set in the UI language. */
export function setName(set, language) {
  if (!set) return '';
  return getLocalizedContent(set.name, language) || set.id;
}

/** Badge colours per run state; the state is always written out too. */
const STATE_TONE = {
  queued: 'bg-surface-muted text-fg-muted',
  running: 'bg-info-subtle text-info',
  done: 'bg-success-subtle text-success',
  failed: 'bg-danger-subtle text-danger',
  cancelled: 'bg-surface-muted text-fg-muted',
  interrupted: 'bg-warning-subtle text-warning'
};

export function RunStateBadge({ state }) {
  const { t } = useTranslation();
  return (
    <span
      className={`inline-flex items-center rounded-full px-2 py-0.5 text-xs font-medium ${
        STATE_TONE[state] || STATE_TONE.queued
      }`}
      data-testid="eval-run-state"
    >
      {t(`admin.guardrails.evaluation.state.${state}`, state)}
    </span>
  );
}

/** What a detector of a run measured, in words. */
export function detectorLabel(detector, { guardrails = [], language, t }) {
  const snapshot = detector?.snapshot || {};
  if (snapshot.type === 'guardrail') {
    const guardrail = guardrails.find(g => g.id === snapshot.guardrailId);
    const name = getLocalizedContent(guardrail?.name, language) || snapshot.guardrailId;
    return t('admin.guardrails.evaluation.detector.guardrail', 'Guardrail "{{name}}"', { name });
  }
  if (snapshot.type === 'builtin') {
    return t('admin.guardrails.evaluation.detector.builtin', 'Built-in patterns: {{kinds}}', {
      kinds: (snapshot.patterns || []).map(kind => kindLabel(kind, t)).join(', ')
    });
  }
  if (snapshot.type === 'entities') {
    return t(
      snapshot.service
        ? 'admin.guardrails.evaluation.entityService'
        : 'admin.guardrails.evaluation.entityModel',
      snapshot.service ? 'NER service "{{name}}"' : 'Entity model "{{name}}"',
      { name: snapshot.name || snapshot.model }
    );
  }
  if (snapshot.type === 'wordlist' || snapshot.type === 'regex') {
    return t(`admin.guardrails.evaluation.detector.${snapshot.type}`, '{{label}}', {
      label: snapshot.label
    });
  }
  return detector?.key || '';
}

/** Detector types an evaluation can measure (the server's pattern types and entity models). */
export const EVALUATED_TYPES = new Set(['builtin', 'regex', 'wordlist', 'entities']);

/** Whether an evaluation can measure a guardrail: it has a pattern detector or an entity model. */
export const canEvaluate = guardrail =>
  (guardrail?.detectors || []).some(detector => EVALUATED_TYPES.has(detector?.type));

/** Whether a run is still going. */
export const isActiveRun = run => run?.state === 'queued' || run?.state === 'running';

/** Languages of own sample texts, as the server accepts them. */
export const SET_LANGUAGES = ['de', 'en', 'fr', 'es', 'it', 'nl', 'other'];

/** The name of a set language. */
export function languageLabel(language, t) {
  return t(`admin.guardrails.evaluation.language.${language}`, language);
}

/** Whether a set is the admin's own (can be changed and deleted). */
export const isOwnSet = set => Boolean(set) && set.shipped === false;

/**
 * One problem of a set file or the editor, in words: where (line or text
 * number, field) and what is wrong. The server never sends the text itself.
 *
 * @param {{line: number, path: string, code: string}} problem
 * @param {Function} t
 * @param {{unit?: 'line'|'text'}} [options] - A file counts lines, the editor texts
 */
export function importProblemText(problem, t, { unit = 'line' } = {}) {
  const what = t(`admin.guardrails.evaluation.problem.${problem.code}`, problem.code);
  if (!problem.line) return what;
  const where =
    unit === 'text'
      ? t('admin.guardrails.evaluation.problemText', 'Text {{line}}', { line: problem.line })
      : t('admin.guardrails.evaluation.problemLine', 'Line {{line}}', { line: problem.line });
  const field = problem.path ? ` (${problem.path})` : '';
  return `${where}${field}: ${what}`;
}

/**
 * The problems an import or a save was refused with, as a list; nothing when
 * the error has none.
 *
 * @param {Object} props
 * @param {Object} props.error - The request's error
 * @param {'line'|'text'} [props.unit]
 */
export function ImportProblems({ error, unit = 'line' }) {
  const { t } = useTranslation();
  const problems = error?.response?.data?.details?.errors;
  if (!Array.isArray(problems) || problems.length === 0) return null;
  const total = error.response.data.details.errorCount || problems.length;
  return (
    <div className="mt-2 text-sm" data-testid="eval-set-problems">
      <ul className="list-disc space-y-1 pl-5">
        {problems.map(problem => (
          <li key={`${problem.line}:${problem.path}:${problem.code}`}>
            {importProblemText(problem, t, { unit })}
          </li>
        ))}
      </ul>
      {total > problems.length && (
        <p className="mt-1 text-fg-muted">
          {t('admin.guardrails.evaluation.moreProblems', {
            count: total - problems.length,
            defaultValue: 'And {{count}} more problems.'
          })}
        </p>
      )}
    </div>
  );
}
