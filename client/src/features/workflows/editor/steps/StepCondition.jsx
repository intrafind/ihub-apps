// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  FIELD_LABEL_CLASS,
  JsonObjectField,
  ListField,
  SMALL_BUTTON_CLASS,
  SelectField,
  TextField
} from './stepFields';
import { localText } from './stepText';
import { knownValuesOf, typeOfSchema } from './stepValues';

const OPERATORS = ['exists', 'equals', 'notEquals', 'contains', 'greater', 'less'];

/** The operators that make sense for a result, by its type. */
function operatorsFor(schema) {
  if (knownValuesOf(schema)) return ['exists', 'equals', 'notEquals'];
  switch (typeOfSchema(schema)) {
    case 'number':
    case 'integer':
      return ['exists', 'equals', 'notEquals', 'greater', 'less'];
    case 'string':
      return ['exists', 'equals', 'notEquals', 'contains'];
    case 'array':
      return ['exists', 'contains'];
    case 'object':
      return ['exists'];
    default:
      return OPERATORS;
  }
}

const isNumeric = operator => operator === 'greater' || operator === 'less';

/** One comparison as `{ operator, ref, compared }`, or null when it is anything else. */
function comparisonOf(value) {
  const operator = value && typeof value === 'object' ? Object.keys(value)[0] : undefined;
  if (!OPERATORS.includes(operator)) return null;
  const operands = operator === 'exists' ? [value.exists] : value[operator];
  if (!Array.isArray(operands) || typeof operands[0]?.ref !== 'string') return null;
  const compared = operands[1];
  if (operator !== 'exists' && typeof compared === 'object' && compared !== null) return null;
  return { operator, ref: operands[0].ref, compared };
}

/**
 * A comparison as it is stored. The compared value keeps its type when only
 * the result or the operator changes; a comparison by size needs a number.
 */
function comparison(operator, ref, value) {
  if (operator === 'exists') return { exists: { ref } };
  let typed = value === undefined ? '' : value;
  if (isNumeric(operator) && typeof typed !== 'number') {
    const parsed = Number(typed);
    typed = typed !== '' && Number.isFinite(parsed) ? parsed : 0;
  }
  return { [operator]: [{ ref }, typed] };
}

/** The type a compared value is written in. */
function typeOfCompared(value) {
  if (typeof value === 'number') return 'number';
  if (typeof value === 'boolean') return 'boolean';
  return 'text';
}

/** The words of a value a result is known to have. */
function valueLabel(t, language, schema, { value, label }) {
  if (value === true) return t('workflows.stepEditor.comparedTypes.yes', 'Yes');
  if (value === false) return t('workflows.stepEditor.comparedTypes.no', 'No');
  if (schema.check) return t(`workflows.stepEditor.verdicts.${value}`, value);
  return localText(label, language) || String(value);
}

/**
 * The value a comparison is made with. A result whose values are known is
 * compared with one of them, picked from a list; any other with a text, a
 * number or yes/no. A number is typed into a draft and written once it reads
 * as one, so `0.8` or `-1` can be typed.
 */
function ComparedValueField({ value, numeric, schema, onChange }) {
  const { t, i18n } = useTranslation();
  const type = numeric ? 'number' : typeOfCompared(value);
  const [draft, setDraft] = useState(value === undefined || value === null ? '' : String(value));
  useEffect(() => {
    setDraft(current =>
      type === 'number' && Number(current) === value
        ? current
        : value === undefined || value === null
          ? ''
          : String(value)
    );
  }, [value, type]);
  const label = t('workflows.stepEditor.fields.whenCompared', 'Value to compare with');
  const known = numeric ? null : knownValuesOf(schema);
  if (known) {
    const index = known.findIndex(entry => entry.value === value);
    const stale = index < 0 && value !== '' && value !== undefined && value !== null;
    return (
      <SelectField
        label={label}
        required
        value={index < 0 ? (stale ? 'stored' : '') : String(index)}
        options={[
          ['', t('workflows.stepEditor.chooseValue', 'Choose a value…')],
          ...(stale ? [['stored', String(value)]] : []),
          ...known.map((entry, at) => [String(at), valueLabel(t, i18n.language, schema, entry)])
        ]}
        onChange={next => {
          if (next !== 'stored') onChange(next === undefined ? '' : known[Number(next)].value);
        }}
      />
    );
  }
  return (
    <div className={numeric ? undefined : 'grid grid-cols-1 gap-2 sm:grid-cols-[10rem_1fr]'}>
      {!numeric && (
        <SelectField
          label={t('workflows.stepEditor.fields.whenType', 'Compare as')}
          value={type}
          options={[
            ['text', t('workflows.stepEditor.comparedTypes.text', 'Text')],
            ['number', t('workflows.stepEditor.comparedTypes.number', 'Number')],
            ['boolean', t('workflows.stepEditor.comparedTypes.boolean', 'Yes or no')]
          ]}
          onChange={next => {
            if (next === 'boolean') onChange(true);
            else if (next === 'number')
              onChange(Number.isFinite(Number(draft)) ? Number(draft) : 0);
            else onChange(draft);
          }}
        />
      )}
      {type === 'boolean' ? (
        <SelectField
          label={label}
          value={value ? 'true' : 'false'}
          options={[
            ['true', t('workflows.stepEditor.comparedTypes.yes', 'Yes')],
            ['false', t('workflows.stepEditor.comparedTypes.no', 'No')]
          ]}
          onChange={next => onChange(next === 'true')}
        />
      ) : (
        <TextField
          label={label}
          value={draft}
          invalid={type === 'number' && !Number.isFinite(Number(draft))}
          onChange={text => {
            setDraft(text);
            if (type !== 'number') onChange(text);
            else if (text.trim() !== '' && Number.isFinite(Number(text))) onChange(Number(text));
          }}
        />
      )}
    </div>
  );
}

