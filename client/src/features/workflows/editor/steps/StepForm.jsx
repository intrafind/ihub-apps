// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useTranslation } from 'react-i18next';
import { stepTitle } from '../../steps/stepLabels';
import { listOf } from './stepListModel';
import { readsOfSimpleStep, simpleKindKey } from './simpleSteps';
import StepResultPicker from './StepResultPicker';
import {
  CheckboxField,
  FIELD_LABEL_CLASS,
  JsonObjectField,
  ListField,
  NumberField,
  SelectField,
  TextField
} from './stepFields';

/**
 * The form of one step of a version 2 workflow, per kind: the fields a step
 * needs first, then a collapsed "Options" section. A reference is picked with
 * {@link StepResultPicker}, never typed. Shared by the step list (PR 69) and
 * the flow editor (PR 69a).
 *
 * @module features/workflows/editor/steps/StepForm
 */

/** The text of a title in the reader's language; a plain string as it is. */
function localText(value, language) {
  if (typeof value === 'string') return value;
  if (value && typeof value === 'object') return value[language] ?? value.en ?? '';
  return '';
}

/** A title written back in the shape it had: a string, or one text per language. */
function withLocalText(old, text, language) {
  if (old && typeof old === 'object') {
    const next = { ...old, [language in old ? language : 'en']: text };
    return Object.values(next).some(Boolean) ? next : undefined;
  }
  return text || undefined;
}

/** Sets a field; undefined, '' and an empty list remove it. */
function setField(step, field, value) {
  const next = { ...step };
  if (value === undefined || value === '' || (Array.isArray(value) && value.length === 0)) {
    delete next[field];
  } else next[field] = value;
  return next;
}

/**
 * Named values a prompt or a template sees, each the result of a step. Write
 * result stores a plain reference, the other kinds `{ ref }`.
 */
function VariablesField({ step, onChange, field = 'variables', pick, plain = false }) {
  const { t } = useTranslation();
  const entries = Object.entries(step[field] || {});
  const refOf = value => (typeof value === 'string' ? value : value?.ref) || '';
  const write = rows => {
    const next = {};
    for (const [name, ref] of rows) next[name] = plain ? ref : { ref };
    onChange(setField(step, field, Object.keys(next).length ? next : undefined));
  };
  return (
    <ListField
      label={t('workflows.stepEditor.fields.variables', 'Values it uses')}
      hint={t(
        'workflows.stepEditor.hints.variables',
        'Each value gets a name. Write the name in double braces in the text, such as {{example}}.',
        { example: '{{topic}}' }
      )}
      items={entries.map(([name, value]) => [name, refOf(value)])}
      onChange={write}
      newItem={() => [`value${entries.length + 1}`, '']}
      addLabel={t('workflows.stepEditor.addVariable', 'Add a value')}
      renderRow={([name, ref], change, index) => (
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
          <TextField
            label={t('workflows.stepEditor.fields.variableName', 'Name {{number}}', {
              number: index + 1
            })}
            value={name}
            onChange={text => change([text.replace(/[^A-Za-z0-9_-]/g, ''), ref])}
          />
          {pick(
            t('workflows.stepEditor.fields.variableValue', 'Value {{number}}', {
              number: index + 1
            }),
            ref,
            next => change([name, next])
          )}
        </div>
      )}
    />
  );
}

