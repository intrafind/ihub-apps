// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { typeOfSchema } from './stepValues';

/**
 * The JSON schema of a structured result, read and written as a list of
 * fields. Whatever a field carries besides its type (`minItems`, `maximum`)
 * stays until its type changes.
 *
 * @module features/workflows/editor/steps/fieldSchemas
 */

/** The types a field can have. */
export const FIELD_TYPES = Object.freeze([
  'text',
  'number',
  'integer',
  'boolean',
  'choice',
  'texts',
  'records',
  'group'
]);

const OBJECT = Object.freeze({ type: 'object', properties: {} });

/** What each type writes. */
const TYPE_SCHEMAS = Object.freeze({
  text: { type: 'string' },
  number: { type: 'number' },
  integer: { type: 'integer' },
  boolean: { type: 'boolean' },
  choice: { type: 'string', enum: [] },
  texts: { type: 'array', items: { type: 'string' } },
  records: { type: 'array', items: OBJECT },
  group: OBJECT
});

const SCALAR_TYPES = Object.freeze({
  string: 'text',
  number: 'number',
  integer: 'integer',
  boolean: 'boolean'
});

/** Parts of a schema that say more than a list of fields can. */
const BEYOND_FIELDS = Object.freeze([
  'anyOf',
  'oneOf',
  'allOf',
  'not',
  'if',
  '$ref',
  '$defs',
  'definitions',
  'patternProperties',
  'const'
]);

const isPlain = schema =>
  Boolean(schema) &&
  typeof schema === 'object' &&
  !Array.isArray(schema) &&
  !Array.isArray(schema.type) &&
  !BEYOND_FIELDS.some(key => key in schema);

/** The type of a field in the list, or null when the list has none for it. */
export function fieldTypeOf(schema) {
  if (!isPlain(schema)) return null;
  const type = typeOfSchema(schema);
  if (Array.isArray(schema.enum)) {
    return type === 'string' && schema.enum.every(entry => typeof entry === 'string')
      ? 'choice'
      : null;
  }
  if (type === 'object') return isFieldList(schema) ? 'group' : null;
  if (type === 'array') {
    const item = fieldTypeOf(schema.items);
    if (item === 'text') return 'texts';
    return item === 'group' ? 'records' : null;
  }
  return SCALAR_TYPES[type] || null;
}

/** Whether a schema is an object whose fields the list can all show. */
function isFieldList(schema) {
  if (!isPlain(schema) || typeOfSchema(schema) !== 'object') return false;
  const { properties = {} } = schema;
  if (!properties || typeof properties !== 'object') return false;
  return Object.values(properties).every(field => fieldTypeOf(field) !== null);
}

/** Whether a field that is a choice, at any depth, has nothing to choose from yet. */
export function hasEmptyChoice(schema) {
  if (!schema || typeof schema !== 'object') return false;
  if (Array.isArray(schema.enum)) return schema.enum.every(entry => entry === '');
  return (
    hasEmptyChoice(schema.items) ||
    Object.values(schema.properties || {}).some(field => hasEmptyChoice(field))
  );
}

/** Whether the list can show a stored schema; nothing stored is an empty list. */
export function canShowSchema(schema) {
  return schema === undefined || schema === null || isFieldList(schema);
}

/** A field with another type; its description stays. */
export function schemaWithType(field, type) {
  if (!TYPE_SCHEMAS[type] || fieldTypeOf(field) === type) return field;
  const next = structuredCopy(TYPE_SCHEMAS[type]);
  return field?.description ? { ...next, description: field.description } : next;
}

const structuredCopy = value => JSON.parse(JSON.stringify(value));

export function isRequiredField(schema, name) {
  return Array.isArray(schema.required) && schema.required.includes(name);
}

/** The schema with a `required` list; without one when it is empty. */
function withRequired(schema, names) {
  const { required: _required, ...rest } = schema;
  return names.length ? { ...rest, required: names } : rest;
}

/** Marks a field as always there, or not. */
export function requireField(schema, name, on) {
  const others = (schema.required || []).filter(entry => entry !== name);
  return withRequired(schema, on ? [...others, name] : others);
}

/** Renames a field in its place. */
export function renameField(schema, from, to) {
  const swap = name => (name === from ? to : name);
  return withRequired(
    {
      ...schema,
      properties: Object.fromEntries(
        Object.entries(schema.properties).map(([name, field]) => [swap(name), field])
      )
    },
    (schema.required || []).map(swap)
  );
}

/** The schema with only the fields named. */
export function removeUnlisted(schema, names) {
  return withRequired(
    {
      ...schema,
      properties: Object.fromEntries(
        Object.entries(schema.properties).filter(([name]) => names.includes(name))
      )
    },
    (schema.required || []).filter(name => names.includes(name))
  );
}

/**
 * The texts of a record that can be quotes, as the paths the step stores:
 * `quote`, `quotes[]`, `findings[].quote`.
 *
 * @param {Object|undefined} schema
 * @returns {string[]}
 */
export function quotePathsOf(schema) {
  const walk = (fields, prefix) =>
    Object.entries(fields?.properties || {}).flatMap(([name, field]) => {
      const path = `${prefix}${name}`;
      switch (fieldTypeOf(field)) {
        case 'text':
          return [path];
        case 'texts':
          return [`${path}[]`];
        case 'records':
          return walk(field.items, `${path}[].`);
        case 'group':
          return walk(field, `${path}.`);
        default:
          return [];
      }
    });
  return walk(schema, '');
}
