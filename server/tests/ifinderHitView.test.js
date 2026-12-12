// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Snippet segments of the iFinder project browser (slice S3a, plan 4.3,
 * backend.md 1.8.3, security control C16): iFinder's teaser HTML becomes
 * `[{ text, match }]`; only `<em>` marks a match, every other tag is dropped,
 * entities are decoded once, and no markup survives.
 */
import {
  teasersToSegments,
  teaserToSegments,
  decodeHtmlEntities,
  MAX_SNIPPETS,
  MAX_SNIPPET_CHARS,
  MAX_FRAGMENT_INPUT,
  MAX_FRAGMENTS_READ
} from '../services/integrations/ifinder/hitView.js';
import { seededRandom, property, PROPERTY_SEED } from './helpers/ifinderQueryReader.js';

const textOf = segments => segments.map(segment => segment.text).join('');

/** No segment may carry a tag, a comment or an event handler as text after decoding twice. */
function expectNoMarkup(segments) {
  for (const segment of segments) {
    expect(Object.keys(segment).sort()).toEqual(['match', 'text']);
    expect(typeof segment.text).toBe('string');
    expect(typeof segment.match).toBe('boolean');
    expect(segment.text.length).toBeGreaterThan(0);
  }
}

describe('Given an iFinder teaser, when it becomes segments, then only <em> marks a match', () => {
  test('a highlighted word', () => {
    expect(teaserToSegments('Der <em>Rahmenvertrag</em> regelt den Betrieb.')).toEqual([
      { text: 'Der ', match: false },
      { text: 'Rahmenvertrag', match: true },
      { text: ' regelt den Betrieb.', match: false }
    ]);
  });

  test('the public API teaser list, title teasers skipped, content in order', () => {
    expect(
      teasersToSegments([
        { 'hit.teaser.title': ['<em>Rahmenvertrag</em> Hosting'] },
        {
          'hit.teaser.content': [
            'Anlage 3 zum <em>Rahmenvertrag</em>: Verfügbarkeit',
            'Preise &amp; Konditionen &lt;Stand 03/2025&gt;'
          ]
        }
      ])
    ).toEqual([
      [
        { text: 'Anlage 3 zum ', match: false },
        { text: 'Rahmenvertrag', match: true },
        { text: ': Verfügbarkeit', match: false }
      ],
      [{ text: 'Preise & Konditionen <Stand 03/2025>', match: false }]
    ]);
  });

  test('plain strings are teasers too; anything else gives no snippet', () => {
    expect(teasersToSegments('a <em>b</em>')).toEqual([
      [
        { text: 'a ', match: false },
        { text: 'b', match: true }
      ]
    ]);
    expect(teasersToSegments(undefined)).toEqual([]);
    expect(teasersToSegments([42, null, { 'hit.teaser.content': 7 }])).toEqual([]);
    expect(teaserToSegments({ toString: () => '<em>x</em>' })).toEqual([]);
  });

  // The snippets of hits 1 and 3 of the S6a contract fixture
  // `tests/fixtures/ifinder-browser/search-page1.json` (branch feat/ifinder-browser-s6a,
  // not merged here; S3b's route test reads the file itself).
  test.each([
    [
      'hit 1',
      'Der <em>Rahmenvertrag</em> regelt den Betrieb der Hosting-Plattform ab 01.01.2025.',
      [
        [
          { text: 'Der ', match: false },
          { text: 'Rahmenvertrag', match: true },
          { text: ' regelt den Betrieb der Hosting-Plattform ab 01.01.2025.', match: false }
        ]
      ]
    ],
    [
      'hit 3, with escaped text in the second snippet',
      [
        'Gemäß <em>Rahmenvertrag</em> Nr. 2024-117 bieten wir folgende Leistungen an …',
        'Preise &amp; Konditionen &lt;Stand 03/2025&gt;'
      ],
      [
        [
          { text: 'Gemäß ', match: false },
          { text: 'Rahmenvertrag', match: true },
          { text: ' Nr. 2024-117 bieten wir folgende Leistungen an …', match: false }
        ],
        [{ text: 'Preise & Konditionen <Stand 03/2025>', match: false }]
      ]
    ]
  ])(
    'the snippets of the S6a fixture %s come out as the contract has them',
    (_label, html, snippets) => {
      expect(teasersToSegments([{ 'hit.teaser.content': [html].flat() }])).toEqual(snippets);
    }
  );
});

