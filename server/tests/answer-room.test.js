// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/** How many tokens an answer may have, so that a small local model takes the request. */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createPictureDescriber } from '../services/documents/accessibility/service/describePictures.js';
import { createPageReviewer } from '../services/documents/accessibility/service/reviewPages.js';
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

  it('count a picture by its size', () => {
    const model = { contextWindow: 32768, maxOutputTokens: 32768 };
    const [{ content }] = question;
    const withPicture = (...size) => [
      { content, imageData: [{ base64: pngOf(...size).toString('base64'), fileType: 'image/png' }] }
    ];
    const none = answerTokensFor(model, question, 32768);
    const taken = (...size) => none - answerTokensFor(model, withPicture(...size), 32768);
    assert.ok(Math.abs(taken(280, 280) - 120) <= 1);
    assert.ok(Math.abs(taken(1400, 1400) - 3000) <= 1);
  });
});

/** The head of a PNG, which is all that counts here. */
function pngOf(width, height) {
  const head = Buffer.alloc(33);
  head.write('\x89PNG\r\n\x1a\n', 'latin1');
  head.write('IHDR', 12, 'latin1');
  head.writeUInt32BE(width, 16);
  head.writeUInt32BE(height, 20);
  return head;
}

describe('a model with a window of 8,192 tokens', () => {
  const model = { id: 'small', contextWindow: 8192 };
  const entry = (text, sign) => ({ group: '', text, sign });
  const place = (name, own = {}) => ({
    name,
    class: '',
    value: '',
    part: false,
    sure: true,
    ...own
  });
  const answer = own => ({
    kind: 'content',
    description: 'Karte der Radwege in der Stadt.',
    unit: '',
    values: [],
    legend: [],
    places: [],
    others: [],
    boxes: [],
    north: 'none',
    sure: true,
    ...own
  });
  const map = {
    id: 1,
    near: '',
    facts: { isMap: true, labels: [] },
    png: pngOf(1200, 900),
    details: Array.from({ length: 4 }, () => pngOf(1200, 900))
  };
  const describedBy = async (picture, answers, own = model) => {
    const asked = [];
    const describePictures = createPictureDescriber({
      llmClient: {
        complete: async ({ messages, options }) => {
          const [, { content, imageData }] = messages;
          asked.push({ content, pictures: imageData.length, tokens: options.maxTokens });
          // What vLLM checks, with one token for four letters.
          const letters = messages.reduce((sum, message) => sum + message.content.length, 0);
          const pictures = imageData.length * Math.ceil((1200 * 900) / 784);
          if (own.contextWindow && letters / 4 + pictures + options.maxTokens > own.contextWindow) {
            throw new Error('The request does not fit');
          }
          const at = Math.min(asked.length, answers.length) - 1;
          return { content: JSON.stringify(answers[at]) };
        }
      },
      model: own,
      user: { id: 'ada' }
    });
    const words = await describePictures({ pictures: [picture], language: 'de' });
    return { asked, words: words.get(1) };
  };

  it('gets a large map in five questions, and the answers become one', async () => {
    const parts = [
      answer({ legend: [entry('Radweg', 'rote Linie')] }),
      answer({
        description: 'Nur ein Teil.',
        legend: [entry('Radweg', 'rote Linie'), entry('Wald', 'grüne Fläche')],
        places: [place('Altdorf')]
      }),
      answer({ places: [place('Altdorf'), place('Neustadt')] }),
      answer(),
      answer()
    ];
    const { asked, words } = await describedBy(map, parts);
    assert.deepEqual(
      asked.map(({ pictures }) => pictures),
      [1, 1, 1, 1, 1]
    );
    assert.doesNotMatch(asked[0].content, /part of a larger picture/);
    assert.match(asked[4].content, /only the bottom right part of a larger picture/);
    assert.ok(asked.every(({ tokens }) => tokens >= 1000));
    assert.match(words.alt, /^Karte der Radwege in der Stadt\./);
    assert.doesNotMatch(words.alt, /Nur ein Teil/);
    assert.equal(words.alt.match(/Radweg \(rote Linie\)/g).length, 1);
    assert.match(words.alt, /Wald \(grüne Fläche\)/);
    assert.equal(words.alt.match(/Altdorf/g).length, 1);
    assert.match(words.alt, /Neustadt/);
  });

  it('leaves the map to a person when two parts do not agree, or one has no answer', async () => {
    const house = { ...map, facts: { labels: [] } };
    const { words: agreed } = await describedBy(house, [answer()]);
    assert.ok(agreed.confidence > 0.7);
    const unsure = [answer(), answer(), answer(), answer({ sure: false })];
    assert.ok((await describedBy(house, unsure)).words.confidence < 0.7);
    const values = ['12', '21'].map(value => answer({ places: [place('Altdorf', { value })] }));
    assert.ok((await describedBy(map, [answer(), ...values])).words.confidence < 0.7);
  });

  it('gets all pictures at once when the window is large or unknown', async () => {
    for (const own of [{ id: 'large', contextWindow: 128000 }, { id: 'unknown' }]) {
      const { asked } = await describedBy(map, [answer()], own);
      assert.equal(asked[0].pictures, 5);
    }
  });

  it('is not asked when no useful answer has room, and the picture stays open', async () => {
    const full = { ...map, near: 'Wort um Wort '.repeat(1500) };
    const { asked, words } = await describedBy(full, [answer()]);
    assert.deepEqual([asked, words], [[], undefined]);
  });

  it('is not asked about a page whose list fills the window', async () => {
    const asked = [];
    const review = createPageReviewer({
      llmClient: {
        complete: async ({ options }) => {
          asked.push(options.maxTokens);
          return { content: '{"verdict":"right","harm":"none"}' };
        }
      },
      model,
      user: { id: 'ada' }
    });
    const png = pngOf(990, 1400);
    const answers = await review({
      requests: [
        { page: 0, png, text: '1 P "Kurz"' },
        { page: 1, png, text: 'Wort um Wort '.repeat(1500) }
      ]
    });
    assert.equal(answers.get(0).verdict, 'right');
    assert.equal(answers.get(1), null);
    assert.equal(asked.length, 1);
    assert.ok(asked[0] >= 500);
  });
});
