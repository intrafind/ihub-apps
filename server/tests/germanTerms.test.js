#!/usr/bin/env node

// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * German word forms and compounds in the keyword search of projects and long
 * documents: a hand-made probe of pairs that must and must not find each other,
 * the ranking (the word as asked first), and that English texts are left alone.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { GermanVocabulary, foldGerman, stemGerman } from '../sources/germanTerms.js';
import { buildCorpusIndex, searchCorpus } from '../sources/documentRetrieval.js';

const pairs = text =>
  text
    .trim()
    .split('\n')
    .map(line => line.trim().split(/\s+/));

/** Query, word in the text. */
const MUST_MATCH = pairs(`
  Häuser Haus
  Haus Häuser
  Haeuser Haus
  Buch Bücher
  Vertrag Verträge
  Vertrag Vertrages
  Städte Stadt
  Straße Strasse
  Strasse Straßen
  Mitarbeiter Mitarbeitern
  Mitarbeiterin Mitarbeiterinnen
  Rechnung Rechnungen
  Ergebnis Ergebnisse
  Firma Firmen
  Thema Themen
  Museum Museen
  Datum Daten
  Zug Züge
  Kind Kindern
  Amt Ämter
  Steuer Umsatzsteuer
  Steuer Lohnsteuern
  Steuern Umsatzsteuer
  Steuer Steuerberater
  Buch Kinderbuch
  Bücher Kinderbuch
  Haus Krankenhäuser
  Vertrag Arbeitsvertrag
  Verträge Mietvertrag
  Kündigung Kündigungsfrist
  Frist Kündigungsfristen
  Versicherung Krankenversicherung
  Rat Stadtrat
  Rat Aufsichtsräte
  Amt Finanzamt
  Reise Dienstreise
  Reise Reisekosten
  Umsatzsteuer Umsatz-Steuer
  Umsatz-Steuer Umsatzsteuer
  Arbeitsvertrag Vertrag
  Zähler Stromzähler
`);

const MUST_NOT_MATCH = pairs(`
  Reis Reise
  Reis Reisen
  Reis Kreise
  Eis Reise
  Eis Kreis
  Rat Heirat
  Rat Vorrat
  Rat Monat
  Rat Rate
  Rat Apparat
  Rat Literatur
  Amt Gesamt
  Amt Beamte
  Art Karten
  Art Garten
  Tag Vertag
  Haft Gesellschaft
  Haft dauerhaft
  Tisch politisch
  Not Note
  Ohr Bohrer
  Eisen Reisen
  zahlen zählen
  fordern fördern
  Zahl Stromzähler
  Kuchen Küche
  Ring Hering
  Bau Bauch
  Schaft Wirtschaft
  Frage Nachfrage
  Nehmen Unternehmen
`);

/** The words the compounds of the probe are made of, as any longer text holds them. */
const BACKGROUND =
  'Der Strom, der Umsatz und der Lohn sind für die Kinder nicht wichtig, sagt der Berater. ' +
  'Die Kranken und die Arbeit stehen mit der Miete, den Kosten und der Kündigung in der Akte. ' +
  'Die Frist für die Finanzen der Stadt und die Aufsicht über den Dienst ist lang. ' +
  'Die Politik der Wirtschaft, die Gesellen und die Dauer der Arbeiten sind bekannt.';

function probe(list) {
  const docs = list.map(([, word], i) => ({ id: String(i), text: `Hier steht ${word} im Text.` }));
  const index = buildCorpusIndex([...docs, { id: 'background', text: BACKGROUND }]);
  return list
    .filter(([query], i) => searchCorpus(index, query).some(hit => hit.docId === String(i)))
    .map(pair => pair.join(' → '));
}

describe('German search probe', () => {
  it('finds other forms of a word and compounds with it', () => {
    const found = new Set(probe(MUST_MATCH));
    const missed = MUST_MATCH.map(pair => pair.join(' → ')).filter(pair => !found.has(pair));
    assert.deepEqual(missed, []);
  });

  it('does not find words that only look alike', () => {
    assert.deepEqual(probe(MUST_NOT_MATCH), []);
  });

  it('finds decomposed umlauts, as PDF files hold them', () => {
    const text = 'Hier stehen die Häuser im Text.'.normalize('NFD');
    const index = buildCorpusIndex([{ id: 'a', text }]);
    assert.equal(searchCorpus(index, 'Haus').length, 1);
  });
});

