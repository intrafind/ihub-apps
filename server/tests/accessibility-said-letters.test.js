// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/** Letters and words that a file measures in another way than it draws them. */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { glyphsOf } from '../services/documents/accessibility/engine/structure/glyphs.js';
import {
  hasOddNumbers,
  levelWords
} from '../services/documents/accessibility/engine/structure/levelWords.js';

describe('the size of letters', () => {
  const glyphsWith = (width, high, fontSize) => {
    const text = { key: '1', matrix: [1, 0, 0, 1, 50, 500], fontSize };
    const characters = [...'Town'].map((sign, at) => ({
      text,
      code: sign.codePointAt(0),
      x: 50 + at * width,
      y: 500,
      box: [50 + at * width, 500 - high / 5, 50 + (at + 1) * width, 500 + (4 * high) / 5]
    }));
    return glyphsOf({ characters, shapes: [] }, [0, 0, 595, 842]).glyphs;
  };

  it('is that of the file where only the height of the font is wrong', () => {
    assert.equal(glyphsWith(5.5, 65, 10.8)[0].size, 10.8);
  });

  it('is measured where the letters are larger than the file says', () => {
    assert.ok(glyphsWith(5.5, 11, 1)[0].size > 9);
  });
});

describe('recognised words', () => {
  /** Words as text recognition measures them: by the ink of each. */
  function recognised(lines) {
    const glyphs = [];
    lines.forEach(({ words, base, size = 7.5 }, no) => {
      let x = 60;
      for (const [at, word] of words.split(' ').entries()) {
        const isDeep = /[gjpqy(),§]/.test(word);
        const isFlat = !/[A-Zbdfhklt\d(§]/.test(word);
        const own = size * (isDeep ? 1.28 : isFlat ? 0.76 : 1) * (1 + (at % 3) * 0.02);
        const text = { key: `${no}/${at}`, isInvisible: true, order: 1 };
        for (const char of word) {
          const box = [x, base, x + 0.55 * size, base + size];
          const at_ = { char, text, box, size: own, base: base - (isDeep ? 1.3 : 0), turn: 0 };
          glyphs.push({ ...at_, isSpace: false, u0: box[0], u1: box[2] });
          x = box[2];
        }
        x += 0.35 * size;
      }
    });
    return glyphs;
  }
  const picture = { order: 9, box: [0, 0, 600, 850], isPicture: true };
  const LINES = Array.from({ length: 8 }, (_, at) => ({
    words: 'The budget (plan) of the year 2022 is set as follows by our town',
    base: 700 - at * 14
  }));

  it('have one base and one size in each line', () => {
    const glyphs = recognised(LINES);
    assert.equal(levelWords(glyphs, [picture]), true);
    for (const { base } of LINES) {
      const own = glyphs.filter(glyph => Math.abs(glyph.base - base) < 3);
      assert.equal(new Set(own.map(glyph => glyph.base)).size, 1);
      assert.equal(new Set(own.map(glyph => glyph.size)).size, 1);
    }
  });

  it('keep the size of a heading', () => {
    const glyphs = recognised([
      ...LINES,
      { words: 'Public notice about Trees', base: 740, size: 12 }
    ]);
    levelWords(glyphs, [picture]);
    const sizeAt = at => glyphs.find(({ box }) => box[1] === at).size;
    assert.ok(sizeAt(740) > 1.3 * sizeAt(700));
  });

  it('are left alone where a text was set and not recognised', () => {
    const glyphs = recognised(LINES);
    assert.equal(levelWords(glyphs, []), false);
    for (const glyph of glyphs) Object.assign(glyph, { size: 10 });
    assert.equal(levelWords(glyphs, [picture]), false);
  });

  it('have numbers that cannot be right', () => {
    assert.equal(hasOddNumbers(['1.2 Costs 1.007,700 euros']), true);
    assert.equal(hasOddNumbers(['1.1.7 Water', 'from the town', '11.8 Laws']), true);
    assert.equal(hasOddNumbers(['2.1 Heat', '22 Air']), true);
    assert.equal(hasOddNumbers(['1.007.700,50 euros on 3.4.2026', '2.1 Heat', '2.2 Air']), false);
    assert.equal(hasOddNumbers(['2.1 Heat', '25 people', '1.1 Water']), false);
  });
});
