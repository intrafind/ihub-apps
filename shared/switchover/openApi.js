// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { referenceChanges, withoutReferencesIn } from './environment.js';
import { say } from './messages.js';
import { plainText } from './ledger.js';
import { withoutKeys } from './secrets.js';

/**
 * The API description of an assistant's tool, made ready for iHub's
 * integration builder. The builder binds operations by `operationId` and
 * reads OpenAPI only, so an operation without an ID gets one here. Every
 * change, and every part iHub's OpenAPI runner
 * (`server/services/tools/OpenApiToolRunner.js`) does not carry out, is named
 * in `changes`.
 *
 * @module shared/switchover/openApi
 */

/** What the runner can call. */
const METHODS = ['get', 'put', 'post', 'delete', 'options', 'head', 'patch'];

/** The confirmation switch of GPT actions, per operation. */
const CONSEQUENTIAL = 'x-openai-isConsequential';

/** The most the integration builder takes (`validators/integrationBuilderSchema.js`). */
const MAX_ACTIONS = 200;
const MAX_ID_LENGTH = 200;
const MAX_DESCRIPTION_LENGTH = 4000;

const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);

/** A name the model can call: letters, digits and `_`, a letter first, 64 at most. */
export function actionName(text, taken = new Set()) {
  const words = String(text)
    .normalize('NFKD')
    .replace(/\p{M}+/gu, '')
    .replace(/[^A-Za-z0-9_]+/g, '_')
    .replace(/^[^A-Za-z]+/, '')
    .slice(0, 60)
    .replace(/(?<!_)_+$/, '');
  const base = words || 'action';
  let name = base;
  for (let n = 2; taken.has(name); n += 1) name = `${base}_${n}`;
  taken.add(name);
  return name;
}

function sideEffectOf(method) {
  if (method === 'get' || method === 'head' || method === 'options') return 'read';
  return method === 'delete' ? 'destructive' : 'write';
}

/** A copy without fields called `__proto__`: one changes how other objects behave. */
function copyOf(source) {
  let hadPrototype = false;
  const copy = JSON.parse(JSON.stringify(source), (_key, value) => {
    if (isObject(value) && Object.hasOwn(value, '__proto__')) {
      hadPrototype = true;
      delete value.__proto__;
    }
    return value;
  });
  return { copy, hadPrototype };
}

/** What a `$ref` inside the document points to, or `undefined`. */
function follow(document, ref) {
  if (typeof ref !== 'string' || !ref.startsWith('#/')) return undefined;
  let current = document;
  for (const raw of ref.slice(2).split('/')) {
    let key = raw.replace(/~1/g, '/').replace(/~0/g, '~');
    try {
      key = decodeURIComponent(key);
    } catch {
      // Not encoded.
    }
    if (current === null || typeof current !== 'object' || !Object.hasOwn(current, key)) {
      return undefined;
    }
    current = current[key];
  }
  return current;
}

/** The value itself, or what its `$ref` points to. */
function resolved(document, value) {
  let current = value;
  for (let step = 0; step < 10 && isObject(current) && '$ref' in current; step += 1) {
    current = follow(document, current.$ref);
  }
  return current;
}

/** References that lead nowhere, and numbers no JavaScript program can hold. */
function inspect(document) {
  const broken = new Set();
  let rounded = false;
  const stack = [document];
  while (stack.length > 0) {
    const value = stack.pop();
    if (Number.isInteger(value) && !Number.isSafeInteger(value)) rounded = true;
    if (value === null || typeof value !== 'object') continue;
    if (typeof value.$ref === 'string' && follow(document, value.$ref) === undefined) {
      if (value.$ref !== '#') broken.add(value.$ref);
    }
    for (const child of Object.values(value)) stack.push(child);
  }
  return { broken: [...broken], rounded };
}

