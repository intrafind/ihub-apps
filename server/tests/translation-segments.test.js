// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The model side of the document translation: groups, answers that are wrong
 * in every way models are wrong, and what the call may leave behind.
 *
 * Run: node --test server/tests/translation-segments.test.js
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { groupTexts, translateSegments } from '../services/translation/translateSegments.js';
import { createTranslationCall } from '../services/translation/translationCall.js';
import { splitUserMessage } from '../services/guardrails/messageParts.js';
import { buildTranslationMessages, parseTranslations } from '../services/translation/protocol.js';
import { rejectionOf, warningsOf } from '../services/translation/checks.js';
import { fakeLlmClient } from './helpers/fakeLlmClient.js';

const segmentsOf = (...sources) =>
  sources.map((source, index) => ({ id: index + 1, part: 1, source }));

/** A model that answers with `change(text, call)` per text; null leaves the text out. */
function modelWith(change, wrap = answer => answer) {
  const calls = [];
  const complete = async ({ messages }) => {
    const asked = messages.at(-1).content;
    calls.push(messages);
    return wrap(
      [...asked.matchAll(/<s(\d+)>([\s\S]*?)<\/s\1>/g)]
        .map(([, id, text]) => [id, change(text, calls.length)])
        .filter(([, text]) => text !== null)
        .map(([id, text]) => `<s${id}>${text}</s${id}>`)
        .join('\n')
    );
  };
  return { calls, complete };
}

const translate = (segments, model) =>
  translateSegments(segments, { targetLanguage: 'de', complete: model.complete });

describe('a model with a small context window', () => {
  it('sends smaller groups, and keeps the text that is too long on its own', async () => {
    const model = modelWith(text => `DE ${text}`);
    const complete = async request => {
      if (request.messages.at(-1).content.includes('endless')) {
        throw Object.assign(new Error('too long'), { code: 'CONTEXT_WINDOW_EXCEEDED' });
      }
      return model.complete(request);
    };
    // Far from each other, so the long text is not sent along as context.
    const others = Array.from({ length: 12 }, (_, index) => `Text number ${index + 1}`);
    const result = await translate(segmentsOf(...others, 'endless'), { complete });
    assert.equal(result.translations.get(1), 'DE Text number 1');
    assert.equal(result.translations.has(13), false);
    assert.deepEqual(
      result.findings.filter(({ id }) => id === 13).map(({ code }) => code),
      ['untranslated']
    );
  });

  it('starts no more calls for a group that is too long when another one failed', async () => {
    let calls = 0;
    let release;
    const hasFailed = new Promise(resolve => (release = resolve));
    const complete = async () => {
      calls += 1;
      if (calls === 2) {
        release();
        throw Object.assign(new Error('blocked'), { code: 'TRANSLATION_BLOCKED' });
      }
      await hasFailed;
      throw Object.assign(new Error('too long'), { code: 'CONTEXT_WINDOW_EXCEEDED' });
    };
    const long = Array.from({ length: 40 }, (_, index) => `Text number ${index + 1}`);
    await assert.rejects(translate(segmentsOf(...long, 'The last text'), { complete }), {
      code: 'TRANSLATION_BLOCKED'
    });
    assert.equal(calls, 2);
  });
});

describe('grouping', () => {
  it('keeps every text once, in order, and slides together', () => {
    const items = Array.from({ length: 130 }, (_, i) => ({
      source: `Text ${i}`,
      part: Math.floor(i / 7)
    }));
    const groups = groupTexts(items);
    assert.deepEqual(groups.flat(), items);
    assert.ok(groups.every(group => group.length <= 40));
    for (let i = 1; i < groups.length; i += 1) {
      assert.notEqual(groups[i][0].part, groups[i - 1].at(-1).part);
    }
  });

  it('puts a text that is longer than a group in a group of its own', () => {
    const long = { source: 'word '.repeat(4000), part: 1 };
    assert.deepEqual(
      groupTexts([{ source: 'a', part: 1 }, long, { source: 'b', part: 1 }]).map(g => g.length),
      [1, 1, 1]
    );
  });
});

describe('reading an answer', () => {
  it('takes the texts out of whatever stands around them', () => {
    assert.deepEqual(
      parseTranslations('Sure! ```\n<s2>zwei</s2>\n<s1>eins\n und</s1>``` <s9>x</s9>', 3),
      ['eins und', 'zwei', null]
    );
  });

  it('drops a text that is cut off or given twice with different words', () => {
    assert.deepEqual(parseTranslations('<s1>a</s1><s1>b</s1><s2>c</s2><s3>cut o', 3), [
      null,
      'c',
      null
    ]);
  });
});

