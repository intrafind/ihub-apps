// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * No pattern of the importer may take more than linear time: whoever made an
 * export chooses the texts it is read from. Every pattern in the code is tried
 * with the texts that make a pattern slow: one of its own pieces, repeated.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { parse } from 'acorn';

const ROOT = join(import.meta.dirname, '../..');
const SOURCES = [
  ...readdirSync(join(ROOT, 'shared/switchover'), { recursive: true })
    .filter(file => file.endsWith('.js') && !file.startsWith('messages'))
    .map(file => join('shared/switchover', file)),
  'shared/appId.js',
  'shared/promptVariables.js'
];

function* patternsIn(node) {
  if (Array.isArray(node)) for (const child of node) yield* patternsIn(child);
  else if (typeof node?.type === 'string') {
    if (node.type === 'Literal' && node.regex) yield node;
    for (const child of Object.values(node)) yield* patternsIn(child);
  }
}

const COMMON = [' ', '\n', 'a', '1', '/', '{', '-', '.', '@', '"', "'", '$', '=', ':', '_', '('];

/** Texts a pattern is made of: what stands in it literally, and single characters. */
function piecesOf(source) {
  const plain = source
    .replace(/\\u[0-9a-fA-F]{4}|\\p\{\w+\}|\\[wdsbSDWB]/g, '\u0000')
    .replace(/\\n/g, '\n')
    .replace(/\\(.)/g, '$1');
  const words = plain.split(/[\u0000[\]()|*+?^{}]+/).filter(word => word && word.length < 30);
  return [...new Set([...words, ...COMMON])].slice(0, 40);
}

const LENGTH = 6000;
const TOO_SLOW = 6;

function time(pattern, flags, text) {
  // A new pattern each time: the engine remembers the last result of one.
  const fresh = new RegExp(pattern, flags.includes('g') ? flags : `${flags}g`);
  const start = performance.now();
  text.replace(fresh, '');
  return performance.now() - start;
}

/** The text that makes a pattern slow, or `null`. Linear ones need well under a millisecond. */
function slowText({ pattern, flags }) {
  const pieces = piecesOf(pattern);
  const starts = ['', '{{', '${', '://', ...pieces.slice(0, 10)];
  for (const start of starts) {
    for (const piece of pieces) {
      const make = length => start + piece.repeat(Math.ceil(length / piece.length)) + '\u0001';
      const text = make(LENGTH);
      if (time(pattern, flags, text) < TOO_SLOW) continue;
      // Once can be the machine; three times is the pattern.
      const again = [1, 2, 3].map(() => time(pattern, flags, text));
      if (Math.min(...again) >= TOO_SLOW)
        return `${JSON.stringify(start)} + ${JSON.stringify(piece)}…`;
    }
  }
  return null;
}

test('every pattern reads a hostile text in linear time', () => {
  const slow = [];
  let count = 0;
  for (const file of SOURCES) {
    const tree = parse(readFileSync(join(ROOT, file), 'utf8'), {
      sourceType: 'module',
      ecmaVersion: 'latest',
      locations: true
    });
    for (const node of patternsIn(tree)) {
      count += 1;
      const text = slowText(node.regex);
      if (text) slow.push(`${relative('.', file)}:${node.loc.start.line} ${node.raw} ${text}`);
    }
  }
  assert.ok(count > 200, `${count} patterns`);
  assert.deepEqual(slow, []);
});
