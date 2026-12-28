// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import NameField from './NameField';
import {
  CheckboxField,
  FIELD_LABEL_CLASS,
  LinesField,
  ListField,
  NumberField,
  SelectField,
  TextField
} from './stepFields';
import { freeName, localText, setField, withLocalText } from './stepText';
import { nameFromText, parsedExample, uniqueName } from './stepValues';

const INPUT_TYPES = [
  'text',
  'lines',
  'number',
  'boolean',
  'select',
  'files',
  'search',
  'project',
  'data'
];

/** The file types offered for a files input; others stay when a workflow names them. */
const FILE_TYPES = ['pdf', 'docx', 'pptx', 'xlsx', 'csv', 'txt', 'md', 'html'];

/** The settings only some types have: another type drops them. */
const TYPE_SETTINGS = ['options', 'default', 'accept', 'maxFiles', 'maxSizeMB', 'example'];

/** An input with another type, without the settings of the old one. */
function withType(input, type) {
  const next = { ...input, type };
  for (const setting of TYPE_SETTINGS) delete next[setting];
  return type === 'select' ? { ...next, options: [] } : next;
}

/** The value an empty field gets, in a control of the input's type; none for files and searches. */
function DefaultField({ input, onChange }) {
  const { t } = useTranslation();
  const label = t('workflows.stepEditor.fields.inputDefault', 'Used when left empty');
  const none = ['', t('workflows.stepEditor.noDefault', 'Nothing')];
  switch (input.type) {
    case 'number':
      return <NumberField label={label} step="any" value={input.default} onChange={onChange} />;
    case 'boolean':
      return (
        <SelectField
          label={label}
          value={input.default === undefined ? '' : String(input.default)}
          options={[
            none,
            ['true', t('workflows.stepEditor.comparedTypes.yes', 'Yes')],
            ['false', t('workflows.stepEditor.comparedTypes.no', 'No')]
          ]}
          onChange={next => onChange(next === undefined ? undefined : next === 'true')}
        />
      );
    case 'select':
      return (
        <SelectField
          label={label}
          value={input.default === undefined ? '' : String(input.default)}
          options={[
            none,
            ...(input.options || [])
              .filter(option => option !== '')
              .map(option => [String(option), String(option)])
          ]}
          onChange={next => onChange((input.options || []).find(option => String(option) === next))}
        />
      );
    case 'text':
      return <TextField label={label} value={input.default} onChange={onChange} />;
    case 'lines':
      return (
        <LinesField
          label={label}
          value={input.default}
          onChange={lines => onChange(lines.length ? lines : undefined)}
        />
      );
    default:
      return null;
  }
}

/** Which files a files input takes, and how many. */
function FileSettings({ input, onChange }) {
  const { t } = useTranslation();
  const accept = input.accept || [];
  const types = [...FILE_TYPES, ...accept.filter(type => !FILE_TYPES.includes(type))];
  return (
    <>
      <fieldset className="sm:col-span-2">
        <legend className={FIELD_LABEL_CLASS}>
          {t('workflows.stepEditor.fields.inputAccept', 'File types; none ticked means any')}
        </legend>
        <div className="flex flex-wrap gap-x-4 gap-y-1">
          {types.map(type => (
            <CheckboxField
              key={type}
              label={type.includes('/') ? type : type.toUpperCase()}
              value={accept.includes(type)}
              onChange={on =>
                onChange(
                  setField(
                    input,
                    'accept',
                    on ? [...accept, type] : accept.filter(entry => entry !== type)
                  )
                )
              }
            />
          ))}
        </div>
      </fieldset>
      <NumberField
        label={t('workflows.stepEditor.fields.inputMaxFiles', 'At most this many files')}
        min={1}
        max={500}
        value={input.maxFiles}
        onChange={value => onChange(setField(input, 'maxFiles', value))}
      />
      <NumberField
        label={t('workflows.stepEditor.fields.inputMaxSize', 'Largest file, in MB')}
        min={1}
        max={1024}
        value={input.maxSizeMB}
        onChange={value => onChange(setField(input, 'maxSizeMB', value))}
      />
    </>
  );
}

/**
 * The inputs a person fills in when the workflow starts. An input is named
 * for the person first; the name the steps and the API use follows that label
 * while the input is new, and stays once the form was closed.
 *
 * @param {Object} props
 * @param {Object} props.step - The Start step.
 * @param {(step: Object) => void} props.onChange - Receives the whole step.
 */
