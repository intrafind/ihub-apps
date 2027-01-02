// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/** How much of the chat's files a sub-agent gets (`subAgents.maxFileChars`). */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  fileCharsInAll,
  fileForChild,
  readUpTo,
  shareOfFiles,
  weightOf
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
    const dense = '会议记录和项目预算的详细说明'.repeat(4000);
    const plain = 'The budget of the project was approved by the board. '.repeat(1000);
    assert.equal(weightOf(plain), 1);
    assert.ok(weightOf(dense) > 1.5, 'a character of a dense script takes more tokens');
    const [denseShare, plainShare] = shareOfFiles([dense.length, 1000], {
      perFile: 80000,
      inAll: 38400,
      weights: [weightOf(dense), 1]
    });
    assert.ok(denseShare * weightOf(dense) <= 37400 && denseShare > 5000);
    assert.equal(plainShare, 1000);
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

  it('say so when they are cut, and how to read on when the sub-agent can', () => {
    const file = { id: 'file_1', name: 'a.txt', text: 'x'.repeat(200), totalChars: 500 };
    assert.equal(fileForChild({ name: 'a.txt', text: 'whole' }), 'File "a.txt":\nwhole');

    const cut = fileForChild(file);
    assert.match(cut, /first 200 of 500 characters.*Say in your report/);
    assert.ok(!cut.includes('chat_files_read') && !cut.includes('file_1'));

    const open = fileForChild(file, { canOpen: true, canReadOn: true });
    assert.match(open, /^File "a\.txt" \(fileId file_1\):/);
    assert.match(open, /read on with chat_files_read, fileId "file_1", offset 200/);

    assert.match(
      fileForChild({ name: 'a.txt', text: 'start', note: 'Only the beginning was extracted.' }),
      /\[Only the beginning was extracted\. Say in your report/
    );
  });
});
