// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Own evaluation sets (#4433, slice 4): JSONL and CSV are read into the
 * entries the runner measures; a problem says where and what kind, never
 * what the file says; an export can be read back and opens no formula.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  MAX_SET_ENTRIES,
  MAX_TEXT_CHARS,
  isEvalKind,
  kindsOf,
  MAX_SET_BYTES,
  parseCsv,
  parseEntries,
  parseJsonl,
  splitCsv,
  toCsv,
  toJsonl
} from '../../services/guardrails/evaluation/setImport.js';

const SENTINEL = 'ZZ-SENTINEL-7781';

describe('parseJsonl', () => {
  it('reads entries, NFC-normalises texts and fills ids', () => {
    const decomposed = 'Frau Mu\u0308ller';
    const body = [
      JSON.stringify({
        id: 'a-1',
        text: decomposed,
        expect: [{ start: 5, end: 11, kind: 'name', value: 'Müller' }],
        tags: ['letter']
      }),
      '',
      JSON.stringify({ text: 'Nothing here.' })
    ].join('\n');
    const { entries, errorCount } = parseJsonl(body);
    assert.equal(errorCount, 0);
    assert.equal(entries[0].text, 'Frau Müller');
    assert.deepEqual(entries[0].expect, [{ start: 5, end: 11, kind: 'name', value: 'Müller' }]);
    assert.deepEqual(entries[0].tags, ['letter']);
    assert.equal(entries[1].id, 't-0001');
    assert.deepEqual(entries[1].expect, []);
  });

  it('reports each problem by line, field and code, never with the text', () => {
    const text = `Call ${SENTINEL} now`;
    const body = [
      JSON.stringify({ id: 'ok', text }),
      '{not json',
      JSON.stringify({
        id: 'b',
        text,
        expect: [{ start: 5, end: 9, kind: 'name', value: 'nope' }]
      }),
      JSON.stringify({ id: 'c', text, expect: [{ start: 0, end: 4, kind: SENTINEL }] }),
      JSON.stringify({ id: 'd', text, expect: [{ start: 3, end: 999, kind: 'name' }] }),
      JSON.stringify({ id: 'ok', text: 'again' }),
      JSON.stringify({ id: '../x', text: 'x' })
    ].join('\n');
    const result = parseJsonl(body);
    assert.deepEqual(result.entries, []);
    assert.deepEqual(result.errors, [
      { line: 2, path: '', code: 'invalidJson' },
      { line: 3, path: 'expect[0].value', code: 'valueMismatch' },
      { line: 4, path: 'expect[0].kind', code: 'unknownKind' },
      { line: 5, path: 'expect[0]', code: 'outsideText' },
      { line: 7, path: 'id', code: 'invalidId' },
      { line: 6, path: 'id', code: 'duplicateId' }
    ]);
    assert.ok(!JSON.stringify(result).includes(SENTINEL));
  });

  it('refuses too many texts and too long a text', () => {
    const many = Array.from({ length: MAX_SET_ENTRIES + 1 }, () => '{"text":"x"}').join('\n');
    assert.equal(parseJsonl(many).errors[0].code, 'tooManyEntries');
    const long = JSON.stringify({ text: 'x'.repeat(MAX_TEXT_CHARS + 1) });
    assert.equal(parseJsonl(long).errors[0].code, 'textTooLong');
    assert.equal(parseJsonl('\n\n').errors[0].code, 'noEntries');
  });

  it('refuses CSV text longer than the upload limit before splitting it', () => {
    const huge = 'id,text\n' + 'x'.repeat(MAX_SET_BYTES + 1);
    assert.equal(parseCsv(huge).errors[0].code, 'fileTooLarge');
  });
});