function StartInputs({ step, onChange }) {
  const { t, i18n } = useTranslation();
  // The inputs added here whose name still follows their label.
  const [following, setFollowing] = useState(() => new Set());
  const entries = Object.entries(step.inputs || {});
  const names = entries.map(([name]) => name);
  const write = rows =>
    onChange(setField(step, 'inputs', rows.length ? Object.fromEntries(rows) : undefined));
  const types = INPUT_TYPES.map(type => [type, t(`workflows.stepEditor.inputTypes.${type}`, type)]);
  const setFollow = (from, to) =>
    setFollowing(current => {
      const next = new Set(current);
      if (from) next.delete(from);
      if (to) next.add(to);
      return next;
    });

  return (
    <ListField
      label={t('workflows.stepEditor.fields.inputs', 'What the person starting it fills in')}
      items={entries}
      onChange={write}
      newItem={() => {
        const name = freeName('input', names);
        setFollow(null, name);
        return [name, { type: 'text' }];
      }}
      addLabel={t('workflows.stepEditor.addInput', 'Add an input')}
      renderRow={([name, input], change, index) => {
        const number = index + 1;
        const others = names.filter(other => other !== name);
        const update = next => change([name, next]);
        const setLabel = text => {
          const next = setField(input, 'label', withLocalText(input.label, text, i18n.language));
          if (!following.has(name) || !text) return update(next);
          const follows = uniqueName(nameFromText(text, name), others);
          setFollow(name, follows);
          return change([follows, next]);
        };
        return (
          <div className="grid grid-cols-1 gap-2 rounded-control border border-line p-2 sm:grid-cols-2">
            <TextField
              label={t('workflows.stepEditor.fields.inputLabel', 'Label')}
              value={localText(input.label, i18n.language)}
              onChange={setLabel}
            />
            <SelectField
              label={t('workflows.stepEditor.fields.inputType', 'Type')}
              value={input.type}
              options={types}
              onChange={type => update(withType(input, type))}
            />
            {input.type === 'select' && (
              <div className="sm:col-span-2">
                <LinesField
                  label={t('workflows.stepEditor.fields.inputOptions', 'Choices, one per line')}
                  value={input.options}
                  onChange={options => update({ ...input, options })}
                />
              </div>
            )}
            <div className="sm:col-span-2">
              <TextField
                label={t(
                  'workflows.stepEditor.fields.inputDescription',
                  'Help text below the field'
                )}
                value={localText(input.description, i18n.language)}
                onChange={text =>
                  update(
                    setField(
                      input,
                      'description',
                      withLocalText(input.description, text, i18n.language)
                    )
                  )
                }
              />
            </div>
            {input.type === 'files' && <FileSettings input={input} onChange={update} />}
            {input.type === 'data' && (
              <div className="sm:col-span-2">
                <TextField
                  rows={6}
                  mono
                  invalid={Boolean(input.example) && parsedExample(input.example) === undefined}
                  label={t('workflows.stepEditor.fields.inputExample', 'Example, as JSON')}
                  hint={t(
                    'workflows.stepEditor.hints.inputExample',
                    'Paste what the other system sends. Insert a value then offers its fields.'
                  )}
                  value={input.example}
                  onChange={example => update(setField(input, 'example', example || undefined))}
                />
                {input.example && parsedExample(input.example) === undefined && (
                  <p className="mt-1 text-xs text-danger" role="alert">
                    {t('workflows.stepEditor.hints.exampleInvalid', 'This is not valid JSON.')}
                  </p>
                )}
              </div>
            )}
            <DefaultField
              input={input}
              onChange={value => update(setField(input, 'default', value))}
            />
            <NameField
              label={t('workflows.stepEditor.fields.inputName', 'Name {{number}}', { number })}
              hint={t(
                'workflows.stepEditor.hints.inputName',
                'The name steps, webhooks and the API use. It follows the label of a new input.'
              )}
              name={name}
              others={others}
              onRename={next => {
                setFollow(name, null);
                change([next, input]);
              }}
            />
            <CheckboxField
              label={t('workflows.stepEditor.fields.inputRequired', 'Required')}
              value={input.required}
              onChange={required => update(setField(input, 'required', required || undefined))}
            />
          </div>
        );
      }}
    />
  );
}

export default StartInputs;
