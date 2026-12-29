// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps
import { splitUnits } from '../services/investigation/units.js';
import { findDates, dateIsIn } from '../services/investigation/dates.js';
import { checkSentence } from '../services/investigation/checks.js';
import { buildWorkspace } from '../services/investigation/pipeline.js';

describe('investigation: lines of a page', () => {
  const page = `Prüfstelle Musterstadt                                   Blatt 12
Vermerk

Am 14.03.2025 gegen 21:40 Uhr fuhr ein Trans-
porter auf den Hof. Der Zeuge, geb. am 3. Mai 1980, sagte z. B. nichts dazu.

Datum        Uhrzeit   Nummer
14.03.2025   21:40     0171 392`;

  test('splits sentences and table rows and joins words broken at the line end', () => {
    const texts = splitUnits(page).map(u => u.text);
    expect(texts).toContain('Am 14.03.2025 gegen 21:40 Uhr fuhr ein Transporter auf den Hof.');
    expect(texts).toContain('Der Zeuge, geb. am 3. Mai 1980, sagte z. B. nichts dazu.');
    expect(texts).toContain('14.03.2025 21:40 0171 392');
  });

  test('every unit points at its own characters', () => {
    for (const u of splitUnits(page)) {
      const raw = page.slice(u.start, u.end);
      expect(raw.replace(/-\s*\n\s*/g, '').replace(/\s+/g, ' ')).toBe(u.text);
    }
  });
});

describe('investigation: dates', () => {
  test.each([
    ['am 14.03.2025', '2025-03-14'],
    ['am 3. Mai 2024', '2024-05-03'],
    ['on March 5, 2001', '2001-03-05'],
    ['on 3/14/2001', '2001-03-14'],
    ['im März 2025', '2025-03']
  ])('%s', (text, iso) => expect(findDates(text)[0].iso).toBe(iso));

  test('a short date fits any year, another day does not', () => {
    expect(dateIsIn('2025-03-14', 'am 14.03. abends')).toBe(true);
    expect(dateIsIn('2025-03-15', 'am 14.03. abends')).toBe(false);
  });
});

describe('investigation: a sentence and its source', () => {
  const sourceText = 'Am Folgetag lud Herr Jansen 11 Paletten auf (1.250,00 EUR).';
  test('accepts what the source says', () => {
    expect(
      checkSentence({
        sentence: 'Am 15.03.2025 lud Jansen elf Paletten für 1250 Euro auf.',
        sourceText,
        date: '2025-03-15',
        names: ['Jansen']
      })
    ).toEqual([]);
  });
  test('rejects another number, date, person and a judgement', () => {
    const problems = checkSentence({
      sentence: 'Am 16.03.2025 lud Oster offensichtlich zwölf Paletten auf.',
      sourceText,
      date: '2025-03-15',
      names: ['Peter Oster', 'Jansen']
    });
    expect(problems).toEqual([
      'date:16.03.2025',
      'number:12',
      'name:Peter Oster',
      'judgement:offensichtlich'
    ]);
  });
  test('repeats a judging word only if the source uses it', () => {
    expect(
      checkSentence({
        sentence: 'Laut Anna Bahr ist er ein Lügner und unglaubwürdig.',
        sourceText: 'Er ist unglaubwürdig, ein Lügner.'
      })
    ).toEqual([]);
  });
});

describe('investigation: workspace', () => {
  const documents = [
    {
      id: 'D01',
      title: 'Anzeige',
      pages: [
        {
          page: 1,
          text: 'Anzeige vom 02.04.2025\n\nAm 13.03.2025 kamen 48 Geräte an.\n\nVS-NfD: Hinweis einer Vertrauensperson auf Herrn Meyer.'
        }
      ]
    },
    {
      id: 'D02',
      title: 'Lieferschein',
      pages: [{ page: 1, text: 'Lieferschein\n\nAm 14.03.2025 kamen 24 Geräte an.' }]
    }
  ];
  const seen = [];
  const complete = async ({ step, messages }) => {
    const text = messages[1].content;
    seen.push(text);
    const first = text.includes('Document D01');
    if (step === 'header')
      return {
        type: first ? 'Strafanzeige' : 'Lieferschein',
        date: first ? '2025-04-02' : null,
        author: null,
        person: first ? 'Bahr, Anna' : null,
        role: first ? 'Anzeigende' : null,
        status: 'none'
      };
    if (step === 'statements') {
      const n = Number(text.match(/\[(\d+)\] Am 1/)[1]);
      return {
        statements: first
          ? [
              {
                u: [n],
                s: 'Am 13.03.2025 kamen 48 Geräte an.',
                d: '2025-03-13',
                t: null,
                p: null,
                k: 'event'
              },
              {
                u: [n],
                s: 'Am 13.03.2025 kamen 99 Geräte an.',
                d: '2025-03-13',
                t: null,
                p: null,
                k: 'event'
              }
            ]
          : [
              {
                u: [n],
                s: 'Am 14.03.2025 kamen 24 Geräte an.',
                d: '2025-03-14',
                t: '25:00',
                p: null,
                k: 'event'
              }
            ]
      };
    }
    if (step === 'merge') return { groups: [[1, 2]] };
    if (step === 'candidates') return { numbers: [1, 2] };
    if (step === 'conflict')
      return {
        question: 'Wie viele Geräte kamen an?',
        topic: 'Zahl der Geräte',
        a: '48 Geräte',
        b: '24 Geräte',
        both: false,
        kind: 'amount',
        corrected: false
      };
    return {};
  };

  test('shows only what the lines carry, names both sides and leaves the conclusion empty', async () => {
    const r = await buildWorkspace({
      caseInfo: { caseId: 'c', language: 'de' },
      documents,
      complete
    });
    const sentences = r.report.sections.flatMap(s => s.sentences);
    expect(sentences.length).toBeGreaterThan(0);
    for (const s of sentences) {
      expect(s.sources.length).toBeGreaterThan(0);
      for (const q of s.sources)
        expect(documents.find(d => d.id === q.docId).pages.some(p => p.page === q.page)).toBe(true);
    }
    expect(r.statements[0].text).toBe('Laut Anna Bahr: Am 13.03.2025 kamen 48 Geräte an.');
    expect(r.statements[1]).toMatchObject({ verbatim: true });
    expect(JSON.stringify(r.report)).not.toMatch(/99 Geräte/);
    expect(r.events.map(e => e.date)).toEqual(['2025-03-13', '2025-03-14', '2025-04-02']);
    expect(r.events[1].time).toBeUndefined();
    expect(r.contradictions).toHaveLength(1);
    expect(r.contradictions[0].sides.map(s => s.source.docId)).toEqual(['D01', 'D02']);
    expect(r.report.sections.find(s => s.human)).toMatchObject({ id: 'conclusion', sentences: [] });
  });

  test('keeps a classified passage away from the model and out of the result', async () => {
    const r = await buildWorkspace({
      caseInfo: { caseId: 'c', language: 'de' },
      documents,
      complete
    });
    expect(seen.join('\n')).not.toMatch(/Meyer/);
    expect(JSON.stringify(r)).not.toMatch(/Meyer/);
    expect(r.protectedPassages).toHaveLength(1);
  });
});
