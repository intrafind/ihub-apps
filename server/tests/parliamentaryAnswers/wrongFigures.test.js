// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Wrong figures in unusual writing, and the right ones beside them: a check
 * that lets the first pass is useless, one that strikes the second as well.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { checkDraft } from '../../services/parliamentaryAnswers/checkDraft.js';
import { parseDraft } from '../../services/parliamentaryAnswers/draftText.js';
import { numberOfWord, scan } from '../../services/parliamentaryAnswers/figures.js';
import { hasQuote, readSource } from '../../services/parliamentaryAnswers/sources.js';

const sourceOf = araw => ({
  id: 'S1',
  drs: '20/1',
  n: '1',
  date: '2025-02-01',
  title: 'Anträge',
  q: 'Wie viele?',
  araw
});

function check(
  source,
  sentence,
  { quote = source, question = 'Wie viele im Jahr 2024?', calc } = {}
) {
  return checkDraft(
    parseDraft(
      JSON.stringify({
        status: 'teilweise',
        sentences: [{ text: sentence, src: ['S1'], quote: [].concat(quote), calc: calc ?? null }],
        ministry: []
      })
    ),
    [sourceOf(source)],
    { question: { n: 1, text: question }, today: '2025-06-01' }
  );
}
const passes = (...args) => check(...args).sentences[0].ok;

const APPLICATIONS = 'Im Jahr 2024 wurden fünf zusätzliche Anträge bewilligt.';
const SPENDING = 'Im Jahr 2024 betrugen die Ausgaben 2 Millionen Euro.';

for (const [name, source, wrong, right] of [
  ['a scaled number word', SPENDING, 'drei Millionen Euro', 'zwei Millionen Euro'],
  ['a tens word', SPENDING, 'sechzig Millionen Euro', '2 Mio. Euro'],
  ['a compound word', SPENDING, 'fünfundzwanzig Millionen Euro', 'zwei Millionen Euro'],
  ['one and a half', SPENDING, 'anderthalb Millionen Euro', '2 Millionen Euro'],
  ['one million', SPENDING, 'eine Million Euro', '2 Millionen Euro'],
  ['a scale without a blank', SPENDING, '3Mio. Euro', '2Mio. Euro'],
  ['a scale in small letters without a blank', SPENDING, '3mio. Euro', '2mio. Euro'],
  ['thousands of euros without a blank', SPENDING, '3000T€', '2000T€'],
  ['a range with a scale in small letters', SPENDING, '3 bis 4 mio. Euro', '2 mio. Euro']
]) {
  test(`strikes a wrong amount: ${name}`, () => {
    const sentence = amount => `Im Jahr 2024 betrugen die Ausgaben ${amount}.`;
    assert.equal(passes(source, sentence(wrong)), false);
    assert.equal(passes(source, sentence(right)), true);
  });
}

test('strikes a wrong count in front of an adjective', () => {
  const sentence = count => `Im Jahr 2024 wurden ${count} zusätzliche Anträge bewilligt.`;
  for (const count of ['acht', 'null', '8', 'fünfzehn']) {
    assert.equal(passes(APPLICATIONS, sentence(count)), false, count);
  }
  assert.equal(passes(APPLICATIONS, sentence('fünf')), true);
});

test('strikes a count without its blank', () => {
  const source = 'Im Jahr 2024 wurden 317 Anträge bewilligt.';
  assert.equal(passes(source, 'Im Jahr 2024 wurden 12Anträge bewilligt.'), false);
});

