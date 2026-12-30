// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { referencesWhy, withoutReferences } from './environment.js';
import { joined, say } from './messages.js';
import { BUILTIN_AUTO_VARIABLES, extractVariableNames } from '../promptVariables.js';

/**
 * Placeholders of another product (`{{CURRENT_DATE}}`), written the way iHub
 * writes them (`{{date_iso}}`). A reader passes the map of its product as
 * `placeholders`: the name between the braces → the text for iHub. A name in
 * lower case fits however the author wrote it (`{{Current_Date}}`); any other
 * name fits exactly. Spaces inside the braces do not count.
 *
 * @module shared/switchover/placeholders
 */

const PLACEHOLDER = /\{\{([^{}\n]*)\}\}/g;

/** The placeholders iHub fills in an app's prompt and in what a person sends. */
const FILLED = new Set([...BUILTIN_AUTO_VARIABLES, 'tone', 'projects']);

/** What iHub calls a placeholder, or `''` when it has none for it. */
export function ihubPlaceholder(name, map = {}) {
  const key = [name, name.toLowerCase()].find(candidate => Object.hasOwn(map, candidate));
  return key === undefined ? '' : map[key];
}

/** @returns {{ text: string, changes: Map<string, string> }} `changes`: before → after. */
function convert(original, map) {
  const changes = new Map();
  const text = original.replace(PLACEHOLDER, (before, name) => {
    const after = ihubPlaceholder(name.trim(), map);
    if (!after || after === before) return before;
    changes.set(before, after);
    return after;
  });
  return { text, changes };
}

const inWords = changes => [...changes].map(([before, after]) => `${before} → ${after}`).join(', ');

/**
 * A text the model gets, for iHub.
 *
 * @param {string} original
 * @param {Record<string, string>} [map] - The placeholders of the product.
 * @param {import('./messages.js').Message|string} [rewritten] - What the reader changed in
 *   the text before, when it did: then the text did not move word for word.
 * @returns {{ text: string, fate: object|null }} `fate` is what the report says
 *   when iHub holds another text or fills in what the old product left alone.
 */
export function convertPlaceholders(original, map = {}, rewritten = '') {
  const { text, changes } = convert(original, map);
  const known = name => changes.has(`{{${name}}}`);
  const filled = extractVariableNames(original).filter(name => FILLED.has(name) && !known(name));
  const why = rewritten ? [rewritten] : [];
  if (changes.size > 0) {
    why.push(say`Placeholders now have the names iHub fills in: ${inWords(changes)}.`);
    if ([...changes.values()].some(after => after.includes('{{location}}'))) {
      why.push(say`iHub fills in the location only for people whose profile has one.`);
    }
    if (!rewritten) why.push(say`All other text moved word for word.`);
  }
  // A name the reader has put there has its own line.
  if (filled.length > 0 && !rewritten) {
    const names = filled.map(name => `{{${name}}}`).join(', ');
    why.push(
      changes.size > 0
        ? say`iHub also puts a value of its own in place of ${names}.`
        : say`The text moved word for word, but iHub puts a value of its own in place of ${names}.`
    );
  }
  const references = referencesWhy(text);
  if (references) why.push(references);
  return {
    text: withoutReferences(text),
    fate: why.length > 0 ? { outcome: 'changed', why: joined(why) } : null
  };
}

/** The placeholders of a text that iHub only shows, and so never fills in. */
export const placeholdersIn = (original, map = {}) => [...convert(original, map).changes.keys()];