describe('Given hostile teaser HTML, when it becomes segments, then they carry text only', () => {
  test.each([
    [
      'a script element (tags dropped, text kept as text)',
      'a<script>alert(1)</script>b',
      [{ text: 'aalert(1)b', match: false }]
    ],
    ['an img with onerror', 'x<img src=x onerror="alert(1)">y', [{ text: 'xy', match: false }]],
    [
      'an attribute value holding ">"',
      'x<img alt="a>b" onerror=alert(1)>y',
      [{ text: 'xy', match: false }]
    ],
    [
      'a tag never closed at the end',
      'safe <img src=x onerror=alert(1)',
      [{ text: 'safe', match: false }]
    ],
    [
      'an unclosed quote in a tag',
      'safe <a href="javascript:alert(1)>click',
      [{ text: 'safe', match: false }]
    ],
    [
      'an svg with onload',
      '<svg onload=alert(1)><em>hit</em></svg>',
      [{ text: 'hit', match: true }]
    ],
    ['a comment', 'a<!-- <em>x</em> -->b', [{ text: 'ab', match: false }]],
    ['an unclosed comment', 'a<!-- secret', [{ text: 'a', match: false }]],
    ['a declaration', '<!DOCTYPE html>a', [{ text: 'a', match: false }]],
    ['a CDATA section marker', 'a<![CDATA[b]]>c', [{ text: 'ac', match: false }]],
    ['a processing instruction', 'a<?php echo 1 ?>b', [{ text: 'ab', match: false }]],
    [
      'an escaped script stays text, decoded once',
      '&lt;script&gt;alert(1)&lt;/script&gt;',
      [{ text: '<script>alert(1)</script>', match: false }]
    ],
    [
      'a double-escaped entity is decoded once',
      '&amp;lt;b&amp;gt;',
      [{ text: '&lt;b&gt;', match: false }]
    ],
    [
      'an em with attributes is a highlight, the attributes are gone',
      '<em class="x" onclick="alert(1)">hit</em>',
      [{ text: 'hit', match: true }]
    ],
    [
      'an upper-case EM',
      'a <EM>b</EM>',
      [
        { text: 'a ', match: false },
        { text: 'b', match: true }
      ]
    ],
    ['a tag that only starts like em', '<emph>a</emph>', [{ text: 'a', match: false }]],
    [
      'a less-than sign that starts no tag',
      '3 < 4 and 5 <= 6',
      [{ text: '3 < 4 and 5 <= 6', match: false }]
    ]
  ])('%s', (_label, html, expected) => {
    const segments = teaserToSegments(html);
    expect(segments).toEqual(expected);
    expectNoMarkup(segments);
  });

  test('nested <em> stays one match until the outer one closes', () => {
    expect(teaserToSegments('a <em>b <em>c</em> d</em> e')).toEqual([
      { text: 'a ', match: false },
      { text: 'b c d', match: true },
      { text: ' e', match: false }
    ]);
  });

  test('an unclosed <em> marks the rest of the snippet; a stray </em> changes nothing', () => {
    expect(teaserToSegments('a <em>b c')).toEqual([
      { text: 'a ', match: false },
      { text: 'b c', match: true }
    ]);
    expect(teaserToSegments('a </em>b <em>c</em>')).toEqual([
      { text: 'a b ', match: false },
      { text: 'c', match: true }
    ]);
  });

  test('an empty highlight leaves no empty segment', () => {
    expect(teaserToSegments('a <em></em>b')).toEqual([{ text: 'a b', match: false }]);
  });
});