test('missing data is not a zero', () => {
  const draft = 'Im Jahr 2024 wurden 0 Anträge bewilligt.';
  assert.equal(
    passes('Für 2024 liegen keine Angaben zur Anzahl der bewilligten Anträge vor.', draft),
    false
  );
  assert.equal(passes('Im Jahr 2023 wurden keine Anträge bewilligt.', draft), false);
  assert.equal(passes('Im Jahr 2024 wurden keine Beschwerden eingereicht.', draft), false);
  assert.equal(passes('Im Jahr 2024 wurden nicht alle Anträge bewilligt.', draft), false);
  assert.equal(
    passes('Im Jahr 2024 wurden Anträge bewilligt, aber keine Beschwerden eingereicht.', draft),
    false
  );
  assert.equal(passes('Im Jahr 2024 wurden keine Anträge bewilligt.', draft), true);
  assert.equal(passes('Im Jahr 2024 wurden keine neuen Anträge bewilligt.', draft), false);
  assert.equal(passes('Im Jahr 2024 wurden keine Anträge abgelehnt.', draft), false);
  assert.equal(
    passes(
      'Im Jahr 2024 wurden keine neuen Anträge bewilligt.',
      'Im Jahr 2024 wurden 0 neue Anträge bewilligt.'
    ),
    true
  );
});

test('a figure of the question is no evidence, a limit of the question is', () => {
  const source = 'Im Jahr 2024 wurden 120 Anträge bewilligt.';
  const question = 'Trifft es zu, dass im Jahr 2024 317 Anträge bewilligt wurden?';
  assert.equal(passes(source, 'Im Jahr 2024 wurden 317 Anträge bewilligt.', { question }), false);
  assert.equal(
    passes(source, 'Im Jahr 2024 wurden mehr als 317 Anträge bewilligt.', {
      question: 'Trifft es zu, dass im Jahr 2024 mehr als 317 Anträge bewilligt wurden?'
    }),
    false
  );
  assert.equal(
    passes(source, 'Im Jahr 2024 wurden 317 bis 400 Anträge bewilligt.', {
      question: 'Trifft es zu, dass im Jahr 2024 317 bis 400 Anträge bewilligt wurden?'
    }),
    false
  );
  assert.equal(
    passes(
      source,
      'Im Jahr 2024 wurden 120 Anträge von Betrieben mit mehr als 50 Personen bewilligt.',
      {
        question: 'Wie viele Anträge von Betrieben mit mehr als 50 Personen gab es 2024?'
      }
    ),
    true
  );
  assert.equal(
    passes(
      source,
      'Im Jahr 2024 wurden 120 Anträge für Kinder von 6 bis unter 14 Jahren bewilligt.',
      {
        question: 'Wie viele Anträge für Kinder von 6 bis unter 14 Jahren gab es 2024?'
      }
    ),
    true
  );
});

test('a count that looks like a year is compared as a count', () => {
  const source = 'Im Jahr 2024 wurden 1000 Anträge bewilligt.';
  assert.equal(passes(source, 'Im Jahr 2024 wurden 2024 Anträge bewilligt.'), false);
  assert.equal(passes(source, 'Im Jahr 2024 wurden 1000 Anträge bewilligt.'), true);
  for (const wrong of [
    '2024 Anträge wurden bewilligt.',
    'Es wurden 2024 neue Anträge bewilligt.'
  ]) {
    assert.equal(passes(source, wrong), false, wrong);
  }
  assert.equal(passes(source, '2024 wurden 1000 Anträge bewilligt.'), true);
  const years = 'In den Jahren 2023 und 2024 wurden 1000 Anträge bewilligt.';
  assert.equal(passes(years, 'In den Jahren 2023 und 2024 Anträge: 1000 Anträge.'), true);
});

