// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The hold-back of the output stage and the parts of a request (#4432).
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  cutAtWordStart,
  holdBackLength,
  longestPrefixTail,
  MAX_HOLD_BACK
} from '../../services/guardrails/outputBuffer.js';
import { partsFromMessages, splitUserMessage } from '../../services/guardrails/messageParts.js';
import { OutputFilter } from '../../services/guardrails/contentGuardrails.js';
import { compileGuardrail } from '../../services/guardrails/guardrailConfig.js';

const SECRET = 'sk-proj-Zq8vR2mT6wLp4XyN9cB1'; // gitleaks:allow (test value)

function guardrail(detectors, action = 'block') {
  return compileGuardrail({
    id: 'g',
    name: { en: 'G' },
    stages: ['output'],
    detectors,
    action,
    message: { en: 'Withdrawn.' },
    appliesTo: { platform: true }
  });
}

function filter(guardrails) {
  return new OutputFilter({ guardrails, secrets: () => [SECRET], language: 'en' });
}

test('the end that begins a secret is held, nothing else', () => {
  assert.equal(longestPrefixTail('my key is sk-pr', [SECRET]), 5);
  assert.equal(longestPrefixTail('nothing here', [SECRET]), 0);
  const g = [guardrail([{ type: 'secrets' }])];
  assert.equal(holdBackLength('plain words ', g, { secrets: () => [SECRET] }), 0);
});

test('word lists hold the start of a listed word, case-insensitive', () => {
  const g = [guardrail([{ type: 'wordlist', label: 'w', words: ['Project Falcon'] }])];
  assert.equal(holdBackLength('about project fal', g), 'project fal'.length);
  assert.equal(holdBackLength('about the weather ', g), 0);
});

test('built-in patterns hold from the word of a recent digit or @', () => {
  const g = [guardrail([{ type: 'builtin', patterns: ['iban', 'email'] }])];
  assert.equal(holdBackLength('Send it to DE89 3704', g), 'DE89 3704'.length);
  assert.equal(holdBackLength('write to max@exa', g), 'max@exa'.length);
  assert.equal(holdBackLength('no candidates here ', g), 0);
});

test('a custom regex holds at most the bound', () => {
  const g = [guardrail([{ type: 'regex', label: 'r', pattern: 'X-\\d{1,8}' }])];
  const text = 'a'.repeat(400);
  assert.equal(holdBackLength(text, g), MAX_HOLD_BACK - 1);
});

test('a secret split over two and three chunks is refused, text before it released', () => {
  for (const pieces of [
    ['ok: sk-proj-Zq8v', 'R2mT6wLp4XyN9cB1 end'],
    ['ok: sk-', 'proj-Zq8vR2mT', '6wLp4XyN9cB1']
  ]) {
    const f = filter([guardrail([{ type: 'secrets' }])]);
    let shown = '';
    let blocked = null;
    for (const piece of pieces) {
      const out = f.push(piece);
      shown += out.release;
      blocked = blocked || out.blocked;
    }
    if (!blocked) {
      const end = f.flush();
      shown += end.release;
      blocked = end.blocked;
    }
    assert.ok(blocked, pieces.join('|'));
    assert.ok(!shown.includes('sk-'), shown);
    assert.equal(blocked.message, 'Withdrawn.');
  }
});

test('a whole word is not refused before the next chunk shows it ends there', () => {
  const f = filter([guardrail([{ type: 'wordlist', label: 'w', words: ['foo'] }])]);
  const first = f.push('we ate foo');
  assert.equal(first.blocked, null);
  const second = f.push('d today');
  assert.equal(second.blocked, null);
  const end = f.flush();
  assert.equal(end.blocked, null);
  assert.equal(first.release + second.release + end.release, 'we ate food today');
});

