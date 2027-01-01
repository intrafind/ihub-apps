// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/** Old text layers with wrong words and wrong numbers, against a new reading of the picture. */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { checkOldLayers } from '../services/documents/accessibility/engine/oldLayer.js';

const SIZE = 10;
const WIDTH = 6;
const FILLING = [
  'Die Gemeinde gibt bekannt, dass der Weg am Bach',
  'in den kommenden Wochen wegen Arbeiten an der',
  'Brücke gesperrt ist und niemand dort gehen darf.',
  'Alle Anwohner werden gebeten, den anderen Weg zu',
  'nehmen, bis die Arbeiten beendet sind und die Stadt',
  'den Weg wieder frei gegeben hat.'
];
const placeOf = (at, text, row) => [
  40 + at * WIDTH,
  780 - row * 20,
  40 + (at + [...text].length) * WIDTH,
  780 - row * 20 + SIZE
];
/** A scanned page with a hidden text of these lines. */
const pageOf = (lines, { rotation = 0 } = {}) => ({
  index: 0,
  rotation,
  pageBox: [0, 0, 600, 800],
  shapes: [{ isPicture: true, box: [0, 0, 600, 800], order: 1 }],
  texts: [],
  annotations: [],
  characters: lines.flatMap((line, row) =>
    [...line].map((letter, at) => ({
      code: letter === '¬' ? 2 : letter.codePointAt(0),
      box: placeOf(at, letter, row),
      text: { isInvisible: true }
    }))
  )
});
/** What a reading finds: words as `text` or `text~confidence`. */
const readingOf = (lines, part) => ({
  confidence: 92,
  lines: lines.flatMap((line, row) => {
    let at = 0;
    const words = line.split(' ').map(entry => {
      const [text, confidence = '95'] = entry.split('~');
      const box = placeOf(at, text, row);
      at += [...text].length + 1;
      return { text, confidence: Number(confidence), box };
    });
    const isIn = !part || (words[0].box[1] >= part.bottom && words[0].box[3] <= part.top);
    return isIn && line ? [{ words }] : [];
  })
});
/** Checks a page whose old text, new reading and reading of a strip are these. */
async function check(old, now, third = now) {
  const asked = [];
  const result = await checkOldLayers([pageOf([...FILLING, ...old])], async (_, __, ___, part) => {
    if (part) asked.push(part);
    return readingOf([...FILLING, ...(part ? third : now)], part);
  });
  const lines = result.scans[0]?.lines.map(({ words }) => words.map(({ text }) => text).join(' '));
  return { ...result, asked, said: lines?.slice(FILLING.length) };
}

describe('numbers of an old text', () => {
  it('is unsure of a date that the picture does not confirm', async () => {
    const { unsureNumbers, asked } = await check(
      ['Goslar, 5.06.2026'],
      ['Goslar, 25.06.2026'],
      ['Goslar, 26.06.2026']
    );
    assert.equal(asked.length, 1, 'the strip is read once more');
    assert.deepEqual(unsureNumbers, [0]);
  });

  it('is unsure of a number that the new reading does not see', async () => {
    assert.deepEqual((await check(['Summe 440'], ['Summe'])).unsureNumbers, [0]);
  });

  it('says the number that two of three readings have, without a doubt', async () => {
    const wrong = await check(
      ['Der Betrag ist 40.009.000 Euro'],
      ['Der Betrag ist 40.000.000 Euro']
    );
    assert.deepEqual(wrong.unsureNumbers, []);
    assert.deepEqual(wrong.said, ['Der Betrag ist 40.000.000 Euro']);
    const right = await check(
      ['Der Betrag ist 40.000.000 Euro'],
      ['Der Betrag ist 40.009.000 Euro'],
      ['Der Betrag ist 40.000.000 Euro']
    );
    assert.deepEqual([right.unsureNumbers, right.scans], [[], []]);
  });

  it('takes the sign of a law for an eight, and keeps the comma of an amount with a doubt', async () => {
    const { said, unsureNumbers } = await check(
      ['gilt nach 8 68 des Gesetzes', 'kostet 100,50 Euro'],
      ['gilt nach § 68 des Gesetzes', 'kostet 10050 Euro']
    );
    assert.deepEqual(said, ['gilt nach § 68 des Gesetzes', 'kostet 100,50 Euro']);
    assert.deepEqual(unsureNumbers, [0]);
  });

  it('asks nothing more where both agree', async () => {
    const { asked, unsureNumbers, scans } = await check(['Am 01.01.2024'], ['Am 01.01.2024']);
    assert.deepEqual([asked, unsureNumbers, scans], [[], [], []]);
  });
});

describe('words of a good old text', () => {
  it('are mended one by one, and the page stays a good one', async () => {
    const { said, scans, checked, doubtful } = await check(
      ['Die Erlauterungen zu'],
      ['Die Erläuterungen zu']
    );
    assert.deepEqual(said, ['Die Erläuterungen zu']);
    assert.deepEqual([checked, doubtful, scans[0].isProven], [[0], [], true]);
  });

  it('keep the hyphen at the end of a line, also one with a code of its own', async () => {
    const now = ['im Bereich der Grund-', 'stücke und der Gemein-', 'de wird es erläutert'];
    const { said } = await check(
      ['im Bereich der Grund¬', 'stücke und der Gemein', 'de wird es erlautert'],
      now
    );
    assert.deepEqual(said, now);
  });

  it('get nothing from strokes and logos that only the new reading sees', async () => {
    const { said } = await check(['Die Erlauterungen zu'], ['Die Erläuterungen zu 1 x7#~30 Bo~40']);
    assert.deepEqual(said, ['Die Erläuterungen zu']);
  });
});
