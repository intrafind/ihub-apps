// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Integration types: a contract iHub consumes, so the integrations of one type
 * are interchangeable to an app and are grouped together in the admin and in
 * the app editor.
 *
 * - `people-directory`: look up people (the LDAP directories, Entra ID).
 * - `web-search`: a search engine the model can call.
 * - `storage`: a file source for the file picker and for projects.
 * - `ocr`: reads the text of images (`services/ocr/textRecognition.js`).
 * - `pdf-conversion`: turns Office files into PDF (`services/pdfConversion/pdfConversion.js`).
 *
 * A definition declares its type in `type`; one without a type stands alone.
 * An app binds every installation of a type with the key `type:<type>` in
 * `app.integrations`, next to installation ids and definition ids.
 *
 * Pure module without imports: the app schema, the integration registry and
 * the tool loader all read it. It also holds the type of every loaded
 * definition (published by the definitions registry after each load), so
 * `configCache` can tell an app's type bindings apart without importing the
 * registry itself.
 *
 * @module services/integrations/integrationTypes
 */

/** The known types, in the order the admin lists their groups. */
export const INTEGRATION_TYPES = Object.freeze([
  'people-directory',
  'web-search',
  'storage',
  'ocr',
  'pdf-conversion'
]);

/** Prefix of an `app.integrations` key that binds every installation of a type. */
export const TYPE_BINDING_PREFIX = 'type:';

/**
 * The type a binding key names (`type:people-directory` → `people-directory`),
 * or null for an installation or definition key and for an unknown type.
 * @param {string} key - A key of `app.integrations`
 * @returns {string|null}
 */
export function typeOfBindingKey(key) {
  if (typeof key !== 'string' || !key.startsWith(TYPE_BINDING_PREFIX)) return null;
  const type = key.slice(TYPE_BINDING_PREFIX.length);
  return INTEGRATION_TYPES.includes(type) ? type : null;
}

/** The binding key of a type (`people-directory` → `type:people-directory`). */
export function bindingKeyOfType(type) {
  return `${TYPE_BINDING_PREFIX}${type}`;
}

/** definition id → type, of the definitions the registry loaded last. */
let loadedDefinitionTypes = Object.freeze({});

/**
 * Publish the types of the loaded definitions (called by the definitions
 * registry after a load).
 * @param {Iterable<{ definition?: { id: string, type?: string } }>} entries
 */
export function publishDefinitionTypes(entries) {
  const types = {};
  const ocrImageTypes = {};
  for (const entry of entries) {
    const definition = entry?.definition;
    if (definition?.id && definition.type) types[definition.id] = definition.type;
    if (definition?.id && definition.type === 'ocr') {
      const declared = declaredOcrImageTypes(definition);
      if (declared) ocrImageTypes[definition.id] = declared;
    }
  }
  loadedDefinitionTypes = Object.freeze(types);
  loadedOcrImageTypes = Object.freeze(ocrImageTypes);
}

/**
 * The image types an OCR definition reads, as its `recognize` action declares
 * them (`parameters.properties.mimeType.enum`), or null when it declares none.
 * @param {Object} definition
 * @returns {ReadonlyArray<string>|null}
 */
function declaredOcrImageTypes(definition) {
  const action = (definition.actions || []).find(entry => entry?.name === 'recognize');
  const declared = action?.parameters?.properties?.mimeType?.enum;
  if (!Array.isArray(declared)) return null;
  const types = declared
    .filter(type => typeof type === 'string' && type)
    .map(type => type.toLowerCase());
  return types.length > 0 ? Object.freeze(types) : null;
}

/** definition id → image types, of the OCR definitions that declare them. */
let loadedOcrImageTypes = Object.freeze({});

/**
 * The image types an OCR definition declared, or null when it declared none
 * (or is not loaded).
 * @param {string} definitionId
 * @returns {ReadonlyArray<string>|null}
 */
export function getOcrImageTypes(definitionId) {
  return Object.hasOwn(loadedOcrImageTypes, definitionId)
    ? loadedOcrImageTypes[definitionId]
    : null;
}

/**
 * The types of the loaded definitions.
 * @returns {Readonly<Object<string, string>>} definition id → type
 */
export function getDefinitionTypes() {
  return loadedDefinitionTypes;
}