test('a listed word at the end of a longer word is not refused', () => {
  const f = filter([guardrail([{ type: 'wordlist', label: 'w', words: ['mord'] }])]);
  const pieces = ['Das ist Selbst', 'mord', ' ist ein Wort.'];
  let shown = '';
  for (const piece of pieces) {
    const out = f.push(piece);
    assert.equal(out.blocked, null, piece);
    shown += out.release;
  }
  const end = f.flush();
  assert.equal(end.blocked, null);
  assert.equal(shown + end.release, pieces.join(''));
  // The word on its own is still refused.
  const g = filter([guardrail([{ type: 'wordlist', label: 'w', words: ['mord'] }])]);
  g.push('Das ist ');
  assert.ok(g.push('mord ist').blocked);
});

test('every output guardrail runs on a streamed piece, also after a tentative block', () => {
  const g1 = compileGuardrail({
    id: 'g1',
    name: { en: 'G1' },
    stages: ['output'],
    detectors: [{ type: 'wordlist', label: 'w', words: ['foo'] }],
    action: 'block',
    message: { en: 'Withdrawn.' },
    appliesTo: { platform: true }
  });
  const g2 = compileGuardrail({
    id: 'g2',
    name: { en: 'G2' },
    stages: ['output'],
    detectors: [{ type: 'wordlist', label: 'w', words: ['secretproject'] }],
    action: 'block',
    message: { en: 'Withdrawn.' },
    appliesTo: { platform: true }
  });
  const f = filter([g1, g2]);
  const out = f.push('secretproject is foo');
  assert.ok(out.blocked, 'the second guardrail refuses at once');
  assert.equal(out.release, '');
});

test('a held tail starts at a word', () => {
  assert.equal(cutAtWordStart('Das ist Selbst', 14), 8);
  assert.equal(cutAtWordStart('Das ist ', 8), 8);
  assert.equal(cutAtWordStart('Das ist Selbst', 10), 8);
  assert.equal(cutAtWordStart('a b', 2), 2);
  // A run longer than the bound is cut where it was.
  const long = 'x'.repeat(MAX_HOLD_BACK * 2);
  assert.equal(cutAtWordStart(long, long.length), long.length);
});

test('the request parts: system prompt, own words, files and history apart', () => {
  const parts = partsFromMessages([
    { role: 'system', content: 'Be brief.' },
    { role: 'user', content: 'first question' },
    { role: 'assistant', content: 'first answer' },
    {
      role: 'user',
      content:
        'Summarise this <content type="document" origin="upload" name="a.pdf">IBAN inside</content> please'
    }
  ]);
  const byPart = Object.fromEntries(parts.map(p => [p.part, p.text]));
  assert.equal(byPart.systemPrompt, 'Be brief.');
  assert.equal(byPart.userMessage, 'Summarise this  please');
  assert.match(byPart.attachments, /IBAN inside/);
  assert.equal(byPart.history, 'first question\n\nfirst answer');
  assert.deepEqual(splitUserMessage('plain'), { userMessage: 'plain', attachments: '' });
});

test('splitting a message stays fast on many unclosed document tags', () => {
  const hostile = '<content\ttype="document"'.repeat(20000);
  const started = Date.now();
  assert.deepEqual(splitUserMessage(hostile), { userMessage: hostile, attachments: '' });
  assert.ok(Date.now() - started < 500);
  assert.deepEqual(
    splitUserMessage('a <content type="document">x</content> b <content type="other">y</content>'),
    {
      userMessage: 'a  b <content type="other">y</content>',
      attachments: '<content type="document">x</content>'
    }
  );
});

test('array content parts are read as text', () => {
  const parts = partsFromMessages([
    { role: 'user', content: [{ type: 'text', text: 'hello' }, { type: 'image_url' }] }
  ]);
  assert.deepEqual(parts, [{ part: 'userMessage', text: 'hello' }]);
});

