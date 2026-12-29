// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The report in every language: no text without a translation, no gap that
 * holds nothing, no translation nobody uses. What a run of the converter does
 * with its texts is checked in every test that imports `support/switchoverTexts.js`.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { parse } from 'acorn';
import {
  CATALOGUES,
  corrected,
  hasWords,
  joined,
  lineIn,
  say
} from '../../shared/switchover/messages.js';
import { Ledger } from '../../shared/switchover/ledger.js';

const ROOT = join(import.meta.dirname, '../..');

/** Where texts of the report are written. */
const SOURCES = [
  ...readdirSync(join(ROOT, 'shared/switchover'), { recursive: true })
    .filter(file => file.endsWith('.js') && !file.startsWith('messages'))
    .map(file => join(ROOT, 'shared/switchover', file)),
  join(ROOT, 'server/services/switchOver/importer.js')
];

/** Words in the code that are no text of the report, with the reason. */
const NOT_REPORTED = new Map([
  ['The server stopped during the import. Nothing of this assistant was kept.', 'error of a job'],
  ['A part of a failed import could not be removed', 'log'],
  ['An assistant could not be imported', 'log'],
  ['Built custom integration "{1}" ({2})', 'audit'],
  ['Created admin project "{1}"', 'audit'],
  ['Microsoft Copilot Studio', 'name of a product'],
  ['Microsoft Teams', 'name of a product'],
  ['Custom GPT', 'name of a product'],
  ['Open WebUI', 'name of a product'],
  ['A prompt of AI Builder', 'content of an app'],
  ['Imported GPT', 'content of an app'],
  ['Imported assistant', 'content of an app'],
  ['{1} (copy for {2})', 'name of a file'],
  ['{1} (around the block)', 'name of a part'],
  ['{1} (front matter)', 'name of a part'],
  ['everyone on the LibreChat server', 'key of a map']
]);

/** Fields whose text an admin reads in the report. */
const REPORTED_FIELDS = new Set(['what', 'why', 'to']);

const patternOf = quasi =>
  quasi.quasis.map((part, index) => (index ? `{${index}}` : '') + part.value.cooked).join('');

/** Every node of a syntax tree with the nodes around it, the closest first. */
function* walk(node, around = []) {
  if (Array.isArray(node)) {
    for (const child of node) yield* walk(child, around);
  } else if (typeof node?.type === 'string') {
    yield [node, around];
    for (const child of Object.values(node)) yield* walk(child, [node, ...around]);
  }
}

/** Whether a plain text in the code ends up in the report. */
function isReported(text, node, around) {
  const [parent, next] = around;
  // The size and checksum of a file is compared, and put into words by the ledger.
  if (/^(\d+|\{1\}) bytes, checksum /.test(text)) return false;
  if (NOT_REPORTED.has(text) || !hasWords(text.replace(/\{\d+\}/g, ''))) return false;
  if (parent.type === 'Property' && parent.value === node && REPORTED_FIELDS.has(parent.key.name)) {
    return true;
  }
  // `${count === 1 ? 'file' : 'files'}` in a text would stay English.
  if (
    ['ConditionalExpression', 'LogicalExpression'].includes(parent.type) &&
    parent.test !== node &&
    next.type === 'TemplateLiteral' &&
    /^[\p{L} ]+$/u.test(text)
  ) {
    return true;
  }
  const isListOfKeys = parent.type === 'MemberExpression' && parent.property.name === 'split';
  const isError = around.some(
    ({ type, callee }) => type === 'NewExpression' && /Error$/.test(callee.name)
  );
  return /\p{L}{2,}[\s,]+\p{L}{2,}/u.test(text) && !isListOfKeys && !isError;
}

function scan() {
  const patterns = new Map();
  const plain = [];
  for (const file of SOURCES) {
    const name = relative(ROOT, file);
    const tree = parse(readFileSync(file, 'utf8'), {
      sourceType: 'module',
      ecmaVersion: 'latest',
      locations: true
    });
    for (const [node, around] of walk(tree)) {
      const isTagged = around[0]?.type === 'TaggedTemplateExpression';
      if (node.type === 'TaggedTemplateExpression' && node.tag.name === 'say') {
        patterns.set(patternOf(node.quasi), name);
      }
      let text;
      if (node.type === 'Literal' && typeof node.value === 'string') text = node.value;
      if (node.type === 'TemplateLiteral' && !isTagged) text = patternOf(node);
      if (text && isReported(text, node, around)) {
        plain.push(`${name}:${node.loc.start.line} ${text}`);
      }
    }
  }
  return { patterns, plain };
}

