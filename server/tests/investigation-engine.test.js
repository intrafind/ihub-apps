// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps
import { marginLines, splitUnits, repeatedLines } from '../services/investigation/units.js';
import { cleanLink, formLinks, sameNames } from '../services/investigation/links.js';
import { findDates, dateIsIn, isRealDate, namesDay } from '../services/investigation/dates.js';
import { checkSentence, protectedInPages } from '../services/investigation/checks.js';
import { splitLongPages } from '../services/investigation/longPages.js';
import { buildWorkspace, placeOfRole, saidDate } from '../services/investigation/pipeline.js';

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

describe('investigation: dates without a full year', () => {
  test.each([
    'Am 21.03. 14:30 Uhr kam er.',
    'Am 21.03. 10 Uhr kam er.',
    'Am 21.03.14:30 kam er.',
    'Am 21.03. 1430 Uhr kam er.',
    'Am 21.03. 10 Personen.'
  ])('%s names no year', text => {
    expect(findDates(text)).toEqual([expect.objectContaining({ day: 21, month: 3 })]);
    expect(findDates(text)[0].year).toBeUndefined();
    expect(dateIsIn('2024-03-21', text)).toBe(true);
  });

  test('a year of two digits is of the last century when it would lie far ahead', () => {
    const near = String((new Date().getFullYear() + 1) % 100).padStart(2, '0');
    expect(findDates('Vorstrafe vom 03.05.98')[0].iso).toBe('1998-05-03');
    expect(findDates(`läuft bis 31.12.${near}`)[0].iso).toBe(`20${near}-12-31`);
    expect(findDates('am 21.03.24 14:30 Uhr')[0].iso).toBe('2024-03-21');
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
          text: 'Anzeige vom 02.04.2025\nAnzeigende: Bahr, Anna\n\nAm 13.03.2025 kamen 48 Geräte an.\n\nVS-NfD: Hinweis einer Vertrauensperson auf Herrn Meyer.'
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
    if (step === 'support') return { checks: [1, 2, 3].map(n => ({ n, ok: true, c: null })) };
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

  test('a larger model has the last word on a conflict when there is one', async () => {
    const conflicts = async verdict => {
      const steps = [];
      const { contradictions } = await buildWorkspace({
        caseInfo: { caseId: 'c', language: 'de' },
        documents,
        complete,
        recheck: async ({ step }) => {
          steps.push(step);
          return { verdict };
        }
      });
      expect(new Set(steps)).toEqual(new Set(['verdict']));
      return contradictions.length;
    };
    expect(await conflicts('contradiction')).toBe(1);
    expect(await conflicts('part and whole')).toBe(0);
    expect(await conflicts(undefined)).toBe(0);
  });

  test('a topic its passages do not carry is replaced by the kind of the difference', async () => {
    const topicFor = async topic => {
      const { contradictions } = await buildWorkspace({
        caseInfo: { caseId: 'c', language: 'de' },
        documents,
        complete: async request => ({
          ...(await complete(request)),
          ...(request.step === 'conflict' && { topic })
        })
      });
      expect(contradictions[0].text).toContain(`Zu „${contradictions[0].topic}“`);
      return contradictions[0].topic;
    };
    expect(await topicFor('Zahl der Geräte')).toBe('Zahl der Geräte');
    expect(await topicFor('Falschaussage zur Lieferung')).toBe('Menge oder Betrag');
    expect(await topicFor('Lieferung von 77 Geräten')).toBe('Menge oder Betrag');
    expect(await topicFor(undefined)).toBe('Menge oder Betrag');
  });

  test('chooses the sentences for the draft of a long document in rounds', async () => {
    const lines = Array.from({ length: 230 }, (_, i) => `Das Gerät ${i + 20} stand in der Halle.`);
    const offered = [];
    const r = await buildWorkspace({
      caseInfo: { caseId: 'c', language: 'de' },
      documents: [{ id: 'D01', title: 'Vermerk', pages: [{ page: 1, text: lines.join('\n\n') }] }],
      complete: async ({ step, messages }) => {
        const text = messages[1].content;
        if (step === 'support')
          return {
            checks: Array.from({ length: 15 }, (_, i) => ({ n: i + 1, ok: true, c: null }))
          };
        if (step === 'dates')
          return {
            lines: [...text.split('---\n')[1].matchAll(/^\[(\d+)\] (.*)$/gm)].map(([, n, s]) => ({
              n: Number(n),
              s,
              d: null,
              k: 'finding',
              u: [Number(n)]
            }))
          };
        if (step !== 'report') return {};
        offered.push(text.match(/^\d+\. /gm).length);
        return { numbers: [2, 1, 3, 4, 5, 6] };
      }
    });
    expect(offered).toEqual([100, 100, 30, 15]);
    const course = r.report.sections.flatMap(s => s.sentences).filter(s => s.statement);
    expect(course).toHaveLength(5);
    expect(course[0].text).toBe(lines[0]);
  });

  test('asks for each line that was left out, and once more for one without an answer', async () => {
    const lines = Array.from({ length: 11 }, (_, i) => `Das Gerät ${i + 20} stand in der Halle.`);
    const asked = [];
    const r = await buildWorkspace({
      caseInfo: { caseId: 'c', language: 'de' },
      documents: [{ id: 'D01', title: 'Vermerk', pages: [{ page: 1, text: lines.join('\n\n') }] }],
      complete: async ({ step, messages }) => {
        if (step === 'support')
          return {
            checks: Array.from({ length: 15 }, (_, i) => ({ n: i + 1, ok: true, c: null }))
          };
        if (step !== 'dates') return {};
        const task = messages[1].content.split('---\n')[1];
        const shown = [...task.matchAll(/^\[(\d+)\] (.*)$/gm)].map(m => [Number(m[1]), m[2]]);
        asked.push(shown.length);
        // The first time the model stops after three lines.
        return {
          lines: shown
            .slice(0, asked.length === 1 ? 3 : undefined)
            .map(([n, s]) => ({ n, s, d: null, k: 'finding', u: [n] }))
        };
      }
    });
    expect(asked).toEqual([8, 3, 5]);
    expect(r.statements.map(s => s.text)).toEqual(lines);
  });

  test('holds a denial against the whole file, not only against what is close to it', async () => {
    const pages = [
      'Von einer Scheune höre ich heute zum ersten Mal.',
      ...Array.from({ length: 30 }, (_, i) => `Von Lager ${i + 10} höre ich heute.`),
      'Der Chef hat mich dorthin geschickt.'
    ].map((text, i) => ({ page: i + 1, text }));
    const held = [];
    const r = await buildWorkspace({
      caseInfo: { caseId: 'c', language: 'de' },
      documents: [{ id: 'D01', title: 'Vermerk', pages }],
      complete: async ({ step, messages }) => {
        const text = messages[1].content;
        if (step === 'support') return { checks: [{ n: 1, ok: true, c: null }] };
        if (step === 'dates') {
          const [, n, s] = text.split('---\n')[1].match(/^\[(\d+)\] (.*)$/m);
          return { lines: [{ n: Number(n), s, d: null, k: 'statement', u: [Number(n)] }] };
        }
        if (step === 'denials') {
          held.push(text.split('---\n')[1].includes('zum ersten Mal'));
          return { numbers: [Number(text.match(/^(\d+)\. Der Chef/m)[1])] };
        }
        if (step === 'conflict')
          return { question: 'Kannte er sie?', topic: 'Scheune', a: 'nein', b: 'ja', both: false };
        return {};
      }
    });
    expect(held).toEqual([true]);
    expect(r.contradictions.map(c => c.sides.map(s => s.source.page))).toEqual([[1, 32]]);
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

describe('investigation: links', () => {
  const link = (a, at, r, b, bt, text = '') =>
    cleanLink({ a: { value: a, type: at }, relation: r, b: { value: b, type: bt } }, text);

  test('the way a value is written decides what it is', () => {
    expect(link('Ost, Jan', 'phone', 'nutzt', '0171 3920014', 'address')).toMatchObject({
      a: { type: 'person', value: 'Jan Ost' },
      b: { type: 'phone' }
    });
    expect(
      link('Nord GMBH', 'address', 'hat', 'DE00 9999 0000 0002 2310 40', 'phone')
    ).toMatchObject({
      a: { type: 'company' },
      b: { type: 'account' }
    });
  });

  test('field names, things, places alone and denials are no links', () => {
    expect(link('U. Ost', 'person', 'ist', 'Fahrer', 'person', 'Fahrer: U. Ost')).toBeNull();
    expect(link('Handscanner 03', 'person', 'hat', 'Jan Ost', 'person')).toBeNull();
    expect(link('Rechnung', 'account', 'an', 'Jan Ost', 'person')).toBeNull();
    expect(link('Hafen', 'address', 'in', 'Kiel', 'address')).toBeNull();
    expect(link('Jan Ost', 'person', 'sprach nicht mit', 'Eva Nord', 'person')).toBeNull();
  });

  test('a form names the person it is about, a mail address its owner', () => {
    const open = [
      'Zeuge: Ost, Jan, 44 Jahre',
      'Wohnhaft: Kiel, Am Deich 6',
      'Beschäftigt: Nord GmbH, seit 2017',
      'Von: Eva Nord <e.nord@nord.example>'
    ].map((text, i) => ({ n: i + 1, text }));
    expect(formLinks(open, 'Ost, Jan').map(l => [l.a.value, l.b.value, l.units])).toEqual([
      ['Eva Nord', 'e.nord@nord.example', [4]],
      ['Jan Ost', 'Kiel, Am Deich 6', [1, 2]],
      ['Jan Ost', 'Nord GmbH', [1, 3]]
    ]);
  });

  test('a denied link is no link, a first meeting is one', () => {
    expect(link('Jan Ost', 'person', 'sprach nicht mit', 'Eva Nord', 'person')).toBeNull();
    expect(link('Jan Ost', 'person', 'traf zum ersten Mal', 'Eva Nord', 'person')).not.toBeNull();
  });

  test('a long word in capitals is turned down at once', () => {
    const started = Date.now();
    expect(link(`${'A'.repeat(5000)}!`, 'person', 'kennt', 'Jan Ost', 'person')).toBeNull();
    expect(Date.now() - started).toBeLessThan(1000);
  });

  test('the fields of the next person are not those of the one before', () => {
    const open = ['Zeuge: Jan Ost', 'Beschuldigte: Eva Nord', 'Wohnhaft: Kiel, Am Deich 6'].map(
      (text, i) => ({ n: i + 1, text })
    );
    expect(formLinks(open, 'Jan Ost')).toEqual([]);
    for (const other of [
      'Name der Beschuldigten: Eva Nord',
      'Name: Eva Nord',
      'Name: Jan Nord',
      'Name, Vorname: Nord, Eva',
      'Nachname: Nord',
      'Name:'
    ]) {
      open[1].text = other;
      expect([other, formLinks(open, 'Jan Ost')]).toEqual([other, []]);
    }
    for (const same of [
      'Vorname: Jan',
      'Name: Herr Jan Ost',
      'Name, Vorname: Ost, Jan',
      'Geburtsname: Meier'
    ]) {
      open[1].text = same;
      expect([same, ...formLinks(open, 'Jan Ost').map(l => l.b.value)]).toEqual([
        same,
        'Kiel, Am Deich 6'
      ]);
    }
  });

  test('a surname stays short when the text names another person of that name', () => {
    const links = [
      {
        a: { type: 'person', value: 'Frau Ost' },
        b: { type: 'phone', value: '0171 3920014' },
        relation: 'nutzt',
        sources: [{ docId: 'D1' }]
      }
    ];
    const first = text =>
      sameNames(links, [{ id: 'D1', person: 'Jan Ost', pages: [{ open: [{ text }] }] }])[0].a.value;
    expect(first('Zeuge: Jan Ost. Ina Ost, Frau Ost genannt, nutzt 0171 3920014.')).toBe(
      'Frau Ost'
    );
    links[0].a.value = 'Frau';
    expect(sameNames(links, [])).toEqual([]);
    links[0].a.value = 'Frau Ost';
    const started = Date.now();
    expect(first(`${'A'.repeat(60000)} Frau Ost`)).toBe('Jan Ost');
    expect(Date.now() - started).toBeLessThan(1000);
    expect(first('Beschuldigte: Ost, Ina. Frau Ost nutzt 0171 3920014.')).toBe('Frau Ost');
    expect(first('Zeuge: Ost, Jan. Zeuge Ost nutzt 0171 3920014, sagt J. Ost.')).toBe('Jan Ost');
  });

  test('a surname becomes the full name only where there is one person of that name', () => {
    const names = (docId, a, b) => ({
      a: { type: 'person', value: a },
      b: { type: 'person', value: b },
      relation: 'kennt',
      sources: [{ docId }]
    });
    const ends = links => sameNames(links, []).map(({ a, b }) => [a.value, b.value]);
    expect(ends([names('D1', 'Jan Ost', 'Eva Nord'), names('D1', 'Herr Ost', 'Chef')])).toEqual([
      ['Jan Ost', 'Eva Nord']
    ]);
    expect(
      ends([names('D1', 'Jan Ost', 'Ina Ost'), names('D1', 'Frau Ost', 'Jan Ost')])[1]
    ).toEqual(['Frau Ost', 'Jan Ost']);
    expect(
      ends([names('D1', 'Jan Ost', 'Eva Nord'), names('D2', 'Herr Ost', 'Eva Nord')])[1]
    ).toEqual(['Herr Ost', 'Eva Nord']);
    expect(
      ends([names('D1', 'Jan Ost', 'Eva Nord'), names('D1', 'Herr Ost', 'Eva Nord')])[1]
    ).toEqual(['Jan Ost', 'Eva Nord']);
  });
});

describe('investigation: what a source does not say', () => {
  const check = (sentence, sourceText) => checkSentence({ sentence, sourceText });

  test('an amount is not found in a part of another one', () => {
    expect(check('Anna erhielt 250 Euro.', 'Anna erhielt 1.250 Euro.')).toEqual(['number:250']);
    expect(check('Anna erhielt 25 Euro.', 'Anna erhielt 1,25 Euro.')).toEqual(['number:25']);
    expect(check('Anna erhielt 40 Euro.', 'Anna erhielt 21.40 Euro.')).toEqual(['number:40']);
    expect(check('Um 21 Uhr 40 kam Anna.', 'Anna kam um 21.40 Uhr.')).toEqual([]);
    expect(check('Am 14.03. um 8.15 Uhr.', 'Am 14.03. um 08.15 Uhr.')).toEqual([]);
    expect(check('She counted thirteen boxes.', 'She counted fifteen boxes.')).toEqual([
      'number:13'
    ]);
  });

  test('a judging word is not found in its opposite', () => {
    expect(check('Der Beschuldigte war dort.', 'Ich war dort.')).toEqual([]);
    expect(check('Der Beschuldigte ist schuldig.', 'Ich war dort.')).toEqual([
      'judgement:schuldig'
    ]);
    expect(check('Er ist schuldig.', 'Er ist unschuldig.')).toEqual(['judgement:schuldig']);
    expect(check('Sie nennt ihn schuldig.', 'Er sei schuldig, sagte sie.')).toEqual([]);
  });

  test('a day that does not exist is no date', () => {
    expect(isRealDate('2025-02-30')).toBe(false);
    expect(isRealDate('2024-02-29')).toBe(true);
    expect(findDates('Am 31.04.2025')).toEqual([]);
  });

  test('a marked sentence hides its paragraph only, a marked heading the next one as well', () => {
    const hidden = text => protectedInPages([splitUnits(text)]).size;
    expect(hidden('VS-NfD: Private Angaben.\n\nDie Halle war leer.')).toBe(1);
    expect(hidden('VS-NfD\n\nHerr X gab den Hinweis.')).toBe(2);
    expect(hidden('VS-NfD – Nur für den Dienstgebrauch.\n\nHerr X gab den Hinweis.')).toBe(2);
    expect(hidden('Verschlusssache.\n\nHerr X gab den Hinweis.\n\nOffen.')).toBe(2);
  });

  test('a marked passage stays hidden on the next page', () => {
    const open = pages => {
      const units = pages.map(splitUnits);
      const isMargin = marginLines(pages.map(text => ({ text })));
      const secret = protectedInPages(units, u => isMargin(u.text));
      return units
        .flat()
        .filter(u => !secret.has(u) && !isMargin(u.text))
        .map(u => u.text);
    };
    const rest = 'Die Halle war leer.';
    // A heading at the end of a page, with page numbers in between.
    expect(open([`Offen.\n\nVS-NfD\n\nSeite 1`, `- 2 -\n\nHerr X half.\n\n${rest}`])).toEqual([
      'Offen.',
      rest
    ]);
    // A paragraph over the page break, in a sentence and between two.
    expect(open(['Sperrvermerk: Die Person', `X half uns.\n\n${rest}`])).toEqual([rest]);
    expect(open(['Sperrvermerk: X half uns.', `Er kam oft.\n\n${rest}`])).toEqual([rest]);
    // Over two breaks only in the middle of a sentence.
    expect(open(['Sperrvermerk: X half', 'uns und', `kam oft.\n\n${rest}`])).toEqual([rest]);
    expect(open(['Sperrvermerk: X half.', 'Er kam oft.', rest])).toEqual([rest]);
    // A passage that ended before the end of the page does not reach further.
    expect(open([`Sperrvermerk: X half.\n\n${rest}`, rest])).toEqual([rest, rest]);
  });

  test('a marked passage stays hidden after a page that is read in parts', () => {
    const { documents } = splitLongPages([
      {
        id: 'D01',
        title: 'Vermerk',
        pages: [
          { page: 1, text: `${'Die Halle war leer. '.repeat(500)}\n\nVS-NfD` },
          { page: 2, text: 'Herr X half.\n\nEnde.' }
        ]
      }
    ]);
    const last = documents[0].pages.at(-1);
    expect(last.protected.map(([a, b]) => last.text.slice(a, b))).toEqual(['Herr X half.']);
  });

  test('a part of a long page gets its own marked passages only, as one range each', () => {
    const splitOf = text =>
      splitLongPages([{ id: 'D01', title: 'Vermerk', pages: [{ page: 1, text }] }]).documents[0]
        .pages;
    const marked = splitOf(`Quellenschutz:\n${'Eine geheime Angabe. '.repeat(2000)}`);
    for (const { text, protected: ranges } of marked) {
      expect(ranges).toHaveLength(1);
      expect(ranges[0][1]).toBeLessThanOrEqual(text.length);
    }
    const open = splitOf(
      `Quellenschutz: Private Angabe.\n\n${'Die Halle war leer. '.repeat(1000)}`
    );
    expect(open.map(({ protected: ranges }) => ranges.length)).toEqual([
      1,
      ...open.slice(1).map(() => 0)
    ]);
  });

  test('a marked paragraph stays hidden when a long text is read in parts', () => {
    const long = `Quellenschutz: ${'Herr Meyer gab Hinweise. '.repeat(500)}`;
    const { documents } = splitLongPages([
      { id: 'D01', title: 'Vermerk', pages: [{ page: 1, text: long }] }
    ]);
    expect(documents[0].pages.length).toBeGreaterThan(1);
    for (const { text, protected: spans } of documents[0].pages)
      expect(spans.some(([start, end]) => start < text.length && end > 0)).toBe(true);
  });

  test('rows of a table are not taken for a letterhead', () => {
    const filler = Array.from({ length: 8 }, (_, i) => `Zeile ${'abcdefgh'[i]}`).join('\n');
    const pages = [1, 2, 3].map(n => ({
      page: n,
      text: `Amt Brennfelde\n${filler}\nLieferung vom 0${n}.03.2025\n${filler}`
    }));
    const repeated = repeatedLines(pages);
    expect(repeated.has('Amt Brennfelde')).toBe(true);
    expect([...repeated].some(line => line.startsWith('Lieferung'))).toBe(false);
    // On a page of one line, every line is at the edge.
    const short = [1, 2, 3].map(n => ({
      page: n,
      text: `${n}0 Geräte geliefert\nSeite ${n} von 3`
    }));
    expect([...repeatedLines(short)]).toEqual(['Seite #']);
  });

  test('a day of another document or the end of a period is not the day of an event', () => {
    expect(namesDay('2025-04-11', 'Seine Angaben vom 11.04.2025 sind zu besprechen.')).toBe(false);
    expect(namesDay('2025-03-10', 'Auskunft, Zeitraum 10.03. bis 31.03.2025')).toBe(false);
    expect(namesDay('2025-03-31', 'Auskunft, Zeitraum 10.03. bis 31.03.2025')).toBe(false);
    expect(namesDay('2025-05-21', 'Seit dem 21.05.2025 ist er Beschuldigter.')).toBe(true);
    expect(namesDay('2025-03-24', 'Das stand am Montag schon so drauf.')).toBe(false);
  });

  test('a sentence without a day gets the one its lines leave no doubt about', () => {
    const page = {
      open: [
        { n: 1, text: 'Am 03.03.2025 bestellte Herr Ost 48 Geräte.' },
        { n: 2, text: 'Zwei Tage später haben wir bestätigt.' },
        { n: 3, text: 'Ich habe ihm am 21.03. die Kopie geschickt.' },
        { n: 4, text: 'Die Rechnung vom 21.03. liegt bei.' }
      ]
    };
    const dayOf = (n, date = '2025-04-02') =>
      saidDate(
        { kind: 'event', units: [n], source: { quote: page.open[n - 1].text } },
        { date },
        page
      );
    expect([dayOf(2), dayOf(3), dayOf(4)]).toEqual(['2025-03-05', '2025-03-21', null]);
    expect(dayOf(3, '2025-01-15')).toBe('2024-03-21');
    for (const text of ['Two days later it came.', 'A week later it came.', 'Zwei Tage später.'])
      expect(findDates(text)).toMatchObject([{ relative: true }]);
  });

  test('a role counts only where the document names the person with it', () => {
    const page = (n, text) => ({ page: n, open: splitUnits(text) });
    const filler = Array.from({ length: 12 }, (_, i) => `Punkt ${i + 1}: ohne Belang.`).join('\n');
    const doc = {
      pages: [
        page(1, `Zeuge: Peter Beispiel\n${filler}\nBeschuldigte: Anna Muster`),
        page(2, 'Dolmetscher: Peter Beispiel')
      ]
    };
    expect(placeOfRole(doc, 'Peter Beispiel', 'Beschuldigte')).toBe(null);
    expect(placeOfRole(doc, 'Muster, Anna', 'Beschuldigte').units[0].text).toContain('Anna');
    expect(placeOfRole(doc, 'Peter Beispiel', 'Dolmetscher').page).toBe(2);
  });
});
