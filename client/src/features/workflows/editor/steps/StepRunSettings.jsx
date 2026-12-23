// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useTranslation } from 'react-i18next';
import { NumberField, TextField } from './stepFields';
import { setField } from './stepText';

/** The kinds whose work with a model the engine stops at `limits`. */
const LIMITED_KINDS = Object.freeze(['agent-step', 'extract', 'check']);

/**
 * How a step runs: the text its run shows, and how long its work with a model
 * may take. A step inside a For each has no text of its own, because the run
 * shows the For each as one row.
 *
 * @param {Object} props
 * @param {Object} props.step
 * @param {(step: Object) => void} props.onChange - Receives the whole step.
 */
function StepRunSettings({ step, onChange }) {
  const { t } = useTranslation();
  const { limits, progress } = step;
  const setLimit = (field, value) => {
    const next = setField(limits, field, value);
    onChange(setField(step, 'limits', Object.keys(next).length ? next : undefined));
  };
  // A text with a condition keeps the condition.
  const conditional = progress && typeof progress === 'object';
  const setText = text =>
    onChange(
      setField(step, 'progress', text && conditional ? { ...progress, message: text } : text)
    );
  return (
    <>
      {LIMITED_KINDS.includes(step.kind) && (
        <>
          <NumberField
            label={t('workflows.stepEditor.fields.timeoutSeconds', 'Stop after this many seconds')}
            hint={t(
              'workflows.stepEditor.hints.timeoutSeconds',
              'The step fails when it takes longer. Empty: the limit of the installation.'
            )}
            value={limits?.timeoutSeconds}
            min={1}
            max={86400}
            onChange={value => setLimit('timeoutSeconds', value)}
          />
          <NumberField
            label={t('workflows.stepEditor.fields.maxTokens', 'Longest answer, in tokens')}
            hint={t(
              'workflows.stepEditor.hints.maxTokens',
              '1,000 tokens are about 750 English words. Empty: the limit of the model.'
            )}
            value={limits?.maxTokens}
            min={1}
            max={1000000}
            onChange={value => setLimit('maxTokens', value)}
          />
        </>
      )}
      {!step.parent && (
        <TextField
          label={t('workflows.stepEditor.fields.progress', 'Text shown while it runs')}
          hint={t(
            'workflows.stepEditor.hints.progress',
            'On the page of the run, below the step. For example: “This can take a few minutes.”'
          )}
          value={conditional ? progress.message : progress}
          onChange={setText}
        />
      )}
    </>
  );
}

export default StepRunSettings;
