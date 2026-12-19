// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * References of the new workflow steps (#3774): how a step names a value it
 * reads. A reference is a dotted path from one of a fixed set of roots:
 *
 * | Reference | What it reads | Where |
 * | --- | --- | --- |
 * | `input.<name>...` | a workflow input declared by the Start step | anywhere |
 * | `steps.<id>.output...` | the output of another step | anywhere |
 * | `item...`, `index`, `number`, `total` | the current item of a For each | inside its body |
 * | `round`, `previous.<id>.output...` | the round and last round's output | inside a repeating For each |
 * | `chat.messages...`, `chat.sources...`, `chat.artifacts...` | the chat the run started from (`chatContext.js`); empty lists outside a chat | anywhere |
 *
 * A path segment is a name (`[A-Za-z_][A-Za-z0-9_-]*`) or a list position
 * (`0`, `1`, ...). There is no arithmetic, no call and no expression: a
 * reference is looked up, never evaluated.
 *
 * Where a field holds only references (`documents`, `items`, `collect`, the
 * variables of Write result, the workflow's `results`), a reference is written
 * as a plain string. Where a field takes either a reference or a fixed value
 * (`queries`, `with`, `variables`, the operands of a condition), a reference is
 * written as `{ "ref": "<reference>" }` and anything else is the fixed value.
 *
 * @module services/workflow/v2/references
 */

/** Names a path may never step into: they reach the object's prototype. */
const FORBIDDEN_SEGMENTS = new Set(['__proto__', 'prototype', 'constructor']);

const NAME = '[A-Za-z_][A-Za-z0-9_-]*';
const SEGMENT = `(?:${NAME}|0|[1-9][0-9]*)`;
const PATH = String.raw`(?:\.${SEGMENT})*`;

/** A reference, as a whole string. */
const REFERENCE_PATTERN = new RegExp(
  String.raw`^(?:input\.${NAME}${PATH}` +
    String.raw`|steps\.${NAME}\.output${PATH}` +
    String.raw`|previous\.${NAME}\.output${PATH}` +
    `|item${PATH}` +
    String.raw`|chat\.(?:messages|sources|artifacts)${PATH}` +
    `|index|number|total|round)$`
);

/** The longest reference accepted. */
export const MAX_REFERENCE_LENGTH = 300;

/** The roots that exist only inside the body of a For each. */
export const LOOP_ROOTS = Object.freeze(['item', 'index', 'number', 'total']);

/** The roots that exist only inside the body of a repeating For each. */
export const REPEAT_ROOTS = Object.freeze(['round', 'previous']);

/**
 * @typedef {Object} ParsedReference
 * @property {'input'|'steps'|'previous'|'item'|'index'|'number'|'total'|'round'|'chat'} root
 * @property {string|null} name - The input name, the step id or the part of the chat; null for the loop roots.
 * @property {string[]} path - The segments after `input.<name>`, `steps.<id>.output`,
 *   `previous.<id>.output` or `item`.
 */

/**
 * Parse a reference, or return null when the string is not one.
 *
 * @param {unknown} text
 * @returns {ParsedReference|null}
 */
export function parseReference(text) {
  if (typeof text !== 'string' || text.length > MAX_REFERENCE_LENGTH) return null;
  if (!REFERENCE_PATTERN.test(text)) return null;
  const parts = text.split('.');
  if (parts.some(part => FORBIDDEN_SEGMENTS.has(part))) return null;
  const [root] = parts;
  switch (root) {
    case 'input':
    case 'chat':
      return { root, name: parts[1], path: parts.slice(2) };
    case 'steps':
    case 'previous':
      return { root, name: parts[1], path: parts.slice(3) };
    case 'item':
      return { root, name: null, path: parts.slice(1) };
    default:
      return { root, name: null, path: [] };
  }
}

/**
 * Whether a string is a reference.
 *
 * @param {unknown} text
 * @returns {boolean}
 */
export function isReference(text) {
  return parseReference(text) !== null;
}

/**
 * Whether a value is a reference object `{ ref }`.
 *
 * @param {unknown} value
 * @returns {value is {ref: string}}
 */
export function isRefObject(value) {
  return (
    value !== null &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    Object.keys(value).length === 1 &&
    typeof value.ref === 'string'
  );
}

/** One step into a value, own properties and list positions only. */
function stepInto(value, segment) {
  if (value === null || value === undefined) return undefined;
  if (Array.isArray(value)) {
    if (!/^(?:0|[1-9]\d*)$/.test(segment)) return undefined;
    return value[Number(segment)];
  }
  if (typeof value !== 'object') return undefined;
  return Object.hasOwn(value, segment) ? value[segment] : undefined;
}

/**
 * @typedef {Object} ReferenceScope
 * @property {Object} [input] - The workflow inputs.
 * @property {Object<string, {output: unknown}>} [steps] - The finished steps by id.
 * @property {unknown} [item] - The current item of a For each.
 * @property {number} [index] - Its position, from 0.
 * @property {number} [total] - The number of items.
 * @property {number} [round] - The round of a repeating For each, from 1.
 * @property {Object<string, {output: unknown}>} [previous] - Last round's steps by id.
 * @property {{messages: Array, sources: Array, artifacts: Array}} [chat] - The chat the run started from.
 */

/**
 * Look up a reference in a scope. A path that does not exist gives
 * `undefined`; nothing is evaluated.
 *
 * @param {string|ParsedReference} reference
 * @param {ReferenceScope} scope
 * @returns {unknown}
 */
export function resolveReference(reference, scope = {}) {
  const parsed = typeof reference === 'string' ? parseReference(reference) : reference;
  if (!parsed) return undefined;
  let value;
  switch (parsed.root) {
    case 'input':
      value = stepInto(scope.input, parsed.name);
      break;
    case 'chat':
      // Outside a chat each part is an empty list, not a missing value.
      value = stepInto(scope.chat, parsed.name) ?? [];
      break;
    case 'steps':
      value = stepInto(stepInto(scope.steps, parsed.name), 'output');
      break;
    case 'previous':
      value = stepInto(stepInto(scope.previous, parsed.name), 'output');
      break;
    case 'item':
      value = scope.item;
      break;
    case 'index':
      return scope.index;
    case 'number':
      return typeof scope.index === 'number' ? scope.index + 1 : undefined;
    case 'total':
      return scope.total;
    case 'round':
      return scope.round;
    default:
      return undefined;
  }
  for (const segment of parsed.path) value = stepInto(value, segment);
  return value;
}

/**
 * Resolve a value that is a reference object or a fixed value; a list is
 * resolved item by item. Any other object is a fixed value as it is.
 *
 * @param {unknown} value
 * @param {ReferenceScope} scope
 * @returns {unknown}
 */
export function resolveValue(value, scope) {
  if (isRefObject(value)) return resolveReference(value.ref, scope);
  if (Array.isArray(value)) return value.map(entry => resolveValue(entry, scope));
  return value;
}