test('a calculation gives the unit and the period of its parts', () => {
  const source = 'Im Jahr 2024 waren es 100 Euro und im Jahr 2024 außerdem 200 Euro.';
  const question = 'Wie hoch waren die Beträge in den Jahren 2023 und 2024?';
  const calc = (op, ...parts) => ({ question, calc: { op, parts } });
  const share = calc('anteil_prozent', '100', '200');
  assert.equal(passes(source, 'Der Anteil betrug 50 Euro.', share), false);
  assert.equal(passes(source, 'Der Anteil betrug 50 Prozent.', share), true);
  const sum = calc('summe', '100', '200');
  assert.equal(passes(source, 'Die Summe betrug 300 Prozent.', sum), false);
  assert.equal(passes(source, 'Die Summe betrug 300 Euro.', sum), true);
  const difference = calc('differenz', '200', '100');
  assert.equal(passes(source, 'Im Jahr 2023 betrug die Differenz 100 Euro.', difference), false);
  assert.equal(passes(source, 'Im Jahr 2024 betrug die Differenz 100 Euro.', difference), true);
  for (const [parts, op, right, wrong] of [
    ['10 Prozent und 12 Prozent', 'summe', '22 Prozent', '22 Prozentpunkte'],
    ['10 Prozentpunkte und 12 Prozentpunkte', 'summe', '22 Prozentpunkte', '22 Prozent'],
    ['10 Prozent und 12 Prozent', 'differenz', '2 Prozentpunkte', '2 Prozent']
  ]) {
    const shares = `Im Jahr 2024 waren es ${parts}.`;
    assert.equal(passes(shares, `Zusammen sind es ${right}.`, calc(op, '12', '10')), true, right);
    assert.equal(passes(shares, `Zusammen sind es ${wrong}.`, calc(op, '12', '10')), false, wrong);
  }
  const change = calc('veraenderung_prozent', '100', '200');
  const rose = compared => `Im Jahr 2024 stieg der Betrag gegenüber ${compared} um 100 Prozent.`;
  const years = 'Im Jahr 2023 waren es 100 Euro und im Jahr 2024 waren es 200 Euro.';
  for (const compared of ['2023', 'dem Jahr 2023', 'dem Vorjahr']) {
    assert.equal(passes(source, rose(compared), change), false, compared);
    assert.equal(passes(years, rose(compared), change), true, compared);
  }
});

test('the last published value keeps its sign', () => {
  const source = 'Im Jahr 2023 betrug der Saldo -100 Euro.';
  const { ministry } = check(source, source, {
    question: 'Wie hoch war der Saldo in den Jahren 2023 und 2024?'
  });
  assert.equal(ministry.find(entry => entry.last_known)?.last_known.value, '-100');
});

test('every part of a shortened quote stands in the source, in its order', () => {
  const read = readSource(sourceOf('Im Jahr 2024 wurden 317 Anträge der Länder bewilligt.'));
  assert.equal(hasQuote(read, 'Im Jahr 2024 wurden … Anträge … bewilligt.'), true);
  assert.equal(
    hasQuote(read, 'Im Jahr 2024 wurden … nicht … Anträge der Länder bewilligt.'),
    false
  );
  assert.equal(hasQuote(read, 'Im Jahr 2024 wurden … 12 … bewilligt.'), false);
  assert.equal(hasQuote(read, 'bewilligt … Im Jahr 2024 wurden'), false);
  const text = 'Im Jahr 2024 wurden 317 Anträge der Länder bewilligt.';
  const twice = readSource({ ...sourceOf(text), a: text });
  assert.equal(hasQuote(twice, 'bewilligt … Im Jahr 2024 wurden'), false);
});

test('reads German number words', () => {
  for (const [word, value] of [
    ['zwölf', 12],
    ['sechzehn', 16],
    ['siebzig', 70],
    ['einundzwanzig', 21],
    ['zweihundertfünfzig', 250],
    ['zweitausenddreihundert', 2300],
    ['zweieinhalb', 2.5]
  ]) {
    assert.equal(numberOfWord(word), value, word);
  }
  for (const word of ['achtung', 'einzeln', 'dreien', 'neuntes']) {
    assert.equal(numberOfWord(word), null, word);
  }
});

test('a long question is read in linear time', () => {
  const started = Date.now();
  scan('Im 1. Quartal und im Jahr 2020, im Jahr 2021 sowie 2022. '.repeat(3000));
  assert.ok(Date.now() - started < 3000);
});
