// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useId } from 'react';
import { useTranslation } from 'react-i18next';
import { outputName, referenceLabel, stepTitle } from '../../steps/stepLabels';
import { FIELD_INPUT_CLASS, FIELD_LABEL_CLASS } from './stepFields';

/** The words of a field below a result; the shape a model answered in is not named. */
function fieldLabel(t, path) {
  const names = path[0] === 'data' && path.length > 1 ? path.slice(1) : path;
  return names.map(name => t(`workflows.stepEditor.resultFields.${name}`, name)).join(' → ');
}

/** What one choice reads, in words. */
function choiceLabel(t, choice, stepsById, language) {
  if (choice.kind !== 'step' && choice.kind !== 'previous') {
    const { path } = choice;
    if (!path) {
      return referenceLabel(t, choice.ref, stepsById, language);
    }
    const parent = choice.ref.split('.').slice(0, -path.length).join('.');
    return `${referenceLabel(t, parent, stepsById, language)} → ${fieldLabel(t, path)}`;
  }
  const output = choice.ref.split('.')[3];
  const name = outputName(t, stepsById.get(choice.stepId), output);
  return t('workflows.stepEditor.picker.stepOutput', '{{step}}: {{field}}', {
    step: stepTitle(t, stepsById.get(choice.stepId), language),
    field: !choice.path
      ? name
      : output === 'data'
        ? fieldLabel(t, choice.path)
        : `${name} → ${fieldLabel(t, choice.path)}`
  });
}

/** The groups the choices are listed in. */
function choiceGroups(t, stepsLabel) {
  return [
    ['input', t('workflows.stepEditor.picker.inputs', 'Inputs of the workflow')],
    ['item', t('workflows.stepEditor.picker.item', 'Current item')],
    ['step', stepsLabel || t('workflows.stepEditor.picker.steps', 'Results of earlier steps')],
    ['previous', t('workflows.stepEditor.picker.previous', 'Results of the round before')],
    ['chat', t('workflows.stepEditor.picker.chat', 'The chat it starts from')]
  ];
}

/** The choices as option groups of a select. */
export function ResultOptions({ choices, stepsById, stepsLabel }) {
  const { t, i18n } = useTranslation();
  return choiceGroups(t, stepsLabel).map(([kind, groupLabel]) => {
    const entries = choices.filter(choice => choice.kind === kind);
    if (!entries.length) return null;
    return (
      <optgroup key={kind} label={groupLabel}>
        {entries.map(choice => (
          <option key={choice.ref} value={choice.ref}>
            {choiceLabel(t, choice, stepsById, i18n.language)}
          </option>
        ))}
      </optgroup>
    );
  });
}

/**
 * "Use result of step…": a choice among what a step can read — the inputs of
 * Start, the results of the steps above it, in a For each the item, and the
 * chat the run starts from. The
 * reference is never typed. A stored reference that is not among the choices
 * (a hand-written file) stays selected and is named as it is.
 *
 * @param {Object} props
 * @param {string} props.label - The field's visible label.
 * @param {string} props.value - The reference, such as `steps.find.output.documents`; '' when none.
 * @param {(reference: string) => void} props.onChange
 * @param {Array<{ref: string, kind: string, stepId?: string, path?: string[]}>} props.choices -
 *   From `valueChoicesFor`.
 * @param {Map<string, Object>} props.stepsById
 * @param {string} [props.hint] - A line under the field.
 * @param {string} [props.empty] - The words of the choice of nothing.
 * @param {string} [props.stepsLabel] - The heading of the results, when they are not of earlier steps.
 * @param {boolean} [props.required] - Marks the field; an empty choice stays possible while editing.
 */
function StepResultPicker({
  label,
  value,
  onChange,
  choices,
  stepsById,
  hint,
  required,
  empty,
  stepsLabel
}) {
  const { t, i18n } = useTranslation();
  const id = useId();
  const hintId = useId();
  const language = i18n.language;
  const known = choices.some(choice => choice.ref === value);
  return (
    <div>
      <label htmlFor={id} className={FIELD_LABEL_CLASS}>
        {label}
        {required && <span aria-hidden="true"> *</span>}
      </label>
      <select
        id={id}
        value={value || ''}
        onChange={event => onChange(event.target.value)}
        aria-describedby={hint ? hintId : undefined}
        aria-required={required || undefined}
        className={FIELD_INPUT_CLASS}
      >
        <option value="">
          {empty ?? t('workflows.stepEditor.picker.choose', 'Use result of step…')}
        </option>
        {value && !known && (
          <option value={value}>{referenceLabel(t, value, stepsById, language)}</option>
        )}
        <ResultOptions choices={choices} stepsById={stepsById} stepsLabel={stepsLabel} />
      </select>
      {hint && (
        <p id={hintId} className="mt-0.5 text-xs text-fg-muted">
          {hint}
        </p>
      )}
    </div>
  );
}

export default StepResultPicker;
