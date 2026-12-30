// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { plainText, segmentsOf } from '../../ledger.js';
import { HIDDEN, isAboutField, isSecretUnknown } from '../../secrets.js';

/**
 * What stays out of the report in the parts nobody can take over: flows,
 * topics, tools, and files that are no readable YAML. A key stands there under
 * the name of its field, in a header, or as the value of a field whose name is
 * said beside it. Everything else is shown, so that people can rebuild it.
 *
 * @module shared/switchover/readers/copilotStudio/masking
 */

const SECRET_NAME = /secret|passw|api[-_ ]?key|token|authori[sz]ation|credential/i;
/** What says the name of the value beside it, and what holds that value. */
const NAME_FIELDS = ['propertyName', 'name', 'key', 'id', 'displayName', 'variable'];
const VALUE_FIELD = /^(value|default|defaultvalue|text)$/i;
/** Blocks of a call in which any value can be a key. */
const SIGN_IN_BLOCK = /^(headers|queries|cookies?|authentication|authorization)$/i;
/** What of such a block is never one. */
const HARMLESS_IN_BLOCK =
  /^(content-?type|accept(-.*)?|user-agent|\$?kind|type|name|key|audience|tenant|scheme|description|title)$/i;

/** How far from the name of a value the value is looked for. */
const NEAR = 200;

const isNamedSecret = text => {
  const name = plainText(text);
  return name.length < 200 && SECRET_NAME.test(name);
};

/**
 * For `settle`: which values below the root of a file are hidden. `name` is what
 * the whole file is, when it does not say so itself: a list of `connectionParameters`.
 */
export function secretsIn(root, name = '') {
  if (name) {
    const isSecret = secretsIn({ [name]: root });
    return (path, value) => isSecret(`/${name}${path}`, value);
  }
  return (path, value) => {
    const keys = segmentsOf(path);
    const last = keys.findLast(key => !/^\d+$/.test(key)) ?? '';
    if (isAboutField(keys)) return false;
    if (isSecretUnknown(keys, value)) return true;
    const isInBlock = keys.slice(0, -1).some(key => SIGN_IN_BLOCK.test(key));
    if (isInBlock && !HARMLESS_IN_BLOCK.test(last)) return value !== '' && value !== null;
    let current = root;
    for (const key of keys) {
      if (current === null || typeof current !== 'object') return false;
      if (
        VALUE_FIELD.test(key) &&
        (NAME_FIELDS.some(name => isNamedSecret(current[name])) ||
          /^secure/i.test(plainText(current.type)))
      ) {
        return true;
      }
      // The value of a parameter can stand under its name: `api_key: { defaultValue: … }`.
      if (isNamedSecret(key) && VALUE_FIELD.test(last)) return true;
      current = Object.hasOwn(current, key) ? current[key] : undefined;
    }
    return false;
  };
}

const LINE = /^(\s*(?:-\s+)*)(["']?)([\w.$@-]+)\2:(?:[ \t]+(\S.*))?$/;

const withoutWords = text =>
  text.replace(/[^\s"'<>(),;]{12,}/g, word => (isSecretUnknown(['text'], word) ? HIDDEN : word));

/** A file nobody can parse, line by line, with what looks like a key hidden. */
export function maskLines(text) {
  const lines = text.split('\n');
  const facts = lines.map(line => {
    const [, before = '', , key = '', value = ''] = LINE.exec(line.trimEnd()) ?? [];
    const indent = line.length - line.trimStart().length;
    return { key, value: value.trim(), column: key ? before.length : indent, indent, before };
  });
  const isEntry = at => /^\s*-(\s|$)/.test(lines[at]);
  const isBlank = at => lines[at].trim() === '';
  const hidden = new Set();
  /** The value of a field, with the lines below that belong to it. */
  const hide = at => {
    hidden.add(at);
    for (let next = at + 1; next < lines.length; next += 1) {
      if (isBlank(next)) continue;
      if (facts[next].indent <= facts[at].column) break;
      hidden.add(next);
    }
  };
  /** The fields beside one: up and down to where their block ends. */
  const beside = at => {
    const found = [];
    const { column } = facts[at];
    for (let next = at + 1; next < Math.min(lines.length, at + NEAR); next += 1) {
      if (isBlank(next)) continue;
      if (facts[next].column < column || isEntry(next)) break;
      if (facts[next].column === column) found.push(next);
    }
    for (let last = at - 1; last >= Math.max(0, at - NEAR) && !isEntry(last + 1); last -= 1) {
      if (isBlank(last)) continue;
      if (facts[last].column < column) break;
      if (facts[last].column === column) found.push(last);
    }
    return found;
  };
  facts.forEach(({ key, value, column }, at) => {
    if (!key || hidden.has(at)) return;
    if (NAME_FIELDS.includes(key)) {
      if (isNamedSecret(value)) {
        for (const other of beside(at)) if (VALUE_FIELD.test(facts[other].key)) hide(other);
      }
    } else if (SIGN_IN_BLOCK.test(key)) {
      for (let next = at + 1; next < lines.length; next += 1) {
        if (isBlank(next)) continue;
        if (facts[next].indent <= column) break;
        if (!HARMLESS_IN_BLOCK.test(facts[next].key)) hidden.add(next);
      }
      if (value) hidden.add(at);
    } else if (value && (isSecretUnknown([key], value) || isSecretUnknown([key], 'text'))) hide(at);
  });
  return lines
    .map((line, at) => {
      if (!hidden.has(at)) return withoutWords(line);
      const { key, value, before } = facts[at];
      if (!key) return isBlank(at) ? line : `${' '.repeat(facts[at].indent)}${HIDDEN}`;
      return value ? `${before}${key}: ${HIDDEN}` : line;
    })
    .join('\n');
}