/** One comparison of a step result with a value. */
function ComparisonField({ value, onChange, pick, schemaOf }) {
  const { t } = useTranslation();
  const { operator, ref, compared } = comparisonOf(value);
  const schema = schemaOf(ref);
  const offered = operatorsFor(schema);
  const operators = offered.includes(operator) ? offered : [...offered, operator];
  const pickResult = next => {
    const nextSchema = schemaOf(next);
    // Known values are compared for being one of them, and start unpicked.
    if (next && knownValuesOf(nextSchema)) onChange(comparison('equals', next, ''));
    else onChange(comparison(operator, next, compared));
  };
  return (
    <div className="space-y-2">
      {pick(t('workflows.stepEditor.fields.whenValue', 'This result'), ref, pickResult, {
        required: true
      })}
      <SelectField
        label={t('workflows.stepEditor.fields.whenOperator', 'Holds when it')}
        value={operator}
        options={operators.map(entry => [
          entry,
          t(`workflows.stepEditor.operators.${entry}`, entry)
        ])}
        onChange={next => onChange(comparison(next || 'exists', ref, compared))}
      />
      {operator !== 'exists' && (
        <ComparedValueField
          value={compared}
          numeric={isNumeric(operator)}
          schema={schema}
          onChange={next => onChange({ [operator]: [{ ref }, next] })}
        />
      )}
    </div>
  );
}

const EMPTY_COMPARISON = Object.freeze({ exists: { ref: '' } });

/** The comparisons of a condition with how they combine, or null when they nest deeper. */
function termsOf(value) {
  if (comparisonOf(value)) return { mode: 'and', terms: [value] };
  for (const mode of ['and', 'or']) {
    const terms = value?.[mode];
    if (Array.isArray(terms) && terms.length && terms.every(comparisonOf)) return { mode, terms };
  }
  return null;
}

/**
 * The condition of a Branch or of a repeating For each: one comparison, or several of which all or one
 * must hold. A condition that nests deeper is edited as JSON.
 *
 * @param {Object} props
 * @param {Object} props.value - The step's `when`.
 * @param {(condition: Object) => void} props.onChange
 * @param {Function} props.pick - Renders a result picker: `(label, value, onChange, extra)`.
 * @param {(reference: string) => Object|null} props.schemaOf - What a result looks like.
 * @param {string} [props.label]
 */
function StepCondition({ value, onChange, pick, schemaOf, label: ownLabel }) {
  const { t } = useTranslation();
  const label = ownLabel || t('workflows.stepEditor.fields.when', 'Condition');
  const parts = termsOf(value);
  if (!parts) {
    return (
      <JsonObjectField
        label={label}
        hint={t(
          'workflows.stepEditor.hints.whenComplex',
          'This condition nests several comparisons and is edited as JSON.'
        )}
        value={value}
        onChange={onChange}
        required
      />
    );
  }
  const { mode, terms } = parts;
  const write = (nextMode, next) => {
    if (next.length === 0) onChange(EMPTY_COMPARISON);
    else onChange(next.length === 1 ? next[0] : { [nextMode]: next });
  };
  const addLabel = t('workflows.stepEditor.addCondition', 'Add another condition');
  if (terms.length === 1) {
    return (
      <fieldset className="space-y-2">
        <legend className={FIELD_LABEL_CLASS}>{label}</legend>
        <ComparisonField
          value={terms[0]}
          onChange={next => write(mode, [next])}
          pick={pick}
          schemaOf={schemaOf}
        />
        <button
          type="button"
          className={SMALL_BUTTON_CLASS}
          onClick={() => write(mode, [...terms, EMPTY_COMPARISON])}
        >
          {addLabel}
        </button>
      </fieldset>
    );
  }
  return (
    <div className="space-y-2">
      <SelectField
        label={t('workflows.stepEditor.fields.whenMode', 'The condition holds when')}
        value={mode}
        options={[
          ['and', t('workflows.stepEditor.whenModes.and', 'all of these hold')],
          ['or', t('workflows.stepEditor.whenModes.or', 'at least one of these holds')]
        ]}
        onChange={next => write(next, terms)}
      />
      <ListField
        label={label}
        items={terms}
        onChange={next => write(mode, next)}
        newItem={() => EMPTY_COMPARISON}
        addLabel={addLabel}
        renderRow={(term, change) => (
          <div className="rounded-control border border-line p-2">
            <ComparisonField value={term} onChange={change} pick={pick} schemaOf={schemaOf} />
          </div>
        )}
      />
    </div>
  );
}

export default StepCondition;