/** The inputs a person fills in when the workflow starts. */
function StartInputsField({ step, onChange }) {
  const { t, i18n } = useTranslation();
  const entries = Object.entries(step.inputs || {});
  const write = rows =>
    onChange(setField(step, 'inputs', rows.length ? Object.fromEntries(rows) : undefined));
  const types = ['text', 'lines', 'number', 'boolean', 'select', 'files'].map(type => [
    type,
    t(`workflows.stepEditor.inputTypes.${type}`, type)
  ]);
  return (
    <ListField
      label={t('workflows.stepEditor.fields.inputs', 'What the person starting it fills in')}
      items={entries}
      onChange={write}
      newItem={() => [`input${entries.length + 1}`, { type: 'text' }]}
      addLabel={t('workflows.stepEditor.addInput', 'Add an input')}
      renderRow={([name, input], change, index) => (
        <div className="grid grid-cols-1 gap-2 rounded-control border border-line p-2 sm:grid-cols-2">
          <TextField
            label={t('workflows.stepEditor.fields.inputName', 'Name {{number}}', {
              number: index + 1
            })}
            hint={t(
              'workflows.stepEditor.hints.inputName',
              'Letters and digits. Steps use the input by this name.'
            )}
            value={name}
            onChange={text => change([text.replace(/[^A-Za-z0-9_-]/g, ''), input])}
          />
          <TextField
            label={t('workflows.stepEditor.fields.inputLabel', 'Label')}
            value={localText(input.label, i18n.language)}
            onChange={text =>
              change([
                name,
                setField(input, 'label', withLocalText(input.label, text, i18n.language))
              ])
            }
          />
          <SelectField
            label={t('workflows.stepEditor.fields.inputType', 'Type')}
            value={input.type}
            options={types}
            onChange={type =>
              change([
                name,
                type === 'select'
                  ? { ...input, type, options: input.options || [''] }
                  : setField({ ...input, type }, 'options', undefined)
              ])
            }
          />
          <div className="flex items-end pb-1.5">
            <CheckboxField
              label={t('workflows.stepEditor.fields.inputRequired', 'Required')}
              value={input.required}
              onChange={required =>
                change([name, setField(input, 'required', required || undefined)])
              }
            />
          </div>
          {input.type === 'select' && (
            <div className="sm:col-span-2">
              <TextField
                label={t('workflows.stepEditor.fields.inputOptions', 'Choices, one per line')}
                rows={3}
                value={(input.options || []).join('\n')}
                onChange={text => change([name, { ...input, options: text.split('\n') }])}
              />
            </div>
          )}
        </div>
      )}
    />
  );
}

/** A list of fixed texts and step results, such as the searches of Find documents. */
function ValueListField({ label, items, onChange, pick, addLabel }) {
  const { t } = useTranslation();
  return (
    <ListField
      label={label}
      items={items}
      onChange={onChange}
      newItem={() => ''}
      addLabel={addLabel}
      renderRow={(entry, change, index) => {
        const isRef = entry && typeof entry === 'object';
        return (
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-[10rem_1fr]">
            <SelectField
              label={t('workflows.stepEditor.fields.valueKind', 'Entry {{number}}', {
                number: index + 1
              })}
              value={isRef ? 'ref' : 'text'}
              options={[
                ['text', t('workflows.stepEditor.valueKinds.text', 'Text')],
                ['ref', t('workflows.stepEditor.valueKinds.ref', 'Result of a step')]
              ]}
              onChange={kind => change(kind === 'ref' ? { ref: '' } : '')}
            />
            {isRef ? (
              pick(t('workflows.stepEditor.fields.value', 'Value'), entry.ref, ref =>
                change({ ref })
              )
            ) : (
              <TextField
                label={t('workflows.stepEditor.fields.value', 'Value')}
                value={entry}
                onChange={change}
              />
            )}
          </div>
        );
      }}
    />
  );
}

const OPERATORS = ['exists', 'equals', 'notEquals', 'contains', 'greater', 'less'];

/** A Branch condition: one comparison of a step result with a value. */
function ConditionField({ value, onChange, pick }) {
  const { t } = useTranslation();
  const operator = value && typeof value === 'object' ? Object.keys(value)[0] : undefined;
  const operands = operator === 'exists' ? [value.exists] : value?.[operator];
  const simple =
    OPERATORS.includes(operator) &&
    (operator === 'exists' || Array.isArray(operands)) &&
    operands[0] &&
    typeof operands[0] === 'object' &&
    typeof operands[0].ref === 'string' &&
    (operator === 'exists' || typeof operands[1] !== 'object' || operands[1] === null);
  if (!simple) {
    return (
      <JsonObjectField
        label={t('workflows.stepEditor.fields.when', 'Condition')}
        hint={t(
          'workflows.stepEditor.hints.whenComplex',
          'This condition combines several comparisons and is edited as JSON.'
        )}
        value={value}
        onChange={onChange}
        required
      />
    );
  }
  const ref = operands[0].ref;
  const compared = operator === 'exists' ? '' : (operands[1] ?? '');
  const build = (nextOperator, nextRef, nextValue) => {
    if (nextOperator === 'exists') return { exists: { ref: nextRef } };
    let typed = nextValue;
    if (nextOperator === 'greater' || nextOperator === 'less') typed = Number(nextValue) || 0;
    else if (nextValue === 'true' || nextValue === 'false') typed = nextValue === 'true';
    return { [nextOperator]: [{ ref: nextRef }, typed] };
  };
  return (
    <fieldset className="space-y-2">
      <legend className={FIELD_LABEL_CLASS}>
        {t('workflows.stepEditor.fields.when', 'Condition')}
      </legend>
      {pick(t('workflows.stepEditor.fields.whenValue', 'This result'), ref, next =>
        onChange(build(operator, next, String(compared)))
      )}
      <SelectField
        label={t('workflows.stepEditor.fields.whenOperator', 'Holds when it')}
        value={operator}
        options={OPERATORS.map(entry => [
          entry,
          t(`workflows.stepEditor.operators.${entry}`, entry)
        ])}
        onChange={next => onChange(build(next || 'exists', ref, String(compared)))}
      />
      {operator !== 'exists' && (
        <TextField
          label={t('workflows.stepEditor.fields.whenCompared', 'Value to compare with')}
          value={String(compared)}
          onChange={text => onChange(build(operator, ref, text))}
        />
      )}
    </fieldset>
  );
}

