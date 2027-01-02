// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { test } from 'node:test';
import assert from 'node:assert/strict';
import configCache from '../configCache.js';
import promptService from '../services/PromptService.js';
import { answerLanguageLine, languageOfMessage } from '../utils/messageLanguage.js';

const user = (content, extra = {}) => ({ role: 'user', content, ...extra });

test('tells the language of a clear message', () => {
  const messages = {
    English: [
      'Which of the two offers is cheaper?',
      'Compare all ten in a table and tell me which one you recommend.\n\nFiles: offer_adler.md'
    ],
    German: ['Wie viel bekomme ich nach den Reiseregeln?', 'Fasse den Vertrag zusammen'],
    French: ['Quelle est la différence entre les deux contrats ?'],
    Spanish: ['¿Cuál es la diferencia entre los dos contratos y por qué?'],
    Italian: ['Qual è la differenza e come si calcola il totale con gli sconti?'],
    Dutch: ['Wat is het verschil en welke is voor ons het beste?'],
    Polish: ['Jaka jest różnica i jak się to oblicza?'],
    Portuguese: ['Qual é a diferença e como não pagar os juros da fatura?']
  };
  for (const [language, texts] of Object.entries(messages))
    for (const text of texts) assert.equal(languageOfMessage(text), language, text);
});

test('says nothing when the language is not clear', () => {
  const mail = 'Dear all,\nthe meeting is moved to Friday and you have to send the report to me.';
  for (const text of [
    '',
    'ok',
    'Q3 2026 EMEA',
    `Fasse zusammen:\n\n${mail}`,
    `${mail}\n\nÜbersetze das bitte und fasse es zusammen.`,
    'SELECT region, SUM(amount) FROM orders'
  ])
    assert.equal(languageOfMessage(text), null, text);
});

test('names the language of the newest message, or of the one before a short reply', () => {
  const question = user('Which of the two offers is cheaper?');
  assert.match(
    answerLanguageLine([question]),
    /^The user writes in English\. .*in English, unless/
  );
  assert.match(answerLanguageLine([question, user('ok 2026')]), /in English/);
  assert.match(answerLanguageLine([question, user('Und was ist mit den Kosten?')]), /in German/);
  assert.equal(answerLanguageLine([question, user('xyz '.repeat(40))]), '');
  assert.equal(answerLanguageLine([]), '');
});

test('a message in two languages names none, and no earlier one either', () => {
  const question = user('What is the minimum wage in this country?');
  const mixed = 'Please summarize: Der Vertrag ist für die Kunden und nicht für das Lager.';
  assert.equal(languageOfMessage(mixed), null);
  assert.equal(answerLanguageLine([question, user(mixed)]), '');
  assert.equal(
    languageOfMessage(
      'Bitte fasse zusammen: Der Vertrag ist für die Kunden und nicht für das Lager.'
    ),
    'German'
  );
});

test('leaves an app with a template of its own alone', () => {
  const text = 'This is the text of the letter for you.';
  const template = { en: 'Translate into {{targetLanguage}}: {{content}}' };
  assert.equal(answerLanguageLine([user(text, { promptTemplate: template })]), '');
  assert.match(answerLanguageLine([user(text, { promptTemplate: '{{content}}' })]), /English/);
});

test('the system prompt names the language for local models only', async t => {
  t.mock.method(configCache, 'getModels', () => ({
    data: [
      { id: 'small', provider: 'local' },
      { id: 'big', provider: 'openai' }
    ]
  }));
  const systemFor = async (modelId, outputSchema = null) => {
    const [system] = await promptService.processMessageTemplates(
      [user('Which of the two offers is cheaper?')],
      { id: 'chat', system: { en: 'You are helpful.' } },
      null,
      null,
      'de',
      outputSchema,
      null,
      null,
      null,
      null,
      null,
      modelId
    );
    return system.content;
  };
  assert.match(await systemFor('small'), /The user writes in English\. .*translation\.$/);
  assert.doesNotMatch(await systemFor('big'), /The user writes in/);
  assert.doesNotMatch(await systemFor('small', { type: 'object' }), /The user writes in/);
});
