// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { say } from '../../messages.js';
import { asText, canonical, pointer } from '../../ledger.js';
import { KIND_NAME } from './records.js';
import { count, firstText, isObject } from './values.js';

/**
 * The same record in several files of one upload.
 *
 * @module shared/switchover/readers/openWebUi/copies
 */

/** Kinds that can stand in several files of one upload. A file can be in several lists. */
const COPIED = new Set([
  'model',
  'tool',
  'function',
  'prompt',
  'skill',
  'knowledge',
  'group',
  'person',
  'note'
]);

/**
 * The same record in two files (all models and one model, a list and the
 * record itself). The newest one is read, of two alike the fuller one; what
 * the others say differently is a loss.
 */
export function settleCopies(context, kind) {
  if (!COPIED.has(kind)) return;
  const { ledger } = context;
  const groups = new Map();
  for (const record of context.of(kind)) {
    const id = record.value.id ?? record.value.command;
    groups.set(id, [...(groups.get(id) || []), record]);
  }
  const age = record => count(record.value.updated_at ?? record.value.info?.updated_at);
  const spare = new Set();
  for (const [id, records] of groups) {
    if (records.length < 2) continue;
    const [main, ...others] = [...records].sort(
      (a, b) =>
        age(b) - age(a) ||
        JSON.stringify(b.value).length - JSON.stringify(a.value).length ||
        records.indexOf(a) - records.indexOf(b)
    );
    for (const other of others) {
      spare.add(other);
      const isHere = other.path === main.path;
      const isNewer = age(main) > age(other);
      const same = isHere
        ? say`The same as in the other copy in this file.`
        : say`The same as in ${main.path}.`;
      const differs = isHere
        ? isNewer
          ? say`Differs from the other copy in this file, which is newer and was used.`
          : say`Differs from the other copy in this file, which is more complete or stands first and was used.`
        : isNewer
          ? say`Differs from ${main.path}, which is newer and was used.`
          : say`Differs from ${main.path}, which is more complete or stands first and was used.`;
      const name = say`${KIND_NAME[kind]} ${firstText(other.value.name) || asText(id)}`;
      // Code and its settings can hold a password somebody typed into them.
      const secret = kind === 'tool' || kind === 'function';
      const compare = (mine, theirs, where, words) => {
        for (const [key, value] of Object.entries(mine)) {
          const at = where + pointer(key);
          const isSame = canonical(value) === canonical(theirs[key]);
          if (!isSame && isObject(value) && isObject(theirs[key])) {
            compare(value, theirs[key], at, [...words, key]);
            continue;
          }
          const isDate = SAFE_IN_COPY.has(key);
          // A field only the copy has: nobody knows it, so it is left to the ledger.
          if (!isSame && !(key in theirs) && !isDate) continue;
          ledger.settle(other.path, at, {
            ...(isSame || isDate
              ? {
                  what: say`${name}, second copy`,
                  outcome: 'info',
                  why: same
                }
              : {
                  what: say`${name}, second copy: ${[...words, key].join(' › ')}`,
                  outcome: 'lost',
                  why: differs
                }),
            secret
          });
        }
      };
      compare(other.value, main.value, other.at, []);
    }
  }
  context.records = context.records.filter(record => !spare.has(record));
}

const SAFE_IN_COPY = new Set(['user', 'write_access', 'updated_at', 'created_at', 'version_id']);