/** The steps a Branch arm runs: a choice among the steps below the Branch in its list. */
function ArmField({ label, step, field, workflow, onChange }) {
  const { t, i18n } = useTranslation();
  const list = listOf(workflow.steps, step.parent ?? null);
  const below = list.slice(list.findIndex(entry => entry.id === step.id) + 1);
  const other = field === 'ifTrue' ? 'ifFalse' : 'ifTrue';
  const chosen = new Set(step[field] || []);
  if (!below.length) {
    return (
      <p className="text-xs text-fg-muted">
        {t(
          'workflows.stepEditor.hints.armEmpty',
          'Add the steps this Branch chooses between below it first.'
        )}
      </p>
    );
  }
  return (
    <fieldset>
      <legend className={FIELD_LABEL_CLASS}>{label}</legend>
      <div className="space-y-1">
        {below.map(entry => (
          <CheckboxField
            key={entry.id}
            label={stepTitle(t, entry, i18n.language)}
            value={chosen.has(entry.id)}
            onChange={on => {
              const ids = below
                .map(candidate => candidate.id)
                .filter(id => (id === entry.id ? on : chosen.has(id)));
              // An empty true arm stays an empty list; an empty false arm is left out.
              const emptyArm = field === 'ifTrue' ? [] : undefined;
              let next = setField(step, field, ids.length ? ids : emptyArm);
              if (on && (step[other] || []).includes(entry.id)) {
                const rest = step[other].filter(id => id !== entry.id);
                next = setField(next, other, rest.length || other === 'ifTrue' ? rest : undefined);
              }
              onChange(next);
            }}
          />
        ))}
      </div>
    </fieldset>
  );
}

/** The collapsed section with the fields most steps leave as they are. */
function Options({ children }) {
  const { t } = useTranslation();
  return (
    <details className="rounded-control border border-line p-2">
      <summary className="cursor-pointer text-sm font-medium text-fg-secondary">
        {t('workflows.stepEditor.options', 'Options')}
      </summary>
      <div className="mt-2 space-y-3">{children}</div>
    </details>
  );
}

/**
 * The form of one step.
 *
 * @param {Object} props
 * @param {Object} props.step
 * @param {Object} props.workflow - The whole workflow, for what the step can use.
 * @param {Array<Object>} props.choices - From `referencesFor(workflow, step.id)`.
 * @param {(step: Object) => void} props.onChange - Receives the whole step.
 * @param {boolean} [props.simple=false] - A personal workflow's simple view: Find documents, For
 *   each and the Agent steps in words, their references written by the editor.
 * @param {boolean} [props.report=false] - The step is a Write a report step (simple view only).
 */