describe('Given entities and invisible characters, when a teaser becomes segments, then the text is decoded and clean', () => {
  test.each([
    ['the encoder set', '&amp; &lt; &gt; &quot; &#x27; &#x2F;', '& < > " \' /'],
    ['named German letters', 'M&uuml;ller &szlig; &euro;', 'Müller ß €'],
    ['decimal and hex references', '&#77;&#x00FC;ller &#128512;', 'Müller 😀'],
    ['an unknown name stays text', '&bogus; &amp', '&bogus; &amp'],
    [
      'a reference to no character becomes U+FFFD',
      '&#0; &#xD800; &#x110000;',
      '\uFFFD \uFFFD \uFFFD'
    ]
  ])('%s', (_label, html, text) => {
    expect(decodeHtmlEntities(html)).toBe(text);
  });

  test('control and format characters are removed, also when written as references', () => {
    expect(textOf(teaserToSegments('a\u0000b\u202Ec&#x202E;d&#8203;e\u00ADf\u001Fg'))).toBe(
      'abcdefg'
    );
  });

  test('whitespace collapses, also across segments and around dropped tags', () => {
    expect(teaserToSegments('  a \n\t <em> b </em>  <br>  c&nbsp; ')).toEqual([
      { text: 'a ', match: false },
      { text: 'b ', match: true },
      { text: 'c', match: false }
    ]);
  });

  test('a teaser of only markup gives no snippet', () => {
    expect(teaserToSegments('<em></em><br/>&#x200B;')).toEqual([]);
    expect(teasersToSegments(['<b></b>', 'kept'])).toEqual([[{ text: 'kept', match: false }]]);
  });
});

describe('Given a teaser with a byte order mark (U+FEFF, a format character), when it becomes segments, then the mark is removed like every other format character (tester finding D1)', () => {
  // JavaScript's `\s` includes U+FEFF: removed after whitespace collapsed, it
  // had already become a space inside the word.
  test.each([
    ['written as a character', 'Ver\uFEFFträge'],
    ['written as a hexadecimal reference', 'Ver&#xFEFF;träge'],
    ['written as a decimal reference', 'Ver&#65279;träge'],
    ['inside a highlight', '<em>Ver\uFEFFträge</em>']
  ])('%s', (_label, html) => {
    expect(textOf(teaserToSegments(html))).toBe('Verträge');
  });

  test('it behaves like the zero-width space next to it', () => {
    expect(teaserToSegments('Ver\u200Bträge')).toEqual([{ text: 'Verträge', match: false }]);
    expect(teaserToSegments('Ver\uFEFFträge')).toEqual(teaserToSegments('Ver\u200Bträge'));
  });

  test('whitespace that separates words still becomes one space', () => {
    expect(textOf(teaserToSegments('a\r\nb\u2028c\td&#13;e'))).toBe('a b c d e');
  });
});

describe('Given a teaser with characters a reader cannot see that are neither control nor format characters, when it becomes segments, then they are removed (security review H2)', () => {
  test.each([
    ['the combining grapheme joiner', '\u034F'],
    ['the Hangul choseong filler', '\u115F'],
    ['the Hangul jungseong filler', '\u1160'],
    ['the Hangul filler', '\u3164'],
    ['the half-width Hangul filler', '\uFFA0'],
    ['the emoji variation selector', '\uFE0F'],
    ['the Braille blank', '\u2800']
  ])('%s, as a character and as a reference', (_label, char) => {
    const reference = `&#x${char.codePointAt(0).toString(16)};`;
    expect(teaserToSegments(`a${char}b`)).toEqual([{ text: 'ab', match: false }]);
    expect(teaserToSegments(`<em>a${reference}b</em>`)).toEqual([{ text: 'ab', match: true }]);
  });

  test('an emoji keeps its picture and loses its presentation selector', () => {
    expect(textOf(teaserToSegments('Danke ❤\uFE0F'))).toBe('Danke ❤');
  });
});

