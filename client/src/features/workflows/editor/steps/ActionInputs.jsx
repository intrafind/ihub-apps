// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { formFieldsFromSchema } from '../../../admin/components/integrations/actionTestForm';
import { inputTitle } from './stepCatalog';
import { NumberField, SelectField, TextField } from './stepFields';
import { typeOfSchema } from './stepValues';

/** Whether a stored value is the result of a step. */
const isRef = value => Boolean(value) && typeof value === 'object' && 'ref' in value;

/** Whether an input takes a list of texts or numbers, which is typed one per line. */
function isLinesField(property) {
  if (typeOfSchema(property) !== 'array') return false;
  return ['string', 'number', 'integer'].includes(typeOfSchema(property.items));
}

/** The lines of a list input, in the type its schema wants. */
function linesOf(text, property) {
  const lines = text.split('\n');
  if (typeOfSchema(property.items) === 'string') return lines;
  return lines.map(line => (line.trim() && Number.isFinite(Number(line)) ? Number(line) : line));
}

/** The control for a value typed in, or null when only a step's result fits. */
function FixedValue({ field, property, label, hint, value, onChange }) {
  const { t } = useTranslation();
  const common = { label, hint, required: field.required };
  const notSet = ['', t('workflows.stepEditor.actionInputs.notSet', 'Not set')];
  // A value of a shape the input does not take is shown, so it can be replaced.
  const shown = value !== null && typeof value === 'object' ? JSON.stringify(value) : value;
  switch (field.kind) {
    case 'enum':
      return (
        <SelectField
          {...common}
          value={value === undefined ? '' : String(value)}
          options={[
            notSet,
            ...(value !== undefined && !field.options.includes(value)
              ? [[String(value), String(value)]]
              : []),
            ...field.options.map(option => [String(option), String(option)])
          ]}
          onChange={next =>
            onChange(
              next === undefined
                ? undefined
                : (field.options.find(option => String(option) === next) ?? next)
            )
          }
        />
      );
    case 'boolean':
      return (
        <SelectField
          {...common}
          value={value === undefined ? '' : String(value)}
          options={[
            notSet,
            ['true', t('workflows.stepEditor.comparedTypes.yes', 'Yes')],
            ['false', t('workflows.stepEditor.comparedTypes.no', 'No')]
          ]}
          onChange={next => onChange(next === undefined ? undefined : next === 'true')}
        />
      );
    case 'integer':
    case 'number':
      return (
        <NumberField
          {...common}
          min={property.minimum}
          max={property.maximum}
          step={field.kind === 'number' ? 'any' : undefined}
          value={shown}
          onChange={onChange}
        />
      );
    case 'string':
      return (
        <TextField
          {...common}
          rows={field.multiline ? 4 : undefined}
          value={shown}
          onChange={text => onChange(text || undefined)}
        />
      );
    default:
      return (
        <TextField
          {...common}
          rows={3}
          value={Array.isArray(value) ? value.join('\n') : shown}
          onChange={text => onChange(text ? linesOf(text, property) : undefined)}
        />
      );
  }
}

/** One input of an action: typed in, or the result of an earlier step. */
function ActionInput({ field, property, value, onChange, pick, hasChoices }) {
  const { t } = useTranslation();
  const typable = field.kind !== 'json' || isLinesField(property);
  const [fromStep, setFromStep] = useState(() => isRef(value) || !typable);
  const label = property?.i18nKey
    ? t(property.i18nKey, inputTitle(field.name, property))
    : inputTitle(field.name, property);
  const description = property?.i18nHint ? t(property.i18nHint) : field.description;
  const lines = typable && field.kind === 'json';
  const hint = [
    description,
    lines && t('workflows.stepEditor.actionInputs.onePerLine', 'One entry per line.')
  ]
    .filter(Boolean)
    .join(' ');
  const ref = isRef(value) || fromStep;
  return (
    <div
      data-testid={`action-input-${field.name}`}
      className="grid grid-cols-1 items-start gap-2 sm:grid-cols-[1fr_11rem]"
    >
      {ref ? (
        pick(
          label,
          isRef(value) ? value.ref : '',
          next => onChange(next ? { ref: next } : undefined),
          {
            hint: hint || undefined,
            required: field.required
          }
        )
      ) : (
        <FixedValue
          field={field}
          property={property}
          label={label}
          hint={hint || undefined}
          value={value}
          onChange={onChange}
        />
      )}
      {typable && (hasChoices || ref) && (
        <SelectField
          label={t('workflows.stepEditor.actionInputs.from', 'Where “{{name}}” comes from', {
            name: label
          })}
          value={ref ? 'ref' : 'text'}
          options={[
            ['text', t('workflows.stepEditor.actionInputs.typed', 'Typed in here')],
            ['ref', t('workflows.stepEditor.valueKinds.ref', 'Result of a step')]
          ]}
          onChange={next => {
            setFromStep(next === 'ref');
            if (value !== undefined) onChange(undefined);
          }}
        />
      )}
    </div>
  );
}

/**
 * The inputs of the picked action, one field each, required ones first: with
 * the name, the description and the kind of control its schema gives. A value
 * under a name the action does not have is kept and shown by `renderOthers`.
 *
 * @param {Object} props
 * @param {Object} props.parameters - The JSON schema of what the action takes.
 * @param {Object|undefined} props.values - The step's `with`.
 * @param {(values: Object|undefined) => void} props.onChange
 * @param {Function} props.pick - Renders a result picker: `(label, value, onChange, extra)`.
 * @param {boolean} props.hasChoices - Whether an earlier step gives anything to use.
 */
function ActionInputs({ parameters, values = {}, onChange, pick, hasChoices }) {
  const { t } = useTranslation();
  const fields = formFieldsFromSchema(parameters);
  if (!fields.length) {
    return (
      <p className="text-xs text-fg-muted">
        {t('workflows.stepEditor.actionInputs.none', 'This action needs no input.')}
      </p>
    );
  }
  const set = (name, value) => {
    const next = { ...values };
    if (value === undefined) delete next[name];
    else next[name] = value;
    onChange(Object.keys(next).length ? next : undefined);
  };
  return (
    <fieldset className="space-y-3" data-testid="action-inputs">
      <legend className="mb-2 text-sm font-medium text-fg">
        {t('workflows.stepEditor.actionInputs.title', 'What the action gets')}
      </legend>
      {fields.map(field => (
        <ActionInput
          key={field.name}
          field={field}
          property={parameters.properties[field.name]}
          value={values[field.name]}
          onChange={value => set(field.name, value)}
          pick={pick}
          hasChoices={hasChoices}
        />
      ))}
    </fieldset>
  );
}

export default ActionInputs;
