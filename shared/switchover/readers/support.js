// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { NOT_RECOGNISED, leavesOf, plainText } from '../ledger.js';

/**
 * What readers share: naming the owner of a value nobody knows, and telling
 * which file of an upload an export means.
 *
 * @module shared/switchover/readers/support
 */

const isEmpty = value =>
  value === null ||
  value === undefined ||
  value === '' ||
  (typeof value === 'object' && Object.keys(value).length === 0);

/** What people call an entry of a list, instead of its position in the file. */
const titleOf = (entry, index) => {
  const named = ['name', 'label', 'domain', 'action_domain', 'title', 'type', 'slug', 'kind']
    .map(key => (entry !== null && typeof entry === 'object' ? plainText(entry[key]).trim() : ''))
    .find(Boolean);
  return named || `no. ${Number(index) + 1}`;
};

/**
 * Give what is left of a record to its assistant. The values stay "not
 * recognised", but the report says whose they are, and entries of lists have
 * their name instead of a number. Call it last: it takes every value below
 * `at` that nothing claimed.
 */
export function nameLeftovers(ledger, file, at, assistant) {
  const root = ledger.valueAt(file, at);
  for (const [below, value] of leavesOf(root)) {
    if (isEmpty(value)) continue;
    let current = root;
    const words = below
      .split('/')
      .slice(1)
      .map(raw => {
        const key = raw.replace(/~1/g, '/').replace(/~0/g, '~');
        const inList = Array.isArray(current);
        current = current[key];
        return inList ? titleOf(current, key) : key;
      });
    const entry = ledger.settle(file, at + below, {
      assistant,
      what: words.join(' › ') || file,
      outcome: 'lost',
      why: NOT_RECOGNISED
    });
    if (entry) entry.unknown = true;
  }
}

/** A file nothing in the export asked for. It stays "not recognised", with a reason that helps. */
export function nameSpareFile(files, ledger, path, why, assistant = null) {
  ledger.addFile(path, files.bytes(path));
  const isYaml = /\.ya?ml$/i.test(path);
  const isData = isYaml || /\.json$/i.test(path);
  const root = isData ? (isYaml ? files.yaml(path) : files.json(path)) : undefined;
  let reason = why;
  if (isData && root === undefined) {
    reason = 'This file is damaged or cut off, so nothing in it was read. Export it again.';
  } else if (root !== null && typeof root === 'object') {
    reason =
      'This importer does not know what this file holds, so nothing in it was used. If it comes from another product, upload it on its own: one import reads one product.';
  }
  const entry = ledger.settle(path, '', {
    assistant,
    what: `File ${path}`,
    outcome: 'lost',
    why: reason
  });
  entry.unknown = true;
}

const isWordCharacter = text => /[\p{L}\p{N}]/u.test(text);

/** Whether a name holds an ID as a word of its own: `a_file-1.pdf` has `file-1`, `file-12.pdf` has not. */
export function holdsId(name, id) {
  if (!id) return false;
  for (let at = name.indexOf(id); at >= 0; at = name.indexOf(id, at + 1)) {
    const before = name.slice(Math.max(0, at - 1), at);
    const after = name.slice(at + id.length, at + id.length + 1);
    if (!isWordCharacter(before) && !isWordCharacter(after)) return true;
  }
  return false;
}

/** The folders a path lies in. */
export const foldersOf = path => path.split('/').slice(0, -1);

/** A name as people type it: whatever the case, and however an umlaut is stored. */
export const spoken = text => plainText(text).normalize('NFC').trim().toLowerCase();

/**
 * A file name without what saving it changes: `Price%20list (1).pdf`,
 * `price_list.pdf` and `Price list.pdf` are one.
 */
export function savedName(name) {
  let text = plainText(name);
  try {
    text = decodeURIComponent(text);
  } catch {
    // Not encoded.
  }
  text = spoken(text);
  const dot = text.lastIndexOf('.');
  const [stem, ending] = dot > 0 ? [text.slice(0, dot), text.slice(dot)] : [text, ''];
  return (
    stem
      .replace(/\s*(\(\d+\)|- (copy|kopie)( \(\d+\))?)$/, '')
      .replace(/[\s_+-]+/g, ' ')
      .trim() + ending
  );
}

/** A list of names for a sentence: the first ones, and how many more there are. */
export function listed(names, most = 40) {
  const shown = names.slice(0, most).join(', ');
  return names.length > most ? `${shown} and ${names.length - most} more` : shown;
}
