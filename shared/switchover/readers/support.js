// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { joined, Message, say } from '../messages.js';
import { ExportError } from '../exportFiles.js';
import { leavesOf, plainText, segmentsOf } from '../ledger.js';
import { isSecretUnknown } from '../secrets.js';

/**
 * What readers share: naming the owner of a value nobody knows, and telling
 * which file of an upload an export means.
 *
 * @module shared/switchover/readers/support
 */

const NOT_READ = say`This importer ran into an error of its own here, so it could not read this part. Compare it with the other product and take over by hand what you need. The rest of the export was read.`;

/** What JavaScript says when an upload is too large or too deep for it. That is no error of one part. */
const TOO_LARGE = /call stack|string length|array length|maximum size|allocation/i;

/** Whether a value nobody has looked at stays out of the report. */
export const mayBeSecret = (path, value) => isSecretUnknown(segmentsOf(path), value);

/**
 * Read one part of an export. An error of the importer costs this part and no
 * other: what nobody has taken yet gets one line that says so.
 *
 * @param {object} context - `{ files, ledger }`
 * @param {object} part
 * @param {[string, string][]} part.places - Where it stands: file and pointer
 * @param {string} part.what - The part in the words of the report
 * @param {string} [part.assistant] - Key of the assistant it belongs to
 * @param {() => T} read
 * @param {T} [otherwise] - The result when it could not be read
 * @returns {T}
 * @template T
 */
export function attempt({ files, ledger }, { places, what, assistant = null }, read, otherwise) {
  try {
    return read();
  } catch (error) {
    // Too much for one upload is no matter of a part.
    if (error instanceof ExportError) throw error;
    if (error instanceof RangeError && TOO_LARGE.test(error.message)) throw error;
    ledger.failed(error);
    let isSaid = false;
    for (const [file, at] of places) {
      if (!file) continue;
      if (!ledger.has(file)) ledger.addFile(file, files.bytes(file));
      const group = JSON.stringify(places[0]);
      const fate = {
        assistant,
        what,
        outcome: 'lost',
        why: NOT_READ,
        secret: mayBeSecret,
        group
      };
      isSaid = Boolean(ledger.settle(file, at, fate)) || isSaid;
    }
    if (!isSaid) ledger.note({ assistant, what, why: NOT_READ, file: places[0]?.[0] ?? '' });
    return otherwise;
  }
}

/**
 * {@link attempt} for one record of an export, `{ path, at, value }`, or
 * without one for a step that looks at many: then the values keep the lines
 * they get anyway, and one line says that something is missing.
 */
export function attemptRecord(context, record, read, otherwise) {
  const { path, at = '', value } = record ?? {};
  const name = [value?.name, value?.title, value?.display?.name]
    .map(plainText)
    .find(text => text.trim());
  return attempt(
    context,
    {
      places: path === undefined ? [] : [[path, at]],
      what: name ? say`"${name}"` : say`Part of the export`,
      assistant: record?.owner?.key ?? null
    },
    read,
    otherwise
  );
}

/**
 * Give a record to its assistant: every line about a value in it names the
 * assistant, and what no reader claims there is a loss of this assistant.
 */
export function nameLeftovers(ledger, file, at, { key, name }, part = '') {
  const words = part instanceof Message ? part : plainText(part);
  ledger.record(file, at, {
    assistant: key,
    name: words || plainText(name) || key,
    part: words !== ''
  });
}

/** A file nothing in the export asked for. It stays "not recognised", with a reason that helps. */
export function nameSpareFile(files, ledger, path, why, assistant = null) {
  ledger.addFile(path, files.bytes(path));
  const isYaml = /\.ya?ml$/i.test(path);
  const isData = isYaml || /\.json$/i.test(path);
  const root = isData ? (isYaml ? files.yaml(path) : files.json(path)) : undefined;
  let reason = why;
  if (isData && root === undefined) {
    reason = say`This file is damaged or cut off, so nothing in it was read. Export it again.`;
  } else if (root !== null && typeof root === 'object') {
    reason = say`This importer does not know what this file holds, so nothing in it was used.`;
  }
  const entry = ledger.settle(path, '', {
    assistant,
    what: say`File ${path}`,
    outcome: 'lost',
    why: reason
  });
  entry.unknown = true;
}

/** Whether nothing is in a value: `{ "name": "", "email": "" }` is as empty as `""`. */
export const isHollow = value =>
  leavesOf(value).every(
    ([, leaf]) =>
      leaf === null ||
      leaf === undefined ||
      leaf === '' ||
      (typeof leaf === 'object' && Object.keys(leaf).length === 0)
  );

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
      .replace(/(?<!\s)\s*(\(\d+\)|- (copy|kopie)( \(\d+\))?)$/, '')
      .replace(/[\s_+-]+/g, ' ')
      .trim() + ending
  );
}

/** A list of names for a sentence: the first ones, and how many more there are. */
export function listed(names, most = 40) {
  const shown = joined(names.slice(0, most), ', ');
  return names.length > most ? say`${shown} and ${names.length - most} more` : shown;
}
