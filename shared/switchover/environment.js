// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { say } from './messages.js';

/**
 * iHub replaces `${NAME}` in the configuration of apps, projects and
 * integrations with the variable of that name in the server's environment
 * (`server/utils/envVars.js`). A text of another product can hold the same
 * characters, and would then put a secret of the server into a prompt. iHub has
 * no way to escape them, so an imported text gets a space: `$ {NAME}`.
 *
 * @module shared/switchover/environment
 */

/** The start of what the server replaces: `${NAME}` and `${NAME:-default}`, and nothing else. */
const REFERENCE = /\$\{(?=[A-Za-z_][A-Za-z0-9_]*(?:\}|:-))/g;

/** The references of a text as `[start, end]`, one after the other. */
function referencesIn(text) {
  const found = [];
  let from = 0;
  for (const { index } of text.matchAll(REFERENCE)) {
    if (index < from) continue;
    const end = text.indexOf('}', index);
    if (end < 0) break;
    from = end + 1;
    found.push([index, from]);
  }
  return found;
}

/**
 * A text without references to the environment. An address stays one word.
 * Call it last: whatever cuts, joins or cleans a text afterwards can put a
 * reference together again (`$` + a control character + `{NAME}`).
 */
export function withoutReferences(text) {
  const isAddress = /^[a-z][a-z0-9+.-]*:\/\/\S*$/i.test(text);
  if (!isAddress) {
    const last = text.lastIndexOf('}');
    return text.replace(REFERENCE, (start, at) => (at < last ? '$ {' : start));
  }
  let [clean, from] = ['', 0];
  for (const [start, end] of referencesIn(text)) {
    const inner = text.slice(start + 2, end - 1).replaceAll('${', '$%7B');
    clean += `${text.slice(from, start)}$%7B${inner}%7D`;
    from = end;
  }
  return clean + text.slice(from);
}

/**
 * Every text in a value, without references to the environment. The last step
 * for everything that is stored.
 */
export function withoutReferencesIn(value) {
  if (typeof value === 'string') return withoutReferences(value);
  if (Array.isArray(value)) return value.map(withoutReferencesIn);
  if (value === null || typeof value !== 'object') return value;
  // Not `value.constructor`: an export can hold a field of that name.
  if (![Object.prototype, null].includes(Object.getPrototypeOf(value))) return value;
  return Object.fromEntries(
    Object.entries(value).map(([key, entry]) => [key, withoutReferencesIn(entry)])
  );
}

/** Each reference in the texts of a value and what stands there now, or `''`. */
export function referenceChanges(value) {
  const names = new Set();
  const visit = current => {
    if (typeof current === 'string') {
      for (const [start, end] of referencesIn(current)) names.add(current.slice(start, end));
    } else if (current !== null && typeof current === 'object') {
      Object.values(current).forEach(visit);
    }
  };
  visit(value);
  return [...names].map(name => `${name} → ${withoutReferences(name)}`).join(', ');
}

/** What the report says about a text that was changed, or `''`. */
export function referencesWhy(original) {
  const changes = referenceChanges(original);
  if (!changes) return '';
  return say`iHub would fill this in with a setting of its own server, so it now has a space: ${changes}.`;
}
