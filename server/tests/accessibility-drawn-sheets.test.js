// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/** Text that lies over letters that are drawn as shapes. */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { withTracedText } from '../services/documents/accessibility/engine/tracedText.js';

describe('text that nobody sees', () => {
  const pageOf = ({ drawn, hasPicture = false }) => {
    const text = { key: '1', isInvisible: true };
    const characters = [...'abcdefghijklmnopqrstuvwxyz'].map((sign, at) => ({
      code: sign.charCodeAt(0),
      box: [10 * at, 0, 10 * at + 8, 10],
      text
    }));
    const shapes = characters.slice(0, drawn).map(({ box: [l, b, r, t] }, at) => ({
      key: `p${at}`,
      box: [l + 1, b + 1, r - 1, t - 1]
    }));
    if (hasPicture) shapes.push({ key: 'x', isPicture: true, box: [-5, -5, 300, 20] });
    return { characters, shapes, texts: [text] };
  };
  const isRead = page => !withTracedText(page).texts[0].isInvisible;

  it('is read where its letters are drawn, and the shapes of the letters go', () => {
    const page = withTracedText(pageOf({ drawn: 26 }));
    assert.equal(page.texts[0].isInvisible, false);
    assert.ok(page.characters.every(({ text }) => text === page.texts[0]));
    assert.equal(page.shapes.length, 0);
  });

  it('stays hidden where too few of its letters are drawn, or on a scan', () => {
    assert.equal(isRead(pageOf({ drawn: 0 })), false);
    assert.equal(isRead(pageOf({ drawn: 15 })), false);
    assert.equal(isRead(pageOf({ drawn: 26, hasPicture: true })), false);
  });

  it('is no text because of one large area behind it', () => {
    const page = pageOf({ drawn: 0 });
    page.shapes.push({ key: 'g', box: [-2, -2, 262, 12] });
    page.shapes.push({ key: 'h', box: [-2, -4, 262, -3] });
    page.shapes.push({ key: 'i', box: [-2, 14, 262, 15] });
    assert.equal(isRead(page), false);
  });
});