describe('Given a teaser with half of a surrogate pair, when it becomes segments, then no lone surrogate reaches a snippet', () => {
  test('a lone surrogate in the text is removed', () => {
    expect(teaserToSegments('a\uD800b')).toEqual([{ text: 'ab', match: false }]);
    expect(teaserToSegments('a \uDC00 b')).toEqual([{ text: 'a b', match: false }]);
  });

  test('a pair split by a highlight border is two halves: both are removed', () => {
    expect(teaserToSegments('x\uD83D<em>\uDE00</em>')).toEqual([{ text: 'x', match: false }]);
  });

  test('a pair split by a dropped tag is whole again', () => {
    expect(teaserToSegments('x\uD83D<b></b>\uDE00y')).toEqual([{ text: 'x😀y', match: false }]);
  });

  test(`a fragment cut at ${MAX_FRAGMENT_INPUT} characters is cut before a pair, not inside it`, () => {
    // The pair starts at the last character read.
    const html = `a${' '.repeat(MAX_FRAGMENT_INPUT - 2)}😀`;
    expect(html.charCodeAt(MAX_FRAGMENT_INPUT - 1)).toBe(0xd83d);
    const segments = teaserToSegments(html);
    expect(segments).toEqual([{ text: 'a', match: false }]);
  });
});

describe('Given teasers built to make the work grow, when they become snippets, then the work stays bounded (security review L2)', () => {
  test('a run of dropped tags with spaces between them collapses to one space', () => {
    // 'a ' + '<b> ' * 900 + 'b': the merged text once held 901 spaces in a row,
    // which a trailing `/ +$/` scanned again from every space.
    const html = `a ${'<b> '.repeat(900)}b`;
    expect(html.length).toBeLessThan(MAX_FRAGMENT_INPUT);
    expect(teaserToSegments(html)).toEqual([{ text: 'a b', match: false }]);
  });

  test('a run of empty highlights between spaces leaves one space, not a cut snippet', () => {
    const html = `a${' <em></em> '.repeat(300)}b`;
    expect(teaserToSegments(html)).toEqual([{ text: 'a b', match: false }]);
  });

  test(`only the first ${MAX_FRAGMENT_INPUT} characters of a fragment are read`, () => {
    const html = `${'<b></b>'.repeat(Math.ceil(MAX_FRAGMENT_INPUT / 7))}visible`;
    expect(teaserToSegments(html)).toEqual([]);
  });

  test(`only the first ${MAX_FRAGMENTS_READ} fragments of a hit are read, empty ones included`, () => {
    let reads = 0;
    const fragments = Array.from({ length: 5000 }, (_, index) => (index === 4999 ? 'late' : ''));
    const counted = new Proxy(fragments, {
      get(target, key, receiver) {
        if (typeof key === 'string' && /^\d+$/.test(key)) reads += 1;
        return Reflect.get(target, key, receiver);
      }
    });
    const tooLate = Array.from({ length: MAX_FRAGMENTS_READ }, () => '<b></b>');
    expect(teasersToSegments([{ 'hit.teaser.content': counted }])).toEqual([]);
    expect(reads).toBeLessThanOrEqual(MAX_FRAGMENTS_READ);
    expect(teasersToSegments([...tooLate, 'kept'])).toEqual([]);
    expect(teasersToSegments([...tooLate.slice(1), 'kept'])).toEqual([
      [{ text: 'kept', match: false }]
    ]);
  });

  test(`a teaser map with many fields is read only until ${MAX_FRAGMENTS_READ} fragments are taken, in field order, the title skipped`, () => {
    const fieldsRead = [];
    const fields = { 'hit.teaser.title': ['<em>Titel</em>'] };
    for (let field = 0; field < 1000; field += 1) {
      fields[`hit.teaser.f${field}`] = ['', `f${field}`, 7];
    }
    const counted = new Proxy(fields, {
      get(target, key, receiver) {
        if (typeof key === 'string' && key.startsWith('hit.teaser.')) fieldsRead.push(key);
        return Reflect.get(target, key, receiver);
      }
    });
    // Each field gives two fragments ('' takes a place, 7 does not), so the
    // first five fields fill the budget and the first three non-empty ones
    // are the snippets.
    expect(teasersToSegments([counted])).toEqual([
      [{ text: 'f0', match: false }],
      [{ text: 'f1', match: false }],
      [{ text: 'f2', match: false }]
    ]);
    expect(fieldsRead).toEqual(['f0', 'f1', 'f2', 'f3', 'f4'].map(name => `hit.teaser.${name}`));
  });
});