describe('ranking of German relatives', () => {
  const rank = (texts, query) => {
    const index = buildCorpusIndex(Object.entries(texts).map(([id, text]) => ({ id, text })));
    return searchCorpus(index, query).map(hit => hit.docId);
  };

  it('puts the word as asked before its forms, and those before compounds', () => {
    const texts = {
      compound: 'Hier steht die Umsatzsteuer im Text.',
      form: 'Hier stehen die Verträge im Text.',
      steuer: 'Hier steht die Steuer im Text.',
      vertrag: 'Hier steht der Vertrag im Text.',
      mietvertrag: 'Hier steht der Mietvertrag im Text.',
      other: 'Der Umsatz und die Miete sind für das Jahr bekannt.'
    };
    assert.deepEqual(rank(texts, 'Steuer'), ['steuer', 'compound']);
    assert.deepEqual(rank(texts, 'Vertrag'), ['vertrag', 'form', 'mietvertrag']);
  });

  it('does not let many different compounds outrank the word itself', () => {
    const texts = {
      compounds:
        'Hier stehen Umsatzsteuer, Lohnsteuer, Erbschaftsteuer, Gewerbesteuer und Grundsteuer.',
      word: 'Hier steht die Steuer mit vielen anderen Dingen im Text.',
      other: 'Der Umsatz, der Lohn, die Erbschaft, das Gewerbe und der Grund sind bekannt.'
    };
    assert.equal(rank(texts, 'Steuer')[0], 'word');
  });

  it('finds a compound with a first part no text holds, by its last part', () => {
    const texts = { a: 'Hier steht die Umsatzsteuer im Text.', b: 'Das ist ein anderer Text.' };
    assert.deepEqual(rank(texts, 'Steuer'), ['a']);
  });
});

describe('English texts', () => {
  const text =
    'The united team can configure the server. A rat is an animal, and this is about the server.';

  it('add no words to the German vocabulary, headings and tables included', () => {
    const table = '# Settings\n\n| Name | Value |\n| ---- | ----- |\n| port | 3000 |';
    const index = buildCorpusIndex([{ id: 'a', text: `${text}\n\n${table}` }]);
    assert.equal(index.german.size, 0);
  });

  it('are not expanded for an English query next to German texts', () => {
    const index = buildCorpusIndex([
      { id: 'en', text },
      { id: 'de', text: 'Die Räte und die Rechnungen sind in der Akte.' }
    ]);
    const hits = searchCorpus(index, 'What is a rat?');
    assert.deepEqual(
      hits.map(hit => hit.docId),
      ['en']
    );
  });

  it('keep their words English for a few keywords, next to a German sentence', () => {
    const parts = ['server port', 'server rate', 'the servers'].map((words, i) => ({
      id: `en${i}`,
      text: `This is about ${words} and how you configure it.`
    }));
    const german = { id: 'de', text: 'Die Einstellungen sind auf dem Datenserver.' };
    const other = { id: 'de2', text: 'Die Daten und der Server sind in der Akte.' };
    const ids = query => searchCorpus(buildCorpusIndex([...parts, german, other]), query);
    assert.equal(
      ids('server port').some(hit => hit.docId === 'de'),
      false
    );
    assert.equal(
      ids('Wo ist der Server?').some(hit => hit.docId === 'de'),
      true
    );
  });
});

describe('stemGerman', () => {
  it('gives all forms of a word one key', () => {
    for (const forms of [
      'Haus Hauses Häuser Häusern Haeuser',
      'Familie Familien',
      'Material Materialien Materials',
      'System Systeme Systemen Systems',
      'Ergebnis Ergebnisse Ergebnisses',
      'Reise Reisen',
      'zählen Zähler',
      'große großer grosses großen'
    ]) {
      const keys = new Set(forms.split(' ').map(word => stemGerman(word)));
      assert.equal(keys.size, 1, `${forms}: ${[...keys]}`);
    }
  });

  it('folds umlauts written as two letters, not every ae, oe or ue', () => {
    assert.equal(foldGerman('Haeuser'), 'hauser');
    assert.equal(foldGerman('Straße'), 'strasse');
    assert.equal(foldGerman('Steuer'), 'steuer');
    assert.equal(foldGerman('neue'), 'neue');
  });
});

describe('GermanVocabulary', () => {
  const vocabulary = words => {
    const german = new GermanVocabulary();
    for (const word of words.split(' ')) german.add(word);
    return german;
  };

  it('splits a compound into words of the texts only', () => {
    const german = vocabulary(
      'umsatz steuer erklärung arbeit vertrag erde geschichte körper stelle'
    );
    assert.deepEqual(german.split('Umsatzsteuererklärung'), ['umsatz', 'steuer', 'erklarung']);
    assert.deepEqual(german.split('Arbeitsvertrag'), ['arbeits', 'vertrag']);
    assert.deepEqual(german.split('Körperstelle'), ['korper', 'stelle']);
    assert.deepEqual(german.split('Grundsteuer'), []);
    assert.deepEqual(german.split('Steuer'), []);
  });

  it('says whether the word is the last part of a compound or another one', () => {
    const german = vocabulary('steuer umsatz berater umsatzsteuer steuerberater grundsteuer');
    assert.deepEqual(german.compounds('Steuer'), {
      heads: ['umsatzsteuer'],
      modifiers: ['steuerberater'],
      open: ['grundsteuer']
    });
  });

  it('answers with the terms the words were added under, also for words added later', () => {
    const german = new GermanVocabulary();
    german.add('häuser', 'häus');
    assert.deepEqual(german.forms('Haus'), ['häus']);
    assert.deepEqual(german.compounds('Haus').heads, []);
    german.add('landhaus', 'landhau');
    german.add('land');
    assert.deepEqual(german.compounds('Haus').heads, ['landhau']);
  });

  it('ignores what is no word: numbers, hashes, very long runs of letters', () => {
    const german = vocabulary(`a1b2 5.5.11 ${'x'.repeat(5000)}`);
    assert.equal(german.size, 0);
    assert.deepEqual(german.split('x'.repeat(5000)), []);
  });
});