test('a secret longer than the pattern cap is still held whole', () => {
  const long = `k${'Zq8vR2mT6wLp4XyN9cB1'.repeat(15)}`;
  const g = [guardrail([{ type: 'secrets' }])];
  const text = `here: ${long.slice(0, 280)}`;
  assert.equal(holdBackLength(text, g, { secrets: () => [long] }), 280);
});

test('images of an answer pass, are recorded or refuse it, as the guardrail says', () => {
  const words = [{ type: 'wordlist', label: 'w', words: ['Falcon'] }];
  const withPolicy = policy =>
    compileGuardrail({
      id: `g-${policy}`,
      name: { en: 'G' },
      stages: ['output'],
      detectors: words,
      action: 'observe',
      nonTextAnswers: policy,
      message: { en: 'Withdrawn.' },
      appliesTo: { platform: true }
    });

  // pass: nothing recorded for the image.
  let results = null;
  let f = new OutputFilter({
    guardrails: [withPolicy('pass')],
    secrets: () => [],
    language: 'en',
    onResults: r => (results = r)
  });
  assert.equal(f.holdsNonText, false);
  f.addNonText(2);
  f.push('An image for you.');
  assert.equal(f.flush().blocked, null);
  assert.equal(results[0].action, 'pass');
  assert.equal(results[0].kinds.unreadable, undefined);

  // record: let through, counted under the kind `unreadable`.
  f = new OutputFilter({
    guardrails: [withPolicy('record')],
    secrets: () => [],
    language: 'en',
    onResults: r => (results = r)
  });
  f.addNonText(2);
  f.push('An image for you.');
  const recorded = f.flush();
  assert.equal(recorded.blocked, null);
  assert.equal(results[0].action, 'observe');
  assert.deepEqual(results[0].kinds, { unreadable: 2 });

  // block: the answer is refused with the guardrail's message.
  f = new OutputFilter({
    guardrails: [withPolicy('block')],
    secrets: () => [],
    language: 'en',
    onResults: r => (results = r)
  });
  assert.equal(f.holdsNonText, true);
  f.addNonText(1);
  f.push('An image for you.');
  const refused = f.flush();
  assert.equal(refused.blocked.message, 'Withdrawn.');
  assert.deepEqual(refused.blocked.kinds, ['unreadable']);
  assert.equal(results[0].action, 'block');

  // block without images: the answer passes.
  f = new OutputFilter({ guardrails: [withPolicy('block')], secrets: () => [], language: 'en' });
  f.push('Only text.');
  assert.equal(f.flush().blocked, null);
});

test('a number that needs the words before it is caught while the answer streams', () => {
  for (const [kind, pieces, value] of [
    [
      'deTaxNumber',
      ['Ihre Steuernummer lautet', ' 181', '/815/', '08155', ' und', ' mehr.'],
      '181/815/08155'
    ],
    [
      'deVatId',
      ['Unsere USt-IdNr. ist DE', ' 811', ' 569', ' 869', ' – danke', ' sehr.'],
      '811 569 869'
    ]
  ]) {
    const f = filter([guardrail([{ type: 'builtin', patterns: [kind] }])]);
    let shown = '';
    let blocked = null;
    for (const piece of pieces) {
      const out = f.push(piece);
      shown += out.release;
      blocked = blocked || out.blocked;
      if (blocked) break;
    }
    assert.ok(blocked, `${kind} is refused before the answer ends`);
    assert.ok(!shown.includes(value.split(/[ /]/u)[0]), `${kind}: no digit of the value was shown`);
  }
});

test('text released before a match is read only from a word start', () => {
  const g = [guardrail([{ type: 'wordlist', label: 'w', words: ['mord'] }])];
  const f = filter(g);
  let blocked = null;
  for (const piece of ['x'.repeat(60), ' Selbst', 'mord', ' ist', ' ein', ' Wort', ' hier.']) {
    blocked = blocked || f.push(piece).blocked;
  }
  assert.equal(blocked, null);
  assert.equal(f.flush().blocked, null);
});