describe('Given long teasers, when they become snippets, then the limits hold', () => {
  test(`at most ${MAX_SNIPPETS} snippets per hit`, () => {
    const teasers = [{ 'hit.teaser.content': ['a', 'b', 'c', 'd', 'e'] }];
    expect(teasersToSegments(teasers)).toHaveLength(MAX_SNIPPETS);
  });

  test(`a snippet is cut at ${MAX_SNIPPET_CHARS} characters and ends with an ellipsis`, () => {
    const segments = teaserToSegments(`${'x'.repeat(250)}<em>${'y'.repeat(100)}</em>z`);
    expect(textOf(segments)).toHaveLength(MAX_SNIPPET_CHARS);
    expect(segments.at(-1)).toEqual({ text: '…', match: false });
    expect(segments[1].match).toBe(true);
  });

  test('a cut stops at the first segment that does not fit, even when none of it is kept', () => {
    // The highlighted emoji does not fit whole: nothing after it may be shown.
    const segments = teaserToSegments(`${'a'.repeat(298)}<em>😀</em>b`);
    expect(segments).toEqual([{ text: `${'a'.repeat(298)}…`, match: false }]);
  });

  test('a cut never splits a surrogate pair', () => {
    const segments = teaserToSegments('a'.repeat(298) + '😀😀😀');
    const text = textOf(segments);
    expect(text.length).toBeLessThanOrEqual(MAX_SNIPPET_CHARS);
    expect(text.isWellFormed()).toBe(true);
    expect(text.endsWith('…')).toBe(true);
  });
});

describe('Given seeded random markup, when it becomes segments, then no tag survives and the shape holds', () => {
  const PIECES = [
    '<em>',
    '</em>',
    '<script>',
    '</script>',
    '<img src=x onerror=alert(1)>',
    '<a href="javascript:x">',
    '<!--',
    '-->',
    '<',
    '>',
    '"',
    "'",
    '&lt;',
    '&gt;',
    '&amp;',
    '&#x3C;',
    '&#60;',
    ' ',
    '\n',
    '\u202E',
    'text',
    'Verträge',
    '😀',
    '\uD83D',
    '\uDE00',
    '\uFEFF',
    '\uFE0F',
    '\u3164',
    '<b> '
  ];

  test('every segment is non-empty text, neighbours differ in match, length within bounds', () => {
    const random = seededRandom(PROPERTY_SEED);
    for (let run = 0; run < 2000; run++) {
      let html = '';
      const count = Math.floor(random() * 30);
      for (let i = 0; i < count; i++) html += PIECES[Math.floor(random() * PIECES.length)];
      property('markup', run, html, () => {
        const segments = teaserToSegments(html);
        expectNoMarkup(segments);
        segments.slice(1).forEach((segment, index) => {
          expect(segment.match).not.toBe(segments[index].match);
        });
        const text = textOf(segments);
        expect(text.length).toBeLessThanOrEqual(MAX_SNIPPET_CHARS);
        expect(text).not.toMatch(/[\p{Cc}\p{Cf}\p{Default_Ignorable_Code_Point}]/u);
        expect(text.isWellFormed()).toBe(true);
        expect(text).not.toContain('  ');
        expect(text).toBe(text.trim());
        // No tag of the input survives as text. (A literal "<" of the text may
        // end up next to a letter once a tag between them is dropped, as in a
        // browser's textContent: `<<b>x` reads "<x". Only decoded `&lt;` /
        // `&#60;` can write a whole tag as text.)
        if (!/&lt;|&#x3C;|&#60;/.test(html)) {
          for (const tag of [
            '<em',
            '</em',
            '<script',
            '</script',
            '<img',
            '<a ',
            '<!--',
            'onerror='
          ]) {
            expect(text).not.toContain(tag);
          }
        }
      });
    }
  });

  test('a failing case prints its seed, run, input and the command that replays it', () => {
    expect(() => property('markup', 3, '<em>', () => expect(1).toBe(2), 7)).toThrow(
      /seed 7, stream markup, run 3, input "<em>"; replay with IFINDER_FILTER_SEED=7 node scripts\/run-server-tests\.js ifinderHitView\)/
    );
  });
});
