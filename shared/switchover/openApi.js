// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The API description of an assistant's tool, made ready for iHub's
 * integration builder. The builder binds operations by `operationId` and
 * reads OpenAPI only, so an operation without an ID gets one here. Every
 * change is named in `changes`.
 *
 * @module shared/switchover/openApi
 */

const METHODS = ['get', 'put', 'post', 'delete', 'options', 'head', 'patch', 'trace'];

/** The confirmation switch of GPT actions, per operation. */
const CONSEQUENTIAL = 'x-openai-isConsequential';

/** A name the model can call: letters, digits and `_`, a letter first, 64 at most. */
export function actionName(text, taken = new Set()) {
  const words = String(text)
    .normalize('NFKD')
    .replace(/\p{M}+/gu, '')
    .replace(/[^A-Za-z0-9_]+/g, '_')
    .replace(/^[^A-Za-z]+/, '')
    .replace(/_+$/, '')
    .slice(0, 60);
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

/**
 * @param {string|object} raw - JSON or YAML text, or the parsed document.
 * @param {(text: string) => unknown} parse
 * @returns {{document: object|null, actions: object[], changes: string[], problem: string}}
 */
export function prepareOpenApi(raw, parse) {
  const failed = problem => ({ document: null, actions: [], changes: [], problem });
  let source;
  try {
    source = typeof raw === 'string' ? parse(raw) : raw;
  } catch {
    return failed('The API description is not valid JSON or YAML.');
  }
  if (!source || typeof source !== 'object' || !source.paths) {
    return failed('The API description has no paths.');
  }
  const document = structuredClone(source);
  const changes = [];
  const actions = [];
  const names = new Set();
  const ids = new Set();

  for (const [path, item] of Object.entries(document.paths)) {
    for (const method of METHODS) {
      const operation = item?.[method];
      if (!operation || typeof operation !== 'object') continue;
      if (typeof operation.operationId !== 'string' || !operation.operationId.trim()) {
        operation.operationId = actionName(`${method}_${path}`);
        changes.push(
          `${method.toUpperCase()} ${path} had no name and is now ${operation.operationId}`
        );
      }
      if (ids.has(operation.operationId)) {
        const before = operation.operationId;
        operation.operationId = actionName(before, new Set(ids));
        changes.push(`A second operation called ${before} is now ${operation.operationId}`);
      }
      ids.add(operation.operationId);
      const sideEffect = sideEffectOf(method);
      const asks = operation[CONSEQUENTIAL] ?? sideEffect !== 'read';
      const text = operation.description || operation.summary || '';
      actions.push({
        name: actionName(operation.operationId, names),
        operationId: operation.operationId,
        ...(text && { description: text }),
        sideEffect,
        approval: asks ? 'always' : 'never',
        method,
        path
      });
    }
  }
  if (actions.length === 0) return failed('The API description has no operations.');
  return { document, actions, changes, problem: '' };
}
