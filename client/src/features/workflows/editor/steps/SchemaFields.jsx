// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useTranslation } from 'react-i18next';
import NameField from './NameField';
import { CheckboxField, JsonObjectField, ListField, SelectField, TextField } from './stepFields';
import {
  FIELD_TYPES,
  canShowSchema,
  fieldTypeOf,
  isRequiredField,
  removeUnlisted,
  renameField,
  requireField,
  schemaWithType
} from './schemaFields';
import { freeName } from './stepText';

/** One field of a result: its name, its type and what it holds. */
function FieldRow({ schema, name, onChange, number, prefix }) {
  const { t } = useTranslation();
  const field = schema.properties[name];
  const type = fieldTypeOf(field);
  const write = next => onChange({ ...schema, properties: { ...schema.properties, [name]: next } });
  const place = `${prefix}${number}`;
  const nested = type === 'records' ? field.items : type === 'group' ? field : null;
  return (
    <div className="space-y-2 rounded-control border border-line p-2">
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
        <NameField
          label={t('workflows.stepEditor.schema.name', 'Field {{number}}', { number: place })}
          name={name}
          others={Object.keys(schema.properties).filter(other => other !== name)}
          onRename={next => onChange(renameField(schema, name, next))}
        />
        <SelectField
          label={t('workflows.stepEditor.schema.type', 'Type of field {{number}}', {
            number: place
          })}
          value={type}
          options={FIELD_TYPES.map(entry => [
            entry,
            t(`workflows.stepEditor.schema.types.${entry}`, entry)
          ])}
          onChange={next => write(schemaWithType(field, next))}
        />
      </div>
      <TextField
        label={t('workflows.stepEditor.schema.description', 'What it holds')}
        value={field.description}
        onChange={text => {
          const { description: _description, ...rest } = field;
          write(text ? { ...rest, description: text } : rest);
        }}
      />
      {type === 'choice' && (
        <TextField
          label={t('workflows.stepEditor.fields.inputOptions', 'Choices, one per line')}
          rows={3}
          value={(field.enum || []).join('\n')}
          onChange={text => write({ ...field, enum: text.split('\n') })}
        />
      )}
      <CheckboxField
        label={t('workflows.stepEditor.schema.required', 'Always there')}
        value={isRequiredField(schema, name)}
        onChange={on => onChange(requireField(schema, name, on))}
      />
      {nested && (
        <FieldList
          schema={nested}
          onChange={next => write(type === 'records' ? { ...field, items: next } : next)}
          label={t('workflows.stepEditor.schema.inside', 'Fields of each “{{name}}”', { name })}
          prefix={`${place}.`}
        />
      )}
    </div>
  );
}

/** The fields of one object, with Add and Remove. */
function FieldList({ schema, onChange, label, hint, prefix = '' }) {
  const { t } = useTranslation();
  const names = Object.keys(schema.properties || {});
  return (
    <ListField
      label={label}
      hint={hint}
      items={names}
      onChange={next => {
        const added = next.find(name => !names.includes(name));
        if (added) {
          const withField = {
            ...schema,
            properties: { ...schema.properties, [added]: { type: 'string' } }
          };
          onChange(requireField(withField, added, true));
        } else onChange(removeUnlisted(schema, next));
      }}
      newItem={() => freeName('field', names)}
      addLabel={t('workflows.stepEditor.schema.add', 'Add a field')}
      renderRow={(name, _change, index) => (
        <FieldRow
          schema={schema}
          name={name}
          number={index + 1}
          prefix={prefix}
          onChange={onChange}
        />
      )}
    />
  );
}

/**
 * The shape of a structured result as a list of fields: name, type and what
 * each holds. A stored JSON schema the list cannot show is edited as JSON.
 *
 * @param {Object} props
 * @param {string} props.label
 * @param {string} [props.hint]
 * @param {Object|undefined} props.value - The JSON schema.
 * @param {(schema: Object|undefined) => void} props.onChange - undefined once the last field is
 *   removed.
 * @param {boolean} [props.required]
 */
function SchemaFields({ label, hint, value, onChange, required }) {
  const { t } = useTranslation();
  if (!canShowSchema(value)) {
    return (
      <JsonObjectField
        label={label}
        hint={t(
          'workflows.stepEditor.schema.asJson',
          'This shape uses parts of JSON Schema the list of fields cannot show, so it is edited as JSON.'
        )}
        value={value}
        onChange={onChange}
        required={required}
      />
    );
  }
  return (
    <FieldList
      schema={value || { type: 'object', properties: {} }}
      label={label}
      hint={hint}
      onChange={next => onChange(Object.keys(next.properties || {}).length ? next : undefined)}
    />
  );
}

export default SchemaFields;
