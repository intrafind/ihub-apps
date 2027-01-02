// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/** How much of the chat's files a sub-agent gets (`subAgents.maxFileChars`). */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  fileCharsInAll,
  fileExcerpt,
  readUpTo,
  shareOfFiles
} from '../../services/delegation/fileExcerpts.js';
import { pageOfText } from '../../services/chat/chatContextTools.js';

describe('the files of a sub-agent', () => {
  it('stay within the window of the model and the tokens of the sub-agent', () => {
    assert.equal(fileCharsInAll({ contextWindow: 32000, tokenBudget: 200000 }), 38400);
    assert.equal(fileCharsInAll({ contextWindow: 1000000, tokenBudget: 90000 }), 90000);
    assert.equal(fileCharsInAll({ contextWindow: NaN, tokenBudget: Infinity }), Infinity);
  });

  it('share the characters: a short file is whole, the long ones get the rest', () => {
    assert.deepEqual(
      shareOfFiles([70000, 1000, 90000], { perFile: 80000, inAll: 61000 }),
      [30000, 1000, 30000]
    );
    assert.deepEqual(
      shareOfFiles([70000, 90000], { perFile: 80000, inAll: Infinity }),
      [70000, 80000]
    );
    assert.deepEqual(shareOfFiles([], { perFile: 10, inAll: 10 }), []);
  });

  it('are read over several pages, up to the limit', async () => {
    const text = 'abcdefghij'.repeat(5000);
    const offsets = [];
    const readPage = async offset => {
      offsets.push(offset);
      return { name: 'long.txt', ...pageOfText(text, offset) };
    };
    const whole = await readUpTo(readPage, 80000);
    assert.equal(whole.text, text);
    assert.equal(whole.totalChars, 50000);
    assert.deepEqual(offsets, [0, 20000, 40000]);

    offsets.length = 0;
    await readUpTo(readPage, 30000);
    assert.deepEqual(offsets, [0, 20000], 'no page is read that is not needed');
    assert.equal(await readUpTo(async () => ({ error: 'no such file' }), 100), null);
  });

  it('say so when they are cut', () => {
    assert.equal(fileExcerpt({ text: 'whole', totalChars: 5 }), 'whole');
    assert.match(
      fileExcerpt({ text: 'x'.repeat(30000), totalChars: 50000 }, 20000),
      /first 20000 of 50000 characters/
    );
    assert.match(
      fileExcerpt({ text: 'start', totalChars: 5, note: 'Only the beginning was extracted.' }),
      /\[Only the beginning was extracted\. Say so/
    );
  });
});
