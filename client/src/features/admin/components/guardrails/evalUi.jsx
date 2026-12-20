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

/** Whether a run is still going. */
/** Detector types an evaluation can measure (the server's pattern types). */
export const EVALUATED_TYPES = new Set(['builtin', 'regex', 'wordlist']);

/** Whether an evaluation can measure a guardrail: it has a pattern detector. */
export const canEvaluate = guardrail =>
  (guardrail?.detectors || []).some(detector => EVALUATED_TYPES.has(detector?.type));

export const isActiveRun = run => run?.state === 'queued' || run?.state === 'running';
