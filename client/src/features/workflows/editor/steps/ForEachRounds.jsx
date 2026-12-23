// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useTranslation } from 'react-i18next';
import StepCondition from './StepCondition';
import StepResultPicker from './StepResultPicker';
import { CheckboxField, NumberField } from './stepFields';
import { listOf, usesRounds } from './stepListModel';
import { setField } from './stepText';
import { bodyChoicesFor, schemaOfReference, untilChoicesFor } from './stepValues';

/** What "Repeat" starts from: three rounds, and a condition to fill in. */
const NEW_REPEAT = Object.freeze({ maxRounds: 3, until: { exists: { ref: '' } } });

/**
 * What a For each reads of the steps inside it: the result it collects from
 * each entry, and the condition that ends its repeating. Both are lists of
 * the results inside, so they appear once there is a step inside.
 *
 * @param {Object} props
 * @param {Object} props.step - The For each.
 * @param {Object} props.workflow
 * @param {Map<string, Object>} props.stepsById
 * @param {(step: Object) => void} props.onChange - Receives the whole step.
 */
function ForEachRounds({ step, workflow, stepsById, onChange }) {
  const { t } = useTranslation();
  const { repeat } = step;
  if (!listOf(workflow.steps, step.id).length && !step.collect && !repeat) {
    return (
      <p className="text-xs text-fg-muted">
        {t(
          'workflows.stepEditor.hints.emptyLoop',
          'Add a step inside first. Then choose here what is collected from each entry, and whether the steps repeat.'
        )}
      </p>
    );
  }
  const inUse = Boolean(repeat) && usesRounds(workflow.steps, step.id);
  const setRepeat = (field, value) => onChange({ ...step, repeat: setField(repeat, field, value) });
  const inside = t('workflows.stepEditor.picker.inside', 'Results of the steps inside');
  const pickInside = (label, value, change, extra) => (
    <StepResultPicker
      label={label}
      value={value}
      onChange={change}
      choices={untilChoicesFor(workflow, step)}
      stepsById={stepsById}
      stepsLabel={inside}
      {...extra}
    />
  );
  return (
    <>
      <StepResultPicker
        label={t('workflows.stepEditor.fields.collect', 'Collect from each entry')}
        value={step.collect || ''}
        onChange={value => onChange(setField(step, 'collect', value))}
        choices={bodyChoicesFor(workflow, step)}
        stepsById={stepsById}
        stepsLabel={inside}
        empty={t('workflows.stepEditor.collectLast', 'Everything the last step inside returns')}
        hint={t(
          'workflows.stepEditor.hints.collect',
          'What the steps below get. Lists are joined into one list.'
        )}
      />
      <CheckboxField
        label={t('workflows.stepEditor.fields.repeat', 'Repeat the steps inside for each entry')}
        value={repeat}
        // The steps inside would read a round that no longer exists.
        disabled={inUse}
        hint={
          inUse
            ? t(
                'workflows.stepEditor.hints.repeatInUse',
                'A step inside uses the round or a result of the round before. Change that step first.'
              )
            : t(
                'workflows.stepEditor.hints.repeat',
                'Round by round, until a condition holds. A step inside can use the results of the round before.'
              )
        }
        onChange={on => onChange(setField(step, 'repeat', on ? NEW_REPEAT : undefined))}
      />
      {repeat && (
        <div className="space-y-3 rounded-control border border-line p-2" data-testid="step-repeat">
          <NumberField
            label={t('workflows.stepEditor.fields.maxRounds', 'At most this many rounds')}
            required
            value={repeat.maxRounds}
            min={1}
            max={20}
            onChange={value => setRepeat('maxRounds', value)}
          />
          <StepCondition
            label={t('workflows.stepEditor.fields.until', 'Stop after a round when')}
            value={repeat.until}
            onChange={value => setRepeat('until', value)}
            pick={pickInside}
            schemaOf={reference => schemaOfReference(workflow, reference, step)}
          />
        </div>
      )}
    </>
  );
}

export default ForEachRounds;
