// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The definition of a custom connector as OpenAPI 3. Power Platform exports
 * Swagger 2, where the server address, the type of a parameter and the body
 * of a request stand in other places than iHub's integrations read them from.
 *
 * @module shared/switchover/readers/copilotStudio/swagger
 */

import { plainText } from '../../ledger.js';

const METHODS = ['get', 'put', 'post', 'delete', 'options', 'head', 'patch'];
const TYPE_KEYS = [
  ...['type', 'format', 'items', 'enum', 'default', 'minimum', 'maximum', 'pattern'],
  ...['minLength', 'maxLength', 'minItems', 'maxItems', 'uniqueItems']
];

const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);

/** References into Swagger's `definitions`, moved to where OpenAPI 3 keeps them. */
function moveReferences(value) {
  if (Array.isArray(value)) return value.map(moveReferences);
  if (!isObject(value)) return value;
  return Object.fromEntries(
    Object.entries(value).map(([key, child]) => [
      key,
      key === '$ref' && typeof child === 'string'
        ? child.replace(/^#\/definitions\//, '#/components/schemas/')
        : moveReferences(child)
    ])
  );
}

/** The object a `#/parameters/x` or `#/responses/x` reference means, else the value itself. */
function resolved(document, value) {
  const match = /^#\/(parameters|responses)\/(.+)$/.exec(value?.$ref || '');
  const list = match && document[match[1]];
  return (isObject(list) && Object.hasOwn(list, match[2]) && list[match[2]]) || value;
}

/** The parameters of a path or an operation; what is no object is none. */
export const parametersOf = owner =>
  Array.isArray(owner?.parameters) ? owner.parameters.filter(isObject) : [];

/** The address the paths start from, or `''`. */
export function baseUrlOf(document) {
  if (typeof document?.servers?.[0]?.url === 'string') return document.servers[0].url;
  const host = plainText(document?.host);
  if (!host) return '';
  const schemes = Array.isArray(document.schemes) ? document.schemes : [];
  const scheme =
    schemes.includes('https') || schemes.length === 0 ? 'https' : plainText(schemes[0]);
  return `${scheme}://${host}${plainText(document.basePath).replace(/(?<!\/)\/+$/, '')}`;
}

/** `[path, method, operation]` of every operation. */
export function operationsOf(document) {
  const list = [];
  for (const [path, item] of Object.entries(isObject(document?.paths) ? document.paths : {})) {
    for (const method of METHODS) {
      if (isObject(item?.[method])) list.push([path, method, item[method]]);
    }
  }
  return list;
}

function parameterOf(parameter) {
  const { name, in: place, description, required, ...rest } = parameter;
  const schema = isObject(rest.schema) ? { ...rest.schema } : {};
  const others = Object.fromEntries(
    Object.entries(rest).filter(
      ([key]) => ![...TYPE_KEYS, 'schema', 'collectionFormat'].includes(key)
    )
  );
  for (const key of TYPE_KEYS) if (Object.hasOwn(rest, key)) schema[key] = rest[key];
  if (rest.collectionFormat === 'multi') Object.assign(others, { style: 'form', explode: true });
  if (rest.collectionFormat === 'csv') Object.assign(others, { style: 'form', explode: false });
  return {
    name,
    in: place,
    ...(description && { description }),
    ...((required || place === 'path') && { required: true }),
    ...others,
    schema
  };
}

function bodyOf(parameters) {
  const body = parameters.find(parameter => parameter.in === 'body');
  if (body) {
    return {
      ...(body.description && { description: body.description }),
      ...(body.required && { required: true }),
      content: { 'application/json': { schema: body.schema || {} } }
    };
  }
  return undefined;
}

/**
 * @param {object} source - Swagger 2 or OpenAPI 3.
 * @param {Set<string>} wanted - The `operationId`s to keep: a tool of an agent
 *   is one operation, and an app must not get more than the agent had.
 * @returns {{document: object, unusable: string[]}} `unusable`: operations that
 *   send a form, which iHub's integrations cannot.
 */
export function connectorToOpenApi(source, wanted) {
  // A map: the export chooses the paths, and `__proto__` would be one for every object.
  const kept = new Map();
  const unusable = [];
  const swagger = !source.openapi;
  for (const [path, method, operation] of operationsOf(source)) {
    if (!wanted.has(operation.operationId)) continue;
    const shared = parametersOf(source.paths[path]);
    let converted = operation;
    if (swagger) {
      const {
        parameters: _own,
        responses,
        consumes: _c,
        produces: _p,
        schemes: _s,
        ...rest
      } = operation;
      const all = [...shared, ...parametersOf(operation)]
        .map(item => resolved(source, item))
        .filter(isObject);
      if (all.some(parameter => parameter.in === 'formData')) {
        unusable.push(operation.operationId);
        continue;
      }
      const body = bodyOf(all);
      converted = {
        ...rest,
        parameters: all.filter(parameter => parameter.in !== 'body').map(parameterOf),
        ...(body && { requestBody: body }),
        responses: Object.fromEntries(
          Object.entries(isObject(responses) ? responses : {}).map(([status, response]) => {
            const {
              schema,
              headers: _h,
              examples: _e,
              ...others
            } = resolved(source, response) ?? {};
            return [
              status,
              {
                description: '',
                ...others,
                ...(schema && { content: { 'application/json': { schema } } })
              }
            ];
          })
        )
      };
    } else if (shared.length > 0) {
      converted = { ...operation, parameters: [...shared, ...parametersOf(operation)] };
    }
    if (!kept.has(path)) kept.set(path, {});
    kept.get(path)[method] = converted;
  }
  const paths = Object.fromEntries(kept);
  if (!swagger) return { document: structuredClone({ ...source, paths }), unusable };
  const document = {
    openapi: '3.0.3',
    info: { title: 'API', version: '1.0', ...source.info },
    ...(baseUrlOf(source) && { servers: [{ url: baseUrlOf(source) }] }),
    paths,
    ...(source.definitions && { components: { schemas: source.definitions } })
  };
  return { document: structuredClone(moveReferences(document)), unusable };
}