/** A host of letters and digits: `https://<your-host>` and `https://@setting(…)` lead nowhere. */
const isWebAddress = text =>
  /^https?:\/\/(?:[\p{L}\d._-]+|\[[\da-f:.]+\])(?::\d+)?(?:[/?#][^{}<>\s]*)?$/iu.test(text);

/** The address of a `servers` entry, its placeholders filled with their default values. */
function addressOf(server) {
  const variables = isObject(server?.variables) ? server.variables : {};
  return plainText(server?.url).replace(/\{([^{}]+)\}/g, (match, name) => {
    const value = Object.hasOwn(variables, name) ? plainText(variables[name]?.default) : '';
    return value || match;
  });
}

/** The addresses the document lists for all its operations. Swagger 2.0 has three fields for one. */
function addressesOf(document) {
  const servers = Array.isArray(document.servers) ? document.servers : [];
  if (servers.length > 0 || !plainText(document.host)) return servers.map(addressOf);
  const schemes = Array.isArray(document.schemes) ? document.schemes : [];
  const scheme = schemes.includes('https') || schemes.length === 0 ? 'https' : schemes[0];
  return [`${plainText(scheme)}://${document.host}${plainText(document.basePath)}`];
}

const withoutSlash = url => url.replace(/(?<!\/)\/+$/, '');

/** The first address an operation or its path names for itself, made complete, or `''`. */
function ownAddress(item, operation, fallback) {
  const servers = [operation.servers, item.servers].find(
    list => Array.isArray(list) && list.length > 0
  );
  if (!servers) return '';
  const url = addressOf(servers[0]);
  if (/^https?:/i.test(url) || !isWebAddress(fallback)) return url;
  try {
    return new URL(url, fallback).href;
  } catch {
    return url;
  }
}

/**
 * The operations by the address they are called at. iHub has one address for
 * an integration, so every group becomes one. Operations that name no address
 * go to the first the document lists.
 */
function groupByAddress(document, actions, changes) {
  const listed = addressesOf(document);
  const first = isWebAddress(listed[0] ?? '') ? listed[0] : '';
  const groups = new Map();
  for (const { own, ...action } of actions) {
    let url = own || first;
    if (own && !isWebAddress(own)) {
      changes.push(
        say`${action.method.toUpperCase()} ${action.path} names a server address that is not complete (${own})`
      );
      url = first;
    }
    const key = withoutSlash(url);
    if (!groups.has(key)) groups.set(key, { url, inherits: false, actions: [] });
    const group = groups.get(key);
    group.inherits ||= !own;
    group.actions.push(action);
  }
  // What the operations without an address of their own use comes first.
  const sorted = [...groups.values()].sort((a, b) => b.inherits - a.inherits);
  const unused = listed.slice(1).filter(url => !groups.has(withoutSlash(url)));
  if (sorted[0].inherits && unused.length > 0) {
    changes.push(
      say`It lists several server addresses. Actions that do not name one call the first, ${listed[0]}. Not used: ${unused.join(', ')}. If an action belongs to one of these, an admin has to move it to a connection of its own`
    );
  }
  return sorted.map(({ url, actions: list }) => {
    if (list.length > MAX_ACTIONS) {
      const left = list.splice(MAX_ACTIONS).map(({ operationId }) => operationId);
      changes.push(
        say`iHub takes ${MAX_ACTIONS} operations for one integration. Left out: ${left.join(', ')}`
      );
    }
    if (!url) changes.push(say`It names no complete server address, so an admin has to enter one`);
    // iHub reads the first `servers` entry by itself.
    const stated = url === '' || url === plainText(document.servers?.[0]?.url);
    if (!stated && sorted.length === 1) changes.push(say`Calls go to ${url}`);
    return { url, ...(!stated && { baseUrl: url }), actions: list };
  });
}

/** What iHub leaves out when it calls an operation. */
function limitsOf(document, item, operation, label) {
  const limits = [];
  const parameters = [item.parameters, operation.parameters]
    .filter(Array.isArray)
    .flat()
    .map(parameter => resolved(document, parameter))
    .filter(isObject);
  for (const parameter of parameters) {
    if (['cookie', 'body', 'formData'].includes(parameter.in)) {
      limits.push(
        say`iHub does not send "${plainText(parameter.name)}" of ${label} (sent as ${parameter.in})`
      );
    }
  }
  const content = resolved(document, operation.requestBody)?.content;
  if (isObject(content) && !Object.hasOwn(content, 'application/json')) {
    const types = Object.keys(content).join(', ') || say`no stated type`;
    limits.push(say`${label} wants its data as ${types}, but iHub sends JSON only`);
  }
  return limits;
}

/**
 * @param {string|object} raw - JSON or YAML text, or the parsed document.
 * @param {(text: string) => unknown} parse
 * @returns {{document: object|null, actions: object[], groups: {url: string, baseUrl?: string, actions: object[]}[], changes: Message[], problem: Message|'', hadKey?: boolean, baseUrl?: string}}
 *   `groups` has the operations of each server address, at least one group;
 *   `hadKey`: an admin has to enter a key again that stood in the description;
 *   `baseUrl` is there only when iHub would not find the address in the document.
 */
export function prepareOpenApi(raw, parse) {
  const failed = problem => ({
    document: null,
    actions: [],
    groups: [],
    changes: [],
    problem
  });
  if (raw === null || raw === undefined || raw === '') {
    return failed(say`The export holds no API description for this tool.`);
  }
  let source;
  try {
    source = typeof raw === 'string' ? parse(raw) : raw;
  } catch {
    return failed(say`The API description is not valid JSON or YAML.`);
  }
  if (!isObject(source) || !isObject(source.paths)) {
    return failed(say`The API description has no paths.`);
  }
  // A plain copy: YAML references would leave one object in two places, and
  // renaming an operation here would rename it there.
  const { copy, hadPrototype } = copyOf(source);
  const { document: named, addresses, values, examples } = withoutKeys(copy);
  const document = withoutReferencesIn(named);
  const changes = [];
  const references = referenceChanges(named);
  if (references) {
    changes.push(
      say`iHub would fill in parts of the API description with settings of its own server, so they are written differently now: ${references}`
    );
  }
  if (hadPrototype) {
    changes.push(
      say`It held a field called "__proto__", which no program can use safely. It is left out`
    );
  }
  if (addresses || values) {
    changes.push(
      say`${addresses ? say`An address in the API description` : say`The API description`} held a key or a password, or a value that can be one. iHub has the description without it, so an admin has to enter it again in the integration`
    );
  }
  if (examples) {
    changes.push(say`Examples of parameters that can hold a key are left out`);
  }
  const actions = [];
  const { broken, rounded } = inspect(document);
  if (rounded) changes.push(say`Very large numbers in it are rounded`);
  for (const ref of broken) changes.push(say`It points to ${ref}, which the export does not hold`);

  const operations = [];
  for (const [path, item] of Object.entries(document.paths)) {
    if (!isObject(item)) continue;
    if ('$ref' in item) {
      const target = resolved(document, item);
      if (!isObject(target)) continue; // Named above as a broken reference.
      delete item.$ref;
      Object.assign(item, { ...JSON.parse(JSON.stringify(target)), ...item });
      changes.push(say`${path} pointed to a shared description and now holds a copy of it`);
    }
    if (isObject(item.trace)) changes.push(say`iHub cannot call TRACE ${path}, so it is left out`);
    for (const method of METHODS) {
      if (isObject(item[method])) {
        const label = `${method.toUpperCase()} ${path}`;
        operations.push({ path, item, method, operation: item[method], label });
      }
    }
  }
  if (operations.length === 0) return failed(say`The API description has no operations.`);

  const withoutAsking = [];
  const names = new Set();
  const used = new Set();
  // A new ID must not be one that an operation further down has already.
  const ids = new Set(operations.map(({ operation }) => plainText(operation.operationId)));
  for (const { path, item, method, operation, label } of operations) {
    const before = plainText(operation.operationId);
    const kept = typeof operation.operationId === 'string' && before.trim() !== '';
    if (!kept || used.has(before) || before.length > MAX_ID_LENGTH) {
      operation.operationId = actionName(before.trim() || `${method}_${path}`, ids);
      changes.push(
        before.trim()
          ? say`${label} was called ${before.slice(0, 80)}, which iHub cannot use or is taken, and is now ${operation.operationId}`
          : say`${label} had no name and is now ${operation.operationId}`
      );
    }
    used.add(operation.operationId);
    const name = actionName(operation.operationId, names);
    if (name !== operation.operationId) {
      changes.push(say`The model sees ${operation.operationId.slice(0, 80)} as ${name}`);
    }
    changes.push(...limitsOf(document, item, operation, label));
    const text = plainText(operation.description) || plainText(operation.summary);
    if (text.length > MAX_DESCRIPTION_LENGTH) {
      changes.push(
        say`The model reads the first ${MAX_DESCRIPTION_LENGTH} characters of the description of ${label}`
      );
    }
    const sideEffect = sideEffectOf(method);
    const isRead = sideEffect === 'read';
    const stated = operation[CONSEQUENTIAL];
    // The export may ask for more care, never for less.
    const asks = isRead ? Boolean(stated) : true;
    if (!isRead && stated === false) withoutAsking.push(label);
    actions.push({
      name,
      operationId: operation.operationId,
      ...(text && { description: text }),
      sideEffect,
      approval: asks ? 'always' : 'never',
      method,
      path,
      own: ownAddress(item, operation, addressesOf(document)[0] ?? '')
    });
  }
  if (withoutAsking.length > 0) {
    changes.push(
      say`${withoutAsking.join(', ')} ran without asking. In iHub, a person confirms every call that changes data, until an admin switches that off`
    );
  }
  const groups = groupByAddress(document, actions, changes);
  return {
    document,
    groups,
    actions: groups.flatMap(group => group.actions),
    changes: [...new Set(changes)],
    problem: '',
    hadKey: addresses || values,
    ...(groups[0].baseUrl && { baseUrl: groups[0].baseUrl })
  };
}
