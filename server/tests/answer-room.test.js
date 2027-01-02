// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/** How many tokens an answer may have, so that a small local model takes the request. */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createPictureDescriber } from '../services/documents/accessibility/service/describePictures.js';
import { answerTokensFor } from '../utils/answerRoom.js';

const question = [{ content: 'word '.repeat(1000) }];

describe('the tokens of an answer', () => {
  it('are those that are wanted when the model is large or its window unknown', () => {
    assert.equal(answerTokensFor({}, question, 3000), 3000);
    assert.equal(answerTokensFor({ contextWindow: 128000 }, question, 3000), 3000);
  });

  it('stay within the model and its window', () => {
    assert.equal(answerTokensFor({ maxOutputTokens: 500 }, question, 3000), 500);
    const left = answerTokensFor({ contextWindow: 4096, maxOutputTokens: 4096 }, question, 4000);
    assert.ok(left > 2000 && left < 3096, `${left}`);
    assert.equal(answerTokensFor({ contextWindow: 512 }, question, 4000), 1);
  });

  it('leave room for pictures', () => {
    const model = { contextWindow: 8192, maxOutputTokens: 8192 };
    const [{ content }] = question;
    const withImages = count => [{ content, imageData: Array(count).fill({}) }];
    assert.equal(
      answerTokensFor(model, withImages(0), 8000) - answerTokensFor(model, withImages(2), 8000),
      2400
    );
  });

  it('count for the description of a picture', async () => {
    const asked = [];
    const describePictures = createPictureDescriber({
      llmClient: {
        complete: async ({ options }) => {
          asked.push(options.maxTokens);
          return { content: '{"kind":"content","description":"Ein Haus.","sure":true}' };
        }
      },
      model: { id: 'small', contextWindow: 8192 },
      user: { id: 'ada' }
    });
    await describePictures({
      pictures: [{ id: 1, png: Buffer.from('x'), near: '' }],
      language: 'de'
    });
    assert.ok(asked.length && asked.every(tokens => tokens > 1000 && tokens <= 4096), `${asked}`);
  });
});