describe('checks', () => {
  it('refuses what cannot be used', () => {
    assert.equal(rejectionOf('The <g1>big</g1> one', 'Der <g1>große</g1>'), null);
    assert.equal(rejectionOf('a', null), 'missing');
    assert.equal(rejectionOf('Hello', ' '), 'empty');
    assert.equal(rejectionOf('The <g1>big</g1> one', 'Der große'), 'markers');
    assert.equal(rejectionOf('<g1>a</g1><g2>b</g2>', '<g1>a<g2>b</g1></g2>'), 'markers');
    assert.equal(rejectionOf('Hello', 'Hallo </s1>'), 'markers');
    assert.equal(
      rejectionOf('Hello', 'Here is the translation you asked for: '.repeat(3)),
      'tooLong'
    );
    assert.equal(
      rejectionOf('Write to a@b.de', "Schreiben Sie an <pii type='email' id='1'/>"),
      'maskedValue'
    );
    assert.equal(
      rejectionOf('Write to a@b.de', 'Schreiben Sie an <pii type="Email" id="1" />'),
      'maskedValue'
    );
    assert.equal(rejectionOf('See [Figure 1]', 'Siehe [Abbildung 1]'), null);
    assert.equal(
      rejectionOf(
        'Write to a@b.de. See [REDACTED].',
        'An <pii type="email" id="1"></pii>. Siehe Abbildung 1.'
      ),
      'maskedValue'
    );
    assert.equal(
      rejectionOf("Field <pii type='name' id='1'/>", "Feld <pii type='name' id='1'/>"),
      null
    );
  });

  it('points at what a person should look at', () => {
    assert.deepEqual(warningsOf('1,000.5 kg', '1.000,5 kg'), []);
    assert.deepEqual(warningsOf('15 days', '51 Tage'), ['numbersDiffer']);
    assert.deepEqual(warningsOf('15.42 kg', '42,15 kg'), ['numbersDiffer']);
    assert.deepEqual(warningsOf('Growth 2.5%', 'Wachstum 25 %'), ['numbersDiffer']);
    assert.deepEqual(warningsOf('15 days', '1,5 Tage'), ['numbersDiffer']);
    assert.deepEqual(warningsOf('1,234,567.8 at 3.5%', '1.234.567,8 zu 3,5 %'), []);
    assert.deepEqual(warningsOf('At 2:30 price 15.42', 'Um 2:30 Preis 42,15'), ['numbersDiffer']);
    assert.deepEqual(warningsOf('At 2:30 price 15.42', 'Preis 15,42 um 2.30 Uhr'), []);
    assert.deepEqual(warningsOf('5-10 days, 1,000 users', '5 bis 10 Tage, 1.000 Nutzer'), []);
    assert.deepEqual(warningsOf('5-10 days', '510 Tage'), ['numbersDiffer']);
    assert.deepEqual(warningsOf('Bis 1.3. um 2.30 Uhr', 'Until 3/1 at 2:30'), []);
    assert.deepEqual(warningsOf('On 3/1/2027 at 2:30', 'Am 1.3.2027 um 2.30'), []);
    assert.deepEqual(warningsOf('15 days', '16 Tage'), ['numbersDiffer']);
    assert.deepEqual(warningsOf('9 a.m. to 10 p.m.', '9 bis 22:00 Uhr'), []);
    assert.deepEqual(warningsOf('Um 14:30 Uhr', 'At 2:30 pm'), []);
    assert.deepEqual(warningsOf('Until 10 p.m.', 'Bis 10 Uhr'), ['numbersDiffer']);
    assert.deepEqual(warningsOf('Until 12 am', 'Bis 0 Uhr'), []);
    assert.deepEqual(warningsOf('The 12 most frequent', 'Die 12 am häufigsten genannten'), []);
    assert.deepEqual(warningsOf('The 13 most frequent', 'Die 12 am häufigsten genannten'), [
      'numbersDiffer'
    ]);
    assert.deepEqual(warningsOf('See https://a.de/x.', 'Siehe https://a.de/y.'), [
      'addressDiffers'
    ]);
    assert.deepEqual(warningsOf('This one did not change', 'This one did not change'), [
      'unchanged'
    ]);
    assert.deepEqual(warningsOf('IntraFind iFinder', 'IntraFind iFinder'), []);
  });
});

