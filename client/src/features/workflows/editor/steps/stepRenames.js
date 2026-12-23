// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { quotePathsOf } from './fieldSchemas';
import { schemaOfReference } from './stepValues';

/**
 * Keeps references working when a form renames what they read: an input of
 * Start, or a field an Agent step or Extract data returns, at any depth.
 *
 * @module features/workflows/editor/steps/stepRenames
 */

/** The step fields that hold what a step returns. */
const SCHEMA_FIELDS = Object.freeze({ 'agent-step': 'outputSchema', extract: 'schema' });

/** Fields that hold a plain reference; `variables` do so in Write result only. */
const PLAIN_REFERENCE_FIELDS = Object.freeze([
  'documents',
  'content',
  'items',
  'collect',
  'target'
]);

/** The one key that was renamed in its place between two objects, as `[from, to]`, or null. */
function renamedKey(before, after) {
  const old = Object.keys(before || {});
  const now = Object.keys(after || {});
  if (old.length !== now.length) return null;
  const changed = old.flatMap((name, at) => (name === now[at] ? [] : [[name, now[at]]]));
  return changed.length === 1 ? changed[0] : null;
}

/** The field renamed between two schemas, with the object schema that held it, or null. */
function renamedField(before, after) {
  if (!before || !after || before === after) return null;
  const names = renamedKey(before.properties, after.properties);
  if (names) return { owner: before, from: names[0], to: names[1] };
  for (const [name, field] of Object.entries(before.properties || {})) {
    const found = renamedField(field, after.properties?.[name]);
    if (found) return found;
  }
  return renamedField(before.items, after.items);
}

/**
 * What a change of a step renames, or null.
 *
 * @param {Object|undefined} before - The step as stored.
 * @param {Object} after - The step as its form wrote it.
 * @returns {{input: string[]}|{owner: Object, from: string, to: string}|null}
 */
export function renameOf(before, after) {
  if (before?.kind === 'start') {
    const names = renamedKey(before.inputs, after.inputs);
    return names && { input: names };
  }
  const field = SCHEMA_FIELDS[before?.kind];
  return field ? renamedField(before[field], after[field]) : null;
}

/**
 * A reference with the renamed part under its new name. The schema a segment
 * is looked up in tells whether it is the renamed field, so `item.data.x` and
 * a list a For each collects are found as well as the direct path.
 *
 * @param {Object} workflow - The workflow before the change.
 * @param {string} reference
 * @param {Object|null} reader - The step that reads it, for `item`.
 * @param {Object} rename - From {@link renameOf}.
 */
function followReference(workflow, reference, reader, rename) {
  const segments = reference.split('.');
  if (rename.input) {
    const [from, to] = rename.input;
    if (segments[0] !== 'input' || segments[1] !== from) return reference;
    return ['input', to, ...segments.slice(2)].join('.');
  }
  return segments
    .map((segment, at) =>
      at > 0 &&
      segment === rename.from &&
      schemaOfReference(workflow, segments.slice(0, at).join('.'), reader) === rename.owner
        ? rename.to
        : segment
    )
    .join('.');
}

/** A step that reads the new name wherever it read the old one. */
export function followRename(workflow, step, rename) {
  const swap = text => followReference(workflow, text, step, rename);
  const walk = value => {
    if (Array.isArray(value)) return value.map(walk);
    if (!value || typeof value !== 'object') return value;
    return Object.fromEntries(
      Object.entries(value).map(([key, entry]) => [
        key,
        key === 'ref' && typeof entry === 'string' ? swap(entry) : walk(entry)
      ])
    );
  };
  const next = walk(step);
  for (const field of PLAIN_REFERENCE_FIELDS) {
    if (typeof next[field] === 'string') next[field] = swap(next[field]);
  }
  if (step.kind === 'write-result' && next.variables) {
    next.variables = Object.fromEntries(
      Object.entries(next.variables).map(([name, reference]) => [name, swap(reference)])
    );
  }
  return next;
}

/** The results of a workflow under the new name. */
export function followResults(workflow, rename) {
  return Object.fromEntries(
    Object.entries(workflow.results).map(([name, reference]) => [
      name,
      typeof reference === 'string' ? followReference(workflow, reference, null, rename) : reference
    ])
  );
}

/** The quotes field of an Extract step after one of its fields was renamed: the same place. */
export function followQuotes(before, after) {
  if (!after.quotes || after.quotes !== before.quotes) return after;
  const at = quotePathsOf(before.schema).indexOf(after.quotes);
  const path = at < 0 ? undefined : quotePathsOf(after.schema)[at];
  return path ? { ...after, quotes: path } : after;
}
