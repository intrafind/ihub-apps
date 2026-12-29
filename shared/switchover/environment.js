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

/** What the server replaces, `${NAME}` and `${NAME:-default}`, and nothing else. */
const REFERENCE = /\$\{(?=[A-Za-z_][A-Za-z0-9_]*(?::-[^}]*)?\})/g;

/** A text without references to the environment. An address stays one word. */
export function withoutReferences(text) {
  const isAddress = /^[a-z][a-z0-9+.-]*:\/\/\S*$/i.test(text);
  if (!isAddress) return text.replace(REFERENCE, '$ {');
  return text.replace(new RegExp(`${REFERENCE.source}([^}]*)\\}`, 'g'), '$%7B$1%7D');
}

/** Every text in a value, without references to the environment. */
export function withoutReferencesIn(value) {
  if (typeof value === 'string') return withoutReferences(value);
  if (Array.isArray(value)) return value.map(withoutReferencesIn);
  if (value?.constructor !== Object) return value;
  return Object.fromEntries(
    Object.entries(value).map(([key, entry]) => [key, withoutReferencesIn(entry)])
  );
}

/** What the report says about a text that was changed, or `''`. */
export function referencesWhy(original) {
  const names = [...new Set(original.match(new RegExp(`${REFERENCE.source}[^}]*\\}`, 'g')))];
  if (names.length === 0) return '';
  const changes = names.map(name => `${name} → ${withoutReferences(name)}`).join(', ');
  return say`iHub would fill this in with a setting of its own server, so it now has a space: ${changes}.`;
}