describe('translating with models that get things wrong', () => {
  const LONGER = text =>
    text.replace(/(^|>)([^<]*\p{L}[^<]*)/gu, (_, tag, words) => `${tag}${words}en`);

  it('asks once for the same words and gives both texts the translation', async () => {
    const model = modelWith(text => `${text}!`);
    const { translations } = await translate(segmentsOf('Yes', 'No', 'Yes'), model);
    assert.deepEqual(
      [...translations],
      [
        [1, 'Yes!'],
        [3, 'Yes!'],
        [2, 'No!']
      ]
    );
    assert.equal(model.calls[0][1].content.match(/<s\d+>/g).length, 2);
  });

  it('asks again only for the texts that came back wrong', async () => {
    const model = modelWith((text, call) => (call === 1 && text === 'two' ? null : `${text}x`));
    const { translations, findings } = await translate(segmentsOf('one', 'two', 'three'), model);
    assert.equal(translations.get(2), 'twox');
    assert.equal(model.calls.length, 2);
    assert.match(model.calls[1][1].content, /Texts to translate:\n<s1>two<\/s1>\n<\/content>$/);
    assert.deepEqual(findings, []);
  });

  it('gives up the formatting before it gives up the text, and keeps the breaks', async () => {
    const model = modelWith(text => LONGER(text).replace(/<\/?g\d+>/g, ''));
    const { translations, findings } = await translate(
      segmentsOf('The <g1>big</g1> one<x1/>and more'),
      model
    );
    assert.equal(translations.get(1), 'The big oneen<x1/>and moreen');
    assert.deepEqual(findings, [{ id: 1, part: 1, code: 'formattingLost' }]);
  });

  it('keeps the original when no answer can be used', async () => {
    for (const wrap of [
      () => 'I am sorry, I cannot do that.',
      () => '{"1": "Hallo"}',
      answer => answer.replace(/<\/s\d+>/g, ''),
      () => ''
    ]) {
      const model = modelWith(text => text, wrap);
      const { translations, findings } = await translate(segmentsOf('Hello', 'World'), model);
      assert.equal(translations.size, 0);
      assert.deepEqual(
        findings.map(({ id, code }) => [id, code]),
        [
          [1, 'untranslated'],
          [2, 'untranslated']
        ]
      );
      assert.ok(model.calls.length <= 4, 'a bad model must not be asked forever');
    }
  });

  it('stops at an error that ends the work', async () => {
    let calls = 0;
    const complete = async () => {
      calls += 1;
      throw Object.assign(new Error('no quota'), { code: 'QUOTA_EXCEEDED' });
    };
    const segments = Array.from({ length: 400 }, (_, i) => ({ id: i, part: i, source: `T ${i}` }));
    await assert.rejects(translateSegments(segments, { targetLanguage: 'de', complete }), {
      code: 'QUOTA_EXCEEDED'
    });
    assert.ok(calls <= 2);
  });

  it('lets a running call end before it passes the error on', async () => {
    let started = 0;
    let ended = 0;
    const complete = async () => {
      started += 1;
      if (started === 1) throw Object.assign(new Error('no quota'), { code: 'QUOTA_EXCEEDED' });
      await new Promise(resolve => setTimeout(resolve, 20));
      ended += 1;
      return '';
    };
    const segments = Array.from({ length: 80 }, (_, i) => ({ id: i, part: i, source: `T ${i}` }));
    await assert.rejects(translateSegments(segments, { targetLanguage: 'de', complete }), {
      code: 'QUOTA_EXCEEDED'
    });
    assert.deepEqual([started, ended], [2, 1]);
  });

  it('counts every text as progress', async () => {
    const seen = [];
    await translateSegments(segmentsOf('a', 'b', 'a'), {
      targetLanguage: 'de',
      complete: modelWith(text => text).complete,
      onProgress: ({ done, total }) => seen.push([done, total])
    });
    assert.deepEqual(seen, [
      [0, 3],
      [3, 3]
    ]);
  });
});

describe('the call to the model', () => {
  it('sends the texts as a document, for the guardrails of attached files', () => {
    const [{ content }] = buildTranslationMessages({
      texts: ['Hello'],
      before: 'Title',
      targetLanguage: 'de'
    }).slice(-1);
    const { userMessage, attachments } = splitUserMessage(content);
    assert.match(attachments, /Title[\s\S]*<s1>Hello<\/s1>/);
    assert.doesNotMatch(userMessage, /Title|Hello/);
  });

  it('stops when a guardrail held the answer back', async () => {
    const llmClient = fakeLlmClient(async () => ({ content: 'No.', finishReason: 'guardrail' }));
    const complete = createTranslationCall({ llmClient, model: { id: 'm' } });
    await assert.rejects(complete({ messages: [], sourceTokens: 1 }), {
      code: 'TRANSLATION_BLOCKED'
    });
  });

  it('leaves room for the question in a small context window', async () => {
    let sent;
    const llmClient = fakeLlmClient(async params => ((sent = params), { content: '' }));
    const complete = createTranslationCall({ llmClient, model: { id: 'm', contextWindow: 4096 } });
    await complete({ messages: [], sourceTokens: 1500 });
    assert.equal(sent.options.maxTokens, 2048);
    await complete({ messages: [{ content: 'word '.repeat(2500) }], sourceTokens: 1500 });
    assert.ok(sent.options.maxTokens > 500 && sent.options.maxTokens < 4096 - 2500);
  });

  it('leaves no run behind, keeps guardrails on, and stays within the model', async () => {
    let sent;
    const llmClient = fakeLlmClient(async params => {
      sent = params;
      return { content: '<s1>Hallo</s1>' };
    });
    const user = { id: 'u1' };
    const complete = createTranslationCall({
      llmClient,
      model: { id: 'm', maxOutputTokens: 2000 },
      user
    });
    assert.equal(await complete({ messages: [], sourceTokens: 1500 }), '<s1>Hallo</s1>');
    assert.equal(sent.telemetry.autoRun, false);
    assert.equal(sent.telemetry.runId, undefined);
    assert.equal(sent.telemetry.kind, 'translation');
    assert.equal('guardrails' in sent, false);
    assert.equal(sent.options.user, user);
    assert.equal(sent.options.thinkingEnabled, false);
    assert.equal(sent.options.maxTokens, 2000);
  });
});