const gapsOf = pattern => [...pattern.matchAll(/\{(\d+)\}/g)].map(([, number]) => number).sort();

describe('texts of the report', () => {
  const { patterns, plain } = scan();

  it('are written with say, so that they can be translated', () => {
    assert.ok(patterns.size > 1000);
    assert.deepEqual(plain, []);
  });

  for (const [language, catalogue] of Object.entries(CATALOGUES)) {
    it(`have a translation (${language})`, () => {
      const missing = [...patterns]
        .filter(([pattern]) => hasWords(pattern) && !catalogue[pattern]?.trim())
        .map(([pattern, file]) => `${file}: ${pattern}`);
      assert.deepEqual(missing, []);
    });

    it(`keep every value and the spaces around them (${language})`, () => {
      const edges = text => [/^\s*/.exec(text)[0], /\s*$/.exec(text)[0]];
      const wrong = Object.entries(catalogue).filter(
        ([pattern, text]) =>
          String(gapsOf(pattern)) !== String(gapsOf(text)) ||
          String(edges(pattern)) !== String(edges(text))
      );
      assert.deepEqual(wrong, []);
    });

    it(`have no translation nobody uses (${language})`, () => {
      assert.deepEqual(
        Object.keys(catalogue).filter(pattern => !patterns.has(pattern)),
        []
      );
    });
  }

  it('address people with "Sie" and name buttons and values in German quotes', () => {
    const german = Object.entries(CATALOGUES.de);
    const familiar = /\b(du|dich|dir|dein\w*|euch|euer)\b/i;
    assert.deepEqual(
      german.filter(([, text]) => familiar.test(text) || text.includes('"')),
      []
    );
  });
});

describe('a line in another language', () => {
  function report() {
    const ledger = new Ledger();
    ledger.addDocument('agent.json', { name: 'Desk', files: ['a.pdf', 'b.pdf'], token: 'abc' });
    ledger.settle('agent.json', '/files', {
      assistant: 'desk',
      what: say`File`,
      outcome: 'lost',
      why: say`The file is now called ${'x.pdf'}.`
    });
    return ledger.lines();
  }

  it('has the English texts in its fields and the others beside them', () => {
    const line = report().find(({ outcome }) => outcome === 'lost');
    assert.equal(line.why, 'The file is now called x.pdf.');
    const german = lineIn(line, 'de');
    assert.equal(german.language, 'de');
    assert.equal(german.what, 'Datei');
    assert.equal(german.why, 'Die Datei heißt jetzt x.pdf.');
    assert.deepEqual(german.parts, line.parts);
    assert.ok(!('translations' in german));
    // It survives the store.
    assert.deepEqual(lineIn(JSON.parse(JSON.stringify(line)), 'de'), german);
  });

  it('stays English for a language without a catalogue and for an old report', () => {
    const [{ translations: _translations, ...old }] = report();
    assert.equal(lineIn(old, 'de').language, 'en');
    assert.equal(lineIn(report()[0], 'fr').language, 'en');
  });

  it('shows no key in any language', () => {
    const secret = 'sk-live-4f9a8b7c6d5e4f3a2b1c0d9e8f7a6b5c';
    const ledger = new Ledger();
    ledger.addDocument('a.json', { x: 1 });
    ledger.settle('a.json', '/x', { what: say`File ${secret}`, outcome: 'lost', why: say`File` });
    assert.ok(!JSON.stringify(ledger.lines()).includes(secret));
  });

  it('is corrected in every language', () => {
    const line = corrected(report()[1] ?? report()[0], {
      outcome: 'changed',
      to: say`integration › ${'desk'}`,
      why: ''
    });
    assert.equal(line.to, 'integration › desk');
    assert.equal(lineIn(line, 'de').to, 'Integration › desk');
    assert.equal(lineIn(line, 'de').why, '');
  });

  it('puts texts together in every language', () => {
    const text = joined([say`the instructions`, '', say`a suggested question`], say` and `);
    assert.equal(text.in('en'), 'the instructions and a suggested question');
    assert.equal(text.in('de'), 'die Anweisungen und eine vorgeschlagene Frage');
  });
});
