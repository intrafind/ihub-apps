// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { ExportError } from '../../exportFiles.js';
import { joined, say } from '../../messages.js';
import { listed } from '../support.js';
import { inPieces } from '../copilotStudio/load.js';
import { maskLines } from '../copilotStudio/masking.js';

/**
 * API descriptions among loose files: which one of several is meant, and what
 * a damaged one still tells.
 *
 * @module shared/switchover/readers/customGpt/apiFiles
 */

const METHODS = ['get', 'put', 'post', 'delete', 'options', 'head', 'patch', 'trace'];
const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);

const operationsOf = root =>
  Object.entries(root.paths).flatMap(([path, item]) =>
    METHODS.filter(method => isObject(item) && isObject(item[method])).map(
      method => `${method} ${path}`
    )
  );

/** Every text in a value, to a depth no configuration goes beyond. */
function textsIn(value, depth = 0) {
  if (typeof value === 'string') return [value];
  if (depth > 6 || value === null || typeof value !== 'object') return [];
  return Object.values(value).flatMap(child => textsIn(child, depth + 1));
}

const lastPart = path => path.slice(path.lastIndexOf('/') + 1).trim();

/**
 * Of several API descriptions the one that is meant: the only one a
 * configuration names, or the one that holds all operations of the others.
 *
 * @param {{path: string, root: object}[]} apis
 * @param {unknown[]} configs - The other data files of the upload.
 * @returns {{path: string, others: string[], isNamed: boolean}|null}
 */
export function chooseApi(apis, configs) {
  const pick = (path, isNamed) => ({
    path,
    isNamed,
    others: apis.map(api => api.path).filter(other => other !== path)
  });
  const said = new Set(configs.flatMap(config => textsIn(config)).map(lastPart));
  const named = apis.filter(({ path }) => said.has(lastPart(path)));
  if (named.length === 1) return pick(named[0].path, true);
  if (named.length > 1) return null;
  const all = apis.map(({ path, root }) => ({ path, operations: new Set(operationsOf(root)) }));
  const whole = all.find(
    ({ operations }) =>
      operations.size > 0 &&
      all.every(other => [...other.operations].every(one => operations.has(one)))
  );
  return whole ? pick(whole.path, false) : null;
}

/** The number of the line an error of a parser stands in, or 0. */
function lineOf(error, text) {
  if (Number.isInteger(error?.mark?.line)) return error.mark.line + 1;
  const message = String(error?.message ?? '');
  const [, line] = /\bline (\d+)/.exec(message) ?? [];
  if (line) return Number(line);
  const [, position] = /\bposition (\d+)/.exec(message) ?? [];
  if (position) return text.slice(0, Number(position)).split('\n').length;
  return /unexpected end/i.test(message) ? text.trimEnd().split('\n').length : 0;
}

const isJson = text => /^\s*\{/.test(text);

/** What is wrong with a description nobody can read, for people. */
function problemOf(files, text) {
  try {
    const root = isJson(text) ? JSON.parse(text) : files.parseYaml(text);
    return isObject(root) && isObject(root.paths)
      ? say`A field stands twice in it.`
      : say`It has no paths, so there is nothing to call.`;
  } catch (error) {
    if (error instanceof ExportError) throw error;
    const line = lineOf(error, text);
    return line > 0 ? say`It is damaged. The first error is in line ${line}.` : say`It is damaged.`;
  }
}

/** A path, a method or the name of an operation, as JSON and YAML write them. */
const PART =
  /(?<![\w/.}-])(["']?)(\/[^\s"':,{}]{0,200}|get|put|post|delete|options|head|patch|trace|operationId)\1[ \t]*:[ \t]*(?:(["']?)([\w.-]{1,120})\3)?/g;

/** The operations a damaged description still shows: `GET /rooms (listRooms)`. */
function operationsIn(text) {
  const found = [];
  let path = '';
  for (const [, , key, , value] of text.matchAll(PART)) {
    if (key.startsWith('/')) path = key;
    else if (key !== 'operationId') {
      if (path && !value) found.push({ call: `${key.toUpperCase()} ${path}`, name: '' });
    } else if (value && found.length > 0 && !found.at(-1).name) found.at(-1).name = value;
  }
  return found.map(({ call, name }) => (name ? `${call} (${name})` : call));
}

/** A text in one line gets a line for each field, so that a key can be told by its name. */
const inLines = text =>
  text.split('\n').some(line => line.length > 400)
    ? text.replace(/([{[,])[ \t]*(?=["{])/g, '$1\n')
    : text;

/** Enter a description nobody can read as its text, with the keys in it hidden. */
export function settleBrokenApi({ files, ledger, used }, assistant, path) {
  const text = files.text(path);
  const pieces = inPieces(inLines(text));
  ledger.addDocument(path, pieces);
  used.add(path);
  const masked = inPieces(maskLines(inLines(text)));
  const shown = new Map(
    typeof masked === 'string' ? [['', masked]] : masked.map((piece, at) => [`/${at}`, piece])
  );
  const operations = operationsIn(text);
  ledger.settle(path, '', {
    assistant: assistant.key,
    what: say`File ${path}`,
    outcome: 'lost',
    why: joined([
      say`It starts like an API description, but this importer cannot read it.`,
      problemOf(files, text),
      operations.length > 0 && say`It names these operations: ${listed(operations, 20)}.`,
      say`No integration was made from it. The details show its text without its keys. Repair it, or export it again from the editor of the GPT.`
    ]),
    shown
  });
}
