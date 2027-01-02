// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/** What the tests of the switch-over share: an upload from an object, and lines by their title. */
import assert from 'node:assert/strict';
import JSZip from 'jszip';
import * as yaml from 'js-yaml';
import { convertExport } from '../../../shared/switchover/index.js';
import { assertDetailsHold } from './switchoverTexts.js';

const encode = value =>
  value instanceof Uint8Array
    ? value
    : new TextEncoder().encode(typeof value === 'string' ? value : JSON.stringify(value));

/** `convert({ 'a.json': value })`; every value entered has to be accounted for. */
export async function convert(contents) {
  const uploads = Object.entries(contents).map(([name, value]) => ({ name, bytes: encode(value) }));
  const result = await convertExport(uploads, { JSZip, yaml });
  assert.equal(result.totals.entered, result.totals.accounted);
  assert.deepEqual(result.failures, []);
  assertDetailsHold(result.report);
  return result;
}

/** The lines of a report whose title holds a text. */
export const linesOf = ({ report }, text) => report.filter(({ what }) => what.includes(text));
