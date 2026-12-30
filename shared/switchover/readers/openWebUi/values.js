// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { say } from '../../messages.js';
import { segmentsOf } from '../../ledger.js';
import { isPlainWords, isSecretUnknown } from '../../secrets.js';
import { asText, pointer } from '../../ledger.js';

/**
 * Small helpers for values of a damaged or unknown kind, and for the lines of the report.
 *
 * @module shared/switchover/readers/openWebUi/values
 */

export const PRODUCT = 'open-webui';

export const isObject = value =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

/** A name as a browser saves it: a file name cannot hold every character. */
export const inFileName = name => asText(name).replace(/[:/\\?*"<>|]/g, '_');

export const isText = value => typeof value === 'string' && value.trim() !== '';

/** The first of some values that is a text with something in it, else `''`. */
export const firstText = (...values) => values.find(isText) ?? '';

/** A value as a number; 0 when it is none. */
export const count = value => (typeof value === 'number' ? value : 0);

export const listOf = value => (Array.isArray(value) ? value : []);

export const baseName = path => path.slice(path.lastIndexOf('/') + 1);

/** For the ledger: whether a setting of Python code stays hidden. Numbers and plain words do not. */
export function hidesSetting(path, value) {
  const keys = segmentsOf(path);
  if (typeof value === 'string') return !isPlainWords(keys, value);
  return isSecretUnknown(keys, value);
}

/** Fields that are not part of what an assistant does. Missing ones are skipped. */
export function settleKeys(ledger, path, at, assistant, what, keys, why = '') {
  for (const key of keys) {
    ledger.settle(path, at + pointer(key), { assistant, what, outcome: 'info', why });
  }
}

export const lost = why => ({ outcome: 'lost', why });

export const SWITCHED_OFF = { outcome: 'info', why: say`Switched off.` };

export const cut = (text, length) =>
  text.length > length ? `${text.slice(0, length - 1).replace(/[\uD800-\uDBFF]$/, '')}…` : text;