describe('parseCsv', () => {
  it('reads quoted cells with commas, quotes and line breaks', () => {
    const { rows } = splitCsv('id,text\r\n1,"a, ""b""\nc"\n2,d');
    assert.deepEqual(rows, [
      { line: 1, cells: ['id', 'text'] },
      { line: 2, cells: ['1', 'a, "b"\nc'] },
      { line: 4, cells: ['2', 'd'] }
    ]);
  });

  it('joins rows by id and marks every occurrence of a value', () => {
    const body = [
      'id,text,kind,value',
      't1,"Anna wrote to Anna, mail anna@example.org",name,Anna',
      't1,,email,anna@example.org',
      't2,Nothing to find here.,,'
    ].join('\n');
    const { entries, errorCount } = parseCsv(body);
    assert.equal(errorCount, 0);
    assert.deepEqual(
      entries[0].expect.map(span => [span.start, span.end, span.kind]),
      [
        [0, 4, 'name'],
        [14, 18, 'name'],
        [25, 41, 'email']
      ]
    );
    assert.deepEqual(entries[1], { id: 't2', text: 'Nothing to find here.', expect: [] });
    assert.deepEqual(kindsOf(entries), { name: 2, email: 1 });
  });

  it('reports a missing column, a value not in the text and an unclosed quote', () => {
    assert.deepEqual(parseCsv('id,text,kind\n1,a,name').errors, [
      { line: 1, path: 'value', code: 'missingColumn' }
    ]);
    const missing = parseCsv(`id,text,kind,value\n1,Hello,name,${SENTINEL}`);
    assert.deepEqual(missing.errors, [{ line: 2, path: 'value', code: 'valueNotInText' }]);
    assert.ok(!JSON.stringify(missing).includes(SENTINEL));
    assert.equal(parseCsv('id,text,kind,value\n1,"open').errors[0].code, 'unclosedQuote');
  });
});

describe('export', () => {
  const entries = [
    {
      id: 'p1',
      text: '+49 170 1234567 or =SUM(A1)',
      expect: [{ start: 0, end: 15, kind: 'phone', value: '+49 170 1234567' }]
    },
    { id: 'p2', text: 'Say "hi", then go.', expect: [] }
  ];

  it('writes CSV a spreadsheet opens without running a formula, and reads it back', () => {
    const csv = toCsv(entries);
    assert.ok(csv.includes(`p1,'+49 170 1234567 or =SUM(A1),phone,'+49 170 1234567`));
    assert.ok(csv.includes('p2,"Say ""hi"", then go.",,'));
    const back = parseCsv(csv);
    assert.equal(back.errorCount, 0);
    assert.deepEqual(back.entries, entries);
  });

  it('reads back exactly the exported passages, quotes and tags', () => {
    const tricky = [
      {
        id: 'r1',
        text: 'Max and Max',
        expect: [{ start: 8, end: 11, kind: 'name', value: 'Max' }],
        tags: ['letter', 'de']
      },
      { id: 'r2', text: 'aaa', expect: [{ start: 1, end: 3, kind: 'word', value: 'aa' }] },
      { id: 'r3', text: "'=not a formula", expect: [] }
    ];
    const back = parseCsv(toCsv(tricky));
    assert.equal(back.errorCount, 0, JSON.stringify(back.errors));
    assert.deepEqual(back.entries, tricky);
  });

  it('writes JSONL that reads back the same', () => {
    assert.deepEqual(parseJsonl(toJsonl(entries)).entries, entries);
  });
});

describe('parseEntries', () => {
  it('checks the editor entries like a file and numbers problems by position', () => {
    const result = parseEntries([{ text: 'ok' }, { text: '' }]);
    assert.deepEqual(result.errors, [{ line: 2, path: 'text', code: 'missingText' }]);
  });

  it('accepts the closed kinds and custom labels', () => {
    assert.ok(isEvalKind('iban'));
    assert.ok(isEvalKind('custom:project-code'));
    assert.ok(!isEvalKind('custom:Bad Label'));
    assert.ok(!isEvalKind('toString'));
  });
});