function StepForm({ step, workflow, choices, onChange, simple = false, report = false }) {
  const { t, i18n } = useTranslation();
  const language = i18n.language;
  const stepsById = new Map(workflow.steps.map(entry => [entry.id, entry]));
  const set = (field, value) => onChange(setField(step, field, value));
  const label = (key, fallback) => t(`workflows.stepEditor.fields.${key}`, fallback);
  const hint = (key, fallback) => t(`workflows.stepEditor.hints.${key}`, fallback);
  const pick = (pickLabel, value, change, extra = {}) => (
    <StepResultPicker
      label={pickLabel}
      value={value}
      onChange={change}
      choices={choices}
      stepsById={stepsById}
      {...extra}
    />
  );
  // `labelKey` names the label where one field reads differently per kind.
  const text = (field, fallback, { labelKey = field, ...extra } = {}) => (
    <TextField
      label={label(labelKey, fallback)}
      value={step[field]}
      onChange={v => set(field, v)}
      {...extra}
    />
  );
  const number = (field, fallback, min, max, labelKey = field) => (
    <NumberField
      label={label(labelKey, fallback)}
      value={step[field]}
      min={min}
      max={max}
      onChange={v => set(field, v)}
    />
  );
  const onItemError = (
    <SelectField
      label={label('onItemError', 'If one item fails')}
      value={step.onItemError || 'fail'}
      options={[
        ['fail', t('workflows.steps.values.onItemErrorFail', 'Stop the workflow')],
        ['skip', t('workflows.steps.values.onItemErrorSkip', 'Note it and go on')]
      ]}
      onChange={v => set('onItemError', v === 'fail' ? undefined : v)}
    />
  );
  const model = text('model', 'Model', {
    hint: hint('model', 'Empty: the default model of the installation.')
  });
  const variables = <VariablesField step={step} onChange={onChange} pick={pick} />;

  /** What a simple step reads, in words. */
  const readsLine = () => {
    const words = readsOfSimpleStep(step).map(reference => {
      const [root, id] = reference.split('.');
      if (root === 'input') {
        return t('workflows.simpleSteps.reads.input', 'what is entered for “{{name}}”', {
          name: id
        });
      }
      if (root === 'item') return t('workflows.simpleSteps.reads.entry', 'the current entry');
      const source = stepsById.get(id);
      if (!source) return id;
      const key = simpleKindKey(workflow, source);
      const name =
        localText(source.title, language) ||
        (key ? t(`workflows.simpleSteps.kinds.${key}`) : stepTitle(t, source, language));
      return `“${name}”`;
    });
    return (
      <p className="text-xs text-fg-muted" data-testid="simple-step-reads">
        {words.length
          ? t('workflows.simpleSteps.reads.list', 'Uses: {{list}}.', { list: words.join(', ') })
          : t('workflows.simpleSteps.reads.none', 'Uses the answers of the steps above, if any.')}
      </p>
    );
  };

  /** The fields of the simple view, or null for a kind it shows in full. */
  const simpleFields = () => {
    switch (step.kind) {
      case 'agent-step':
        return (
          <>
            <TextField
              label={
                report
                  ? t('workflows.simpleSteps.fields.report', 'What should the report contain?')
                  : t('workflows.simpleSteps.fields.task', 'What should the assistant do?')
              }
              rows={5}
              required
              value={step.instructions}
              onChange={v => set('instructions', v)}
            />
            {readsLine()}
            <Options>{model}</Options>
          </>
        );
      case 'find-documents': {
        const query = step.queries?.[0];
        return (
          <>
            <TextField
              label={t('workflows.simpleSteps.fields.lookFor', 'What should it look for?')}
              hint={t(
                'workflows.simpleSteps.hints.lookFor',
                'Search words, as you would type them into the search.'
              )}
              required
              value={typeof query === 'string' ? query : ''}
              onChange={v => set('queries', [v, ...(step.queries || []).slice(1)])}
            />
            <Options>
              {number('limit', 'At most this many documents', 1, 10000, 'limitDocuments')}
              {text('source', 'Where to search')}
            </Options>
          </>
        );
      }
      case 'for-each':
        return (
          <>
            {step.items ? (
              readsLine()
            ) : (
              <p className="text-sm text-warning" data-testid="simple-for-each-missing">
                {t(
                  'workflows.simpleSteps.hints.forEachNothing',
                  'Add a step above it that finds documents, or a Start input that is a list.'
                )}
              </p>
            )}
            <Options>
              {number('limit', 'At most this many entries', 1, 1000, 'limitEntries')}
              {onItemError}
            </Options>
          </>
        );
      default:
        return null;
    }
  };

  const fields = () => {
    if (simple) {
      const shown = simpleFields();
      if (shown) return shown;
    }
    switch (step.kind) {
      case 'start':
        return <StartInputsField step={step} onChange={onChange} />;
      case 'agent-step':
        return (
          <>
            {text('instructions', 'What the step does', {
              rows: 6,
              required: true,
              labelKey: 'task'
            })}
            {variables}
            <Options>
              {text('system', 'Role of the model', { rows: 3 })}
              {model}
              <TextField
                label={label('tools', 'Tools it may use, separated by commas')}
                value={(step.tools || []).join(', ')}
                onChange={v =>
                  set(
                    'tools',
                    v
                      .split(',')
                      .map(entry => entry.trim())
                      .filter(Boolean)
                  )
                }
              />
              <CheckboxField
                label={label('freshContext', 'Run on its own, with a fresh context')}
                value={step.freshContext}
                onChange={v => set('freshContext', v || undefined)}
              />
              <JsonObjectField
                label={label('outputSchema', 'Shape of the data it returns (JSON schema)')}
                value={step.outputSchema}
                onChange={v => set('outputSchema', v)}
              />
            </Options>
          </>
        );
      case 'find-documents':
        return (
          <>
            {text('source', 'Where to search', { required: true })}
            <ValueListField
              label={label('queries', 'What to search for')}
              items={step.queries || []}
              onChange={v => set('queries', v)}
              pick={pick}
              addLabel={t('workflows.stepEditor.addQuery', 'Add a search')}
            />
            <Options>
              {number('limit', 'At most this many documents', 1, 10000, 'limitDocuments')}
              <SelectField
                label={label('content', 'What to read of each document')}
                value={step.content || 'none'}
                options={[
                  [
                    'none',
                    t('workflows.stepEditor.contentValues.none', 'Only the title and the link')
                  ],
                  ['snippet', t('workflows.steps.values.contentSnippet', 'A snippet')],
                  ['full', t('workflows.steps.values.contentFull', 'The whole text')]
                ]}
                onChange={v => set('content', v === 'none' ? undefined : v)}
              />
              {model}
            </Options>
          </>
        );
      case 'extract':
        return (
          <>
            {pick(
              label('documents', 'Documents to read'),
              step.documents,
              v => set('documents', v),
              {
                required: true
              }
            )}
            {text('instructions', 'What to take out of each document', {
              rows: 6,
              required: true,
              labelKey: 'extractInstructions'
            })}
            <JsonObjectField
              label={label('schema', 'Shape of each record (JSON schema)')}
              hint={hint('schema', 'The fields each document gives, such as a summary and a date.')}
              value={step.schema}
              onChange={v => set('schema', v)}
              required
            />
            {variables}
            <Options>
              {text('system', 'Role of the model', { rows: 3 })}
              {text('quotes', 'Where the quotes sit in a record', {
                hint: hint(
                  'quotes',
                  'Such as quotes[].text. Each quote is checked against the document.'
                )
              })}
              {number('maxChars', 'Read at most this many characters', 1, 10000000)}
              {number('limit', 'At most this many documents', 1, 1000, 'limitDocuments')}
              {onItemError}
              {number('retries', 'Tries again', 0, 3)}
              {model}
            </Options>
          </>
        );
      case 'for-each':
        return (
          <>
            {pick(label('items', 'Go through'), step.items, v => set('items', v), {
              required: true,
              hint: hint('items', 'The steps inside run once for each entry of this list.')
            })}
            <Options>
              {number('parallel', 'At the same time', 1, 8)}
              {number('limit', 'At most this many entries', 1, 1000, 'limitEntries')}
              {onItemError}
              {number('retries', 'Tries again', 0, 3)}
            </Options>
          </>
        );
      case 'check':
        return (
          <>
            {pick(label('target', 'What to check'), step.target, v => set('target', v), {
              required: true
            })}
            <ListField
              label={label('criteria', 'Criteria')}
              items={(step.criteria || []).map(entry =>
                typeof entry === 'string' ? entry : entry.text
              )}
              onChange={v => set('criteria', v)}
              newItem={() => ''}
              addLabel={t('workflows.stepEditor.addCriterion', 'Add a criterion')}
              renderRow={(entry, change, index) => (
                <TextField
                  label={t('workflows.stepEditor.fields.criterion', 'Criterion {{number}}', {
                    number: index + 1
                  })}
                  value={entry}
                  onChange={change}
                />
              )}
            />
            <Options>
              {number('rounds', 'Revisions after a failed check', 0, 2)}
              {text('instructions', 'How to check', { rows: 3, labelKey: 'checkInstructions' })}
              {model}
            </Options>
          </>
        );
      case 'ask-person':
        return (
          <>
            {text('question', 'Question', { rows: 3, required: true })}
            <SelectField
              label={label('answer', 'Answer')}
              value={step.answer || 'text'}
              options={[
                ['text', t('workflows.steps.values.answerText', 'Free text')],
                ['confirm', t('workflows.steps.values.answerConfirm', 'Yes or no')],
                ['choice', t('workflows.steps.values.answerChoice', 'A choice')]
              ]}
              onChange={v => {
                const next = setField(step, 'answer', v === 'text' ? undefined : v);
                onChange(
                  v === 'choice'
                    ? { ...next, options: step.options || [{ value: 'yes', label: 'Yes' }] }
                    : setField(next, 'options', undefined)
                );
              }}
            />
            {step.answer === 'choice' && (
              <ListField
                label={label('choices', 'Choices')}
                items={step.options || []}
                onChange={v => set('options', v)}
                newItem={() => ({ value: `choice${(step.options || []).length + 1}`, label: '' })}
                addLabel={t('workflows.stepEditor.addChoice', 'Add a choice')}
                renderRow={(entry, change, index) => (
                  <>
                    <TextField
                      label={t('workflows.stepEditor.fields.choice', 'Choice {{number}}', {
                        number: index + 1
                      })}
                      value={localText(entry.label, language)}
                      onChange={v =>
                        change({
                          ...entry,
                          label: withLocalText(entry.label, v, language) ?? ''
                        })
                      }
                    />
                    {/* A choice that cannot be undone is confirmed before it is sent. */}
                    <CheckboxField
                      label={t(
                        'workflows.stepEditor.fields.choiceConfirm',
                        'Ask the person to confirm this choice'
                      )}
                      value={entry.confirm}
                      onChange={v => {
                        const { confirm: _confirm, ...rest } = entry;
                        change(v ? { ...rest, confirm: true } : rest);
                      }}
                    />
                  </>
                )}
              />
            )}
            {variables}
          </>
        );
      case 'branch':
        return (
          <>
            <ConditionField value={step.when} onChange={v => set('when', v)} pick={pick} />
            <ArmField
              label={label('ifTrue', 'If it holds, run')}
              step={step}
              field="ifTrue"
              workflow={workflow}
              onChange={onChange}
            />
            <ArmField
              label={label('ifFalse', 'Otherwise run')}
              step={step}
              field="ifFalse"
              workflow={workflow}
              onChange={onChange}
            />
          </>
        );
      case 'action':
        return (
          <>
            {text('action', 'Action', {
              required: true,
              hint: hint('action', 'An action of a connected system, such as jira.create-issue.')
            })}
            <VariablesField step={step} onChange={onChange} pick={pick} field="with" />
            <Options>
              <SelectField
                label={label('onError', 'If it fails')}
                value={step.onError || 'fail'}
                options={[
                  ['fail', t('workflows.steps.values.onItemErrorFail', 'Stop the workflow')],
                  ['empty', t('workflows.steps.values.onErrorEmpty', 'Go on without a result')]
                ]}
                onChange={v => set('onError', v === 'fail' ? undefined : v)}
              />
            </Options>
          </>
        );
      case 'write-result':
        return (
          <>
            {text('name', 'File name', { required: true })}
            {text('template', 'Text of the result', {
              rows: 8,
              required: true,
              mono: true,
              hint: hint(
                'template',
                'Write the text. Put a value in double braces, such as {{example}}.'
              )
            })}
            <VariablesField step={step} onChange={onChange} pick={pick} plain />
            <Options>
              <SelectField
                label={label('format', 'Format')}
                value={step.format || 'markdown'}
                options={[
                  ['markdown', 'Markdown'],
                  ['text', t('workflows.stepEditor.formats.text', 'Plain text')],
                  ['json', 'JSON']
                ]}
                onChange={v => set('format', v)}
              />
            </Options>
          </>
        );
      default:
        return null;
    }
  };

  return (
    <div className="space-y-3">
      <TextField
        label={label('title', 'Title')}
        hint={hint('title', 'Empty: the name of the kind.')}
        value={localText(step.title, language)}
        onChange={v => set('title', withLocalText(step.title, v, language))}
      />
      {fields()}
    </div>
  );
}

export default StepForm;
