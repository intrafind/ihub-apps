// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { formFieldsFromSchema } from '../../../admin/components/integrations/actionTestForm';
import { inputTitle } from './stepCatalog';
import { JsonObjectField, LinesField, NumberField, SelectField, TextField } from './stepFields';
import { typeOfSchema } from './stepValues';

/** Whether a stored value is the result of a step. */
const isRef = value => Boolean(value) && typeof value === 'object' && 'ref' in value;

/** Whether an input takes a list of texts or numbers, which is typed one per line. */
function isLinesField(property) {
  if (typeOfSchema(property) !== 'array') return false;
  return ['string', 'number', 'integer'].includes(typeOfSchema(property.items));
}

/** A union with null, as many MCP servers write an optional input, as what it is besides null. */
function withoutNull(property) {
  const union = property?.anyOf ?? property?.oneOf;
  if (!Array.isArray(union)) return property;
  const left = union.filter(entry => entry?.type !== 'null');
  if (left.length !== 1) return property;
  const { anyOf: _anyOf, oneOf: _oneOf, ...rest } = property;
  return { ...left[0], ...rest };
}

/** The control for a value typed in. */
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
      return isLinesField(property) ? (
        <LinesField
          {...common}
          numeric={typeOfSchema(property.items) !== 'string'}
          value={value}
          onChange={entries => onChange(entries.length ? entries : undefined)}
        />
      ) : (
        <JsonObjectField {...common} anyValue value={value} onChange={onChange} />
      );
  }
}

/** One input of an action: typed in, or the result of an earlier step. */
function ActionInput({ field, property, value, onChange, pick, hasChoices }) {
  const { t } = useTranslation();
  const lines = field.kind === 'json' && isLinesField(property);
  const asJson = field.kind === 'json' && !lines;
  // Only for an empty input: a value says itself where it comes from. What
  // would have to be typed as JSON starts as the result of a step.
  const [fromStep, setFromStep] = useState(() => isRef(value) || asJson);
  const label = property?.i18nKey
    ? t(property.i18nKey, inputTitle(field.name, property))
    : inputTitle(field.name, property);
  const description = property?.i18nHint ? t(property.i18nHint) : field.description;
  const hint = [
    description,
    lines && t('workflows.stepEditor.actionInputs.onePerLine', 'One entry per line.'),
    asJson && t('workflows.stepEditor.actionInputs.asJson', 'A fixed value is written as JSON.')
  ]
    .filter(Boolean)
    .join(' ');
  const ref = value === undefined ? fromStep : isRef(value);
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
      {(hasChoices || ref || asJson) && (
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
  const properties = Object.fromEntries(
    Object.entries(parameters.properties || {}).map(([name, entry]) => [name, withoutNull(entry)])
  );
  const fields = formFieldsFromSchema({ ...parameters, properties });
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
          property={properties[field.name]}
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
