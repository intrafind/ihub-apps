// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { PartsLine } from './StepLook';
import { ResultOptions } from './StepResultPicker';
import { SMALL_BUTTON_CLASS, TextField } from './stepFields';
import { textParts } from './stepSummary';
import { missingValuesOf, nameOfReference, templateOfValue, uniqueName } from './stepValues';

/**
 * A text a step fills with values, such as the instructions of an Agent step.
 * "Insert a value" lists what the step can read; picking one names the value
 * and writes `{{name}}` where the cursor is, so nobody types the braces. A
 * name in the text without a value is pointed out. Below the text stands how it
 * reads, with the values by their names.
 *
 * @param {Object} props
 * @param {Object} props.step
 * @param {string} props.field - The step field that holds the text.
 * @param {string} props.label
 * @param {(step: Object) => void} props.onChange - Receives the whole step.
 * @param {Array<Object>} props.choices - From `valueChoicesFor`.
 * @param {Map<string, Object>} props.stepsById
 * @param {boolean} [props.plain=false] - The step stores a plain reference (Write result).
 * @param {boolean} [props.template=false] - The text is filled without a model, so a list is
 *   written entry by entry.
 * @param {string} [props.hint]
 * @param {number} [props.rows]
 * @param {boolean} [props.mono]
 */
function StepTextWithValues({
  step,
  field,
  label,
  onChange,
  choices,
  stepsById,
  plain = false,
  template = false,
  hint,
  rows = 6,
  mono
}) {
  const { t, i18n } = useTranslation();
  const inputRef = useRef(null);
  const text = step[field] || '';
  const values = step.variables || {};
  const missing = missingValuesOf(text, values);

  const insert = reference => {
    const known = Object.entries(values).find(
      ([, value]) => (plain ? value : value?.ref) === reference
    );
    const name = known ? known[0] : uniqueName(nameOfReference(reference), Object.keys(values));
    const input = inputRef.current;
    // Before the first focus the cursor stands at the start: then it goes to the end.
    const untouched = !input || (document.activeElement !== input && input.selectionEnd === 0);
    const from = untouched ? text.length : input.selectionStart;
    const to = untouched ? text.length : input.selectionEnd;
    const { schema } = choices.find(choice => choice.ref === reference) || {};
    const written = template ? templateOfValue(name, schema) : `{{${name}}}`;
    onChange({
      ...step,
      [field]: `${text.slice(0, from)}${written}${text.slice(to)}`,
      variables: known ? values : { ...values, [name]: plain ? reference : { ref: reference } }
    });
    // The cursor goes behind the value once the new text is in the field.
    window.requestAnimationFrame(() => {
      if (!inputRef.current) return;
      inputRef.current.focus();
      inputRef.current.setSelectionRange(from + written.length, from + written.length);
    });
  };

  return (
    <div>
      <TextField
        label={label}
        required
        rows={rows}
        mono={mono}
        hint={hint}
        value={step[field]}
        inputRef={inputRef}
        onChange={value => {
          const next = { ...step };
          if (value) next[field] = value;
          else delete next[field];
          onChange(next);
        }}
        action={
          choices.length > 0 && (
            <select
              aria-label={t(
                'workflows.stepEditor.insertValueInto',
                'Insert a value into “{{field}}”',
                {
                  field: label
                }
              )}
              value=""
              onChange={event => event.target.value && insert(event.target.value)}
              className={`${SMALL_BUTTON_CLASS} mb-1 max-w-48`}
            >
              <option value="">{t('workflows.stepEditor.insertValue', 'Insert a value…')}</option>
              <ResultOptions choices={choices} stepsById={stepsById} />
            </select>
          )
        }
      />
      {text.includes('{{') && (
        <p
          className="mt-1 line-clamp-4 text-xs text-fg-secondary"
          data-testid={`text-reads-${field}`}
        >
          {t('workflows.stepEditor.summary.reads', 'Reads as:')}{' '}
          <PartsLine parts={textParts(t, text, values, stepsById, i18n.language)} />
        </p>
      )}
      {missing.length > 0 && (
        <p className="mt-0.5 text-xs text-warning" data-testid={`missing-values-${field}`}>
          {t(
            'workflows.stepEditor.missingValues',
            'Nothing fills {{names}}. Take it out, or use “Insert a value”.',
            { names: missing.map(name => `{{${name}}}`).join(', ') }
          )}
        </p>
      )}
    </div>
  );
}

export default StepTextWithValues;
