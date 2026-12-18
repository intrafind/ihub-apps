// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Conditions of the new workflow steps (#3774): a small comparison grammar on
 * references, stored as JSON and evaluated by walking it. There is no raw
 * expression, no arithmetic and no `vm`.
 *
 * ```json
 * { "and": [
 *   { "equals": [{ "ref": "steps.fetch.output.result.truncated" }, true] },
 *   { "not": { "exists": { "ref": "input.focus" } } }
 * ] }
 * ```
 *
 * | Operator | Form | True when |
 * | --- | --- | --- |
 * | `equals`, `notEquals` | `[a, b]` | the two values are (not) the same string, number, boolean or null |
 * | `greater`, `less` | `[a, b]` | both are numbers and a > b (a < b) |
 * | `contains` | `[a, b]` | a is a text that contains the text b, or a list that holds b |
 * | `exists` | `a` | a is neither missing nor null |
 * | `and`, `or` | `[c, ...]` | all (any) of the conditions hold |
 * | `not` | `c` | the condition does not hold |
 *
 * An operand is a reference object `{ "ref": "..." }` or a fixed string,
 * number, boolean or null.
 *
 * @module services/workflow/v2/conditions
 */
import { z } from 'zod';
import { isRefObject, parseReference, resolveReference } from './references.js';

/** How deep conditions may nest. */
export const MAX_CONDITION_DEPTH = 8;

/** The most conditions an `and` or `or` may hold. */
export const MAX_CONDITION_TERMS = 20;

const COMPARISONS = Object.freeze(['equals', 'notEquals', 'greater', 'less', 'contains']);

/** An operand: a reference object or a fixed scalar. */
export const operandSchema = z.union([
  z
    .object({ ref: z.string().refine(text => parseReference(text) !== null, 'Not a reference') })
    .strict(),
  z.string().max(1000),
  z.number().finite(),
  z.boolean(),
  z.null()
]);

const pair = z.tuple([operandSchema, operandSchema]);

/** @type {z.ZodType} */
export const conditionSchema = z
  .lazy(() =>
    z.union([
      z.object({ equals: pair }).strict(),
      z.object({ notEquals: pair }).strict(),
      z.object({ greater: pair }).strict(),
      z.object({ less: pair }).strict(),
      z.object({ contains: pair }).strict(),
      z.object({ exists: operandSchema }).strict(),
      z.object({ and: z.array(conditionSchema).min(1).max(MAX_CONDITION_TERMS) }).strict(),
      z.object({ or: z.array(conditionSchema).min(1).max(MAX_CONDITION_TERMS) }).strict(),
      z.object({ not: conditionSchema }).strict()
    ])
  )
  .superRefine((condition, ctx) => {
    if (conditionDepth(condition) > MAX_CONDITION_DEPTH) {
      ctx.addIssue({
        code: 'custom',
        message: `Conditions may nest at most ${MAX_CONDITION_DEPTH} levels`
      });
    }
  });

/** The operator of a condition object. */
function operatorOf(condition) {
  return condition && typeof condition === 'object' ? Object.keys(condition)[0] : undefined;
}

/**
 * How deep a condition nests; a comparison is 1.
 *
 * @param {Object} condition
 * @returns {number}
 */
export function conditionDepth(condition) {
  const op = operatorOf(condition);
  if (op === 'and' || op === 'or') {
    const terms = Array.isArray(condition[op]) ? condition[op] : [];
    return 1 + Math.max(0, ...terms.map(conditionDepth));
  }
  if (op === 'not') return 1 + conditionDepth(condition.not);
  return 1;
}

/**
 * The references a condition reads, in order of appearance.
 *
 * @param {Object} condition
 * @returns {string[]}
 */
export function referencesOfCondition(condition) {
  const op = operatorOf(condition);
  if (op === 'and' || op === 'or') return condition[op].flatMap(referencesOfCondition);
  if (op === 'not') return referencesOfCondition(condition.not);
  if (op === 'exists') return isRefObject(condition.exists) ? [condition.exists.ref] : [];
  if (COMPARISONS.includes(op)) {
    return condition[op].filter(isRefObject).map(operand => operand.ref);
  }
  return [];
}

/** The value of an operand in a scope. */
function valueOf(operand, scope) {
  return isRefObject(operand) ? resolveReference(operand.ref, scope) : operand;
}

/** Whether a value is a scalar that `equals` compares. */
function isScalar(value) {
  return value === null || ['string', 'number', 'boolean'].includes(typeof value);
}

/**
 * Evaluate a condition in a scope. A condition that is not of the grammar is
 * false.
 *
 * @param {Object} condition
 * @param {import('./references.js').ReferenceScope} scope
 * @returns {boolean}
 */
export function evaluateCondition(condition, scope = {}) {
  const op = operatorOf(condition);
  switch (op) {
    case 'and':
      return condition.and.every(term => evaluateCondition(term, scope));
    case 'or':
      return condition.or.some(term => evaluateCondition(term, scope));
    case 'not':
      return !evaluateCondition(condition.not, scope);
    case 'exists': {
      const value = valueOf(condition.exists, scope);
      return value !== undefined && value !== null;
    }
    default:
      break;
  }
  if (!COMPARISONS.includes(op) || !Array.isArray(condition[op])) return false;
  const [a, b] = condition[op].map(operand => valueOf(operand, scope));
  switch (op) {
    case 'equals':
      return isScalar(a) && isScalar(b) && a === b;
    case 'notEquals':
      return !(isScalar(a) && isScalar(b) && a === b);
    case 'greater':
      return typeof a === 'number' && typeof b === 'number' && a > b;
    case 'less':
      return typeof a === 'number' && typeof b === 'number' && a < b;
    case 'contains':
      if (typeof a === 'string') return typeof b === 'string' && a.includes(b);
      if (Array.isArray(a)) return isScalar(b) && a.includes(b);
      return false;
    default:
      return false;
  }
}
