// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Independent tests of the S3a snippet builder (plan 4.3, backend.md 1.8.3,
 * security control C16), written by the slice tester next to the builder's
 * `ifinderHitView.test.js`. They close the edges that file leaves open:
 * entities encoded twice or three times, numeric references to control and
 * bidirectional characters, `<em>` in every spelling, surrogate pairs at the
 * 300-character cut in every position, and a seeded property test that names
 * its seed, run and input when it fails (`IFINDER_FILTER_SEED` replays
 * another seed).
 */
import {
  teasersToSegments,
  teaserToSegments,
  decodeHtmlEntities,
  MAX_SNIPPETS,
  MAX_SNIPPET_CHARS,
  MARKUP
} from '../services/integrations/ifinder/hitView.js';
import { seededRandom, property } from './helpers/ifinderQueryReader.js';

const SEED = Number(process.env.IFINDER_FILTER_SEED ?? 20261203);

const textOf = segments => segments.map(segment => segment.text).join('');

/** The shape every snippet must have, whatever the input was. */
function expectSnippetShape(segments) {
  for (const segment of segments) {
    expect(Object.keys(segment).sort()).toEqual(['match', 'text']);
    expect(typeof segment.text).toBe('string');
    expect(typeof segment.match).toBe('boolean');
    expect(segment.text.length).toBeGreaterThan(0);
  }
  segments.slice(1).forEach((segment, index) => {
    expect(segment.match).not.toBe(segments[index].match);
  });
  expect(textOf(segments).length).toBeLessThanOrEqual(MAX_SNIPPET_CHARS);
  expect(textOf(segments)).not.toMatch(/[\p{Cc}\p{Cf}]/u);
}

describe('Given entities encoded more than once, when a teaser becomes segments, then they are decoded exactly once', () => {
  test.each([
    [
      'a double-encoded script element',
      '&amp;lt;script&amp;gt;alert(1)&amp;lt;/script&amp;gt;',
      '&lt;script&gt;alert(1)&lt;/script&gt;'
    ],
    ['a triple-encoded less-than', '&amp;amp;lt;b&amp;amp;gt;', '&amp;lt;b&amp;gt;'],
    ['a double-encoded numeric reference', '&amp;#60;em&amp;#62;x', '&#60;em&#62;x'],
    [
      'a double-encoded em around a word',
      '&amp;lt;em&amp;gt;x&amp;lt;/em&amp;gt;',
      '&lt;em&gt;x&lt;/em&gt;'
    ]
  ])('%s', (_label, html, text) => {
    const segments = teaserToSegments(html);
    expect(segments).toEqual([{ text, match: false }]);
  });

  test('a once-encoded em is text, not a highlight', () => {
    expect(teaserToSegments('&lt;em&gt;x&lt;/em&gt; <em>y</em>')).toEqual([
      { text: '<em>x</em> ', match: false },
      { text: 'y', match: true }
    ]);
    expect(teaserToSegments('&#60;em&#62;x')).toEqual([{ text: '<em>x', match: false }]);
  });
});

describe('Given numeric references to control and bidirectional characters, when a teaser becomes segments, then nothing invisible survives', () => {
  test.each([
    ['BEL', '&#7;'],
    ['ESC', '&#x1B;'],
    ['the folder separator', '&#x1F;'],
    ['DEL', '&#127;'],
    ['a C1 control written in decimal', '&#128;'],
    ['the last C1 control', '&#x9F;'],
    ['NEL', '&#x85;'],
    ['a left-to-right mark', '&#x200E;'],
    ['a right-to-left mark', '&#x200F;'],
    ['a left-to-right embedding', '&#x202A;'],
    ['a right-to-left embedding', '&#x202B;'],
    ['a pop directional formatting', '&#x202C;'],
    ['a left-to-right override', '&#x202D;'],
    ['a right-to-left override', '&#x202E;'],
    ['a right-to-left override in decimal', '&#8238;'],
    ['a right-to-left override with upper-case X', '&#X202E;'],
    ['a right-to-left override with leading zeros', '&#x000202E;'],
    ['a left-to-right isolate', '&#x2066;'],
    ['a right-to-left isolate', '&#x2067;'],
    ['a first-strong isolate', '&#x2068;'],
    ['a pop directional isolate', '&#x2069;'],
    ['an Arabic letter mark', '&#x61C;'],
    ['a zero-width joiner', '&#x200D;'],
    ['a word joiner', '&#x2060;'],
    // JavaScript's `\s` includes the byte order mark: it is removed before
    // whitespace collapses, so it does not become a space (tester finding D1).
    ['a byte order mark', '&#xFEFF;'],
    ['a byte order mark in decimal', '&#65279;'],
    ['a soft hyphen in decimal', '&#173;'],
    ['a soft hyphen by name', '&shy;'],
    ['a tag character (beyond the BMP)', '&#xE0041;']
  ])('%s', (_label, reference) => {
    expect(teaserToSegments(`a${reference}b`)).toEqual([{ text: 'ab', match: false }]);
    expect(teaserToSegments(`<em>a${reference}b</em>`)).toEqual([{ text: 'ab', match: true }]);
  });

  test.each([
    ['a tab', '&#9;'],
    ['a line feed', '&#10;'],
    ['a carriage return', '&#13;'],
    ['a line separator', '&#x2028;'],
    ['a paragraph separator', '&#x2029;'],
    ['a no-break space', '&nbsp;'],
    ['an ideographic space', '&#x3000;']
  ])('%s becomes one space', (_label, reference) => {
    expect(teaserToSegments(`a${reference}${reference}b`)).toEqual([{ text: 'a b', match: false }]);
  });

  test('a reference to no character becomes U+FFFD, never a lone surrogate', () => {
    expect(decodeHtmlEntities('&#xD83D;&#xDE00;')).toBe('��');
    expect(decodeHtmlEntities('&#55357;&#56832;')).toBe('��');
    expect(decodeHtmlEntities('&#x1F600;')).toBe('😀');
  });

  test('raw bidirectional and control characters are removed as well', () => {
    expect(
      textOf(teaserToSegments('a\u200Eb\u200Fc\u2066d\u2069e\u061Cf\u0007g\u009Fh\u2060i'))
    ).toBe('abcdefghi');
  });
});

describe('Given <em> in any spelling, when a teaser becomes segments, then exactly the highlight tags mark a match', () => {
  test.each([
    ['upper case', 'a <EM>b</EM> c'],
    ['mixed case', 'a <Em>b</eM> c'],
    ['attributes', 'a <em class="hl" data-x=\'1\'>b</em> c'],
    ['an attribute holding >', 'a <em title="x>y">b</em> c'],
    ['a tab before an attribute', 'a <em\tid="x">b</em> c'],
    ['a line feed inside the tag', 'a <em\n>b</em\n> c'],
    ['a space before the end of the end tag', 'a <em>b</em > c'],
    ['an end tag with attributes', 'a <em>b</em class="x"> c'],
    ['an invisible character inside the tag', 'a <e\u200Bm>b</e\u200Bm> c']
  ])('%s', (_label, html) => {
    expect(teaserToSegments(html)).toEqual([
      { text: 'a ', match: false },
      { text: 'b', match: true },
      { text: ' c', match: false }
    ]);
  });

  test.each([
    ['a tag that starts with em', 'a <emph>b</emph> c', 'a b c'],
    ['a space after <', 'a < em>b c', 'a < em>b c'],
    ['a split name', 'a <e m>b c', 'a b c'],
    ['a namespaced em', 'a <x:em>b</x:em> c', 'a b c'],
    ['mark, the searchbar highlight', 'a <mark>b</mark> c', 'a b c'],
    ['strong', 'a <strong>b</strong> c', 'a b c']
  ])('%s is no highlight', (_label, html, text) => {
    expect(teaserToSegments(html)).toEqual([{ text, match: false }]);
  });

  test('a self-closing <em/> opens a highlight, as an HTML parser reads it', () => {
    expect(teaserToSegments('a <em/>b')).toEqual([
      { text: 'a ', match: false },
      { text: 'b', match: true }
    ]);
  });

  test('an <em that never closes its tag is dropped with the rest of the fragment', () => {
    expect(teaserToSegments('a <em class="x')).toEqual([{ text: 'a', match: false }]);
  });
});

describe(`Given surrogate pairs at the ${MAX_SNIPPET_CHARS}-character cut, when a snippet is cut, then no pair is split`, () => {
  const EMOJI = '😀';
  const cases = [];
  for (let prefix = 290; prefix <= 301; prefix++) {
    cases.push([
      `plain text, ${prefix} letters before the emoji`,
      `${'a'.repeat(prefix)}${EMOJI.repeat(5)}`
    ]);
    cases.push([
      `a highlight after ${prefix} letters`,
      `${'a'.repeat(prefix)}<em>${EMOJI.repeat(5)}</em>${EMOJI}`
    ]);
    cases.push([
      `a highlight that ends at ${prefix}`,
      `<em>${'a'.repeat(prefix)}</em>${EMOJI.repeat(5)}`
    ]);
    cases.push([
      `emoji only, ${prefix} of them`,
      `${EMOJI.repeat(Math.floor(prefix / 2))}<em>${EMOJI.repeat(3)}</em>${EMOJI.repeat(3)}`
    ]);
  }

  test.each(cases)('%s', (_label, html) => {
    const segments = teaserToSegments(html);
    expectSnippetShape(segments);
    for (const segment of segments) expect(segment.text.isWellFormed()).toBe(true);
    const text = textOf(segments);
    const sourceLength = html.replace(/<\/?em>/g, '').length;
    if (sourceLength > MAX_SNIPPET_CHARS) {
      expect(text.endsWith('…')).toBe(true);
      // The cut gives up at most one code unit to keep a pair whole.
      expect(text.length).toBeGreaterThanOrEqual(MAX_SNIPPET_CHARS - 1);
    } else {
      expect(text).toBe(html.replace(/<\/?em>/g, ''));
    }
  });

  test('a cut snippet ends with the ellipsis as text, never inside a highlight', () => {
    const segments = teaserToSegments(`<em>${'x'.repeat(400)}</em>`);
    expect(segments.at(-1)).toEqual({ text: '…', match: false });
    expect(segments[0].match).toBe(true);
    expect(textOf(segments)).toHaveLength(MAX_SNIPPET_CHARS);
  });
});

describe('Given a hit with many teasers, when they become snippets, then at most three non-empty ones are kept, in order', () => {
  test('empty and markup-only fragments do not take a place', () => {
    const snippets = teasersToSegments([
      { 'hit.teaser.content': ['', '<b></b>', '&#x200B;', 'one', '  ', 'two'] },
      { 'hit.teaser.title': ['title'] },
      { 'hit.teaser.fullText': ['three', 'four'] }
    ]);
    expect(snippets.map(textOf)).toEqual(['one', 'two', 'three']);
    expect(snippets).toHaveLength(MAX_SNIPPETS);
  });

  test('a teaser map with an inherited or odd key is read only for its own string fragments', () => {
    const teasers = JSON.parse(
      '[{"__proto__":["<em>proto</em>"],"hit.teaser.content":[1,{"x":"y"},"kept"]}]'
    );
    expect(teasersToSegments(teasers).map(textOf)).toEqual(['proto', 'kept']);
  });
});

describe(`Given seeded random teasers with entities, bidi characters and em variants (seed ${SEED}), when they become snippets, then the shape holds and a failure names seed, run and input`, () => {
  const PIECES = [
    '<em>',
    '</em>',
    '<EM class=x>',
    '</Em >',
    '<em/>',
    '<emph>',
    '<script>',
    '</script>',
    '<img src=x onerror=alert(1)>',
    '<a title="x>y">',
    '<!--',
    '-->',
    '<!x>',
    '<?x?>',
    '<',
    '>',
    '"',
    '&amp;',
    '&amp;lt;',
    '&lt;',
    '&#60;',
    '&#x202E;',
    '&#8203;',
    '&#7;',
    '&shy;',
    '&#xD800;',
    '&#x1F600;',
    '&nbsp;',
    '&bogus;',
    '\u202E',
    '\u2066',
    '\u0000',
    ' ',
    '\n',
    'text',
    'Verträge',
    '😀',
    'x'.repeat(60)
  ];

  test('text only, no invisible character, within the limits, every pair whole', () => {
    const random = seededRandom(SEED + 3);
    for (let run = 0; run < 3000; run++) {
      const fragments = Array.from({ length: Math.floor(random() * 5) }, () => {
        let html = '';
        const count = Math.floor(random() * 25);
        for (let i = 0; i < count; i++) html += PIECES[Math.floor(random() * PIECES.length)];
        return html;
      });
      property('teasers', run, fragments, () => {
        const snippets = teasersToSegments([{ 'hit.teaser.content': fragments }]);
        expect(snippets.length).toBeLessThanOrEqual(MAX_SNIPPETS);
        for (const segments of snippets) {
          expect(segments.length).toBeGreaterThan(0);
          expectSnippetShape(segments);
          // Every piece is well formed, so every segment must be too.
          for (const segment of segments) expect(segment.text.isWellFormed()).toBe(true);
        }
      });
    }
  });

  test('a failing property names its seed, run and input', () => {
    expect(() =>
      property(
        'demo',
        9,
        ['<em>'],
        () => {
          expect(true).toBe(false);
        },
        5
      )
    ).toThrow(/seed 5, stream demo, run 9, input \["<em>"\]; replay with IFINDER_FILTER_SEED=5/);
  });
});

describe('Given teasers of every shape, when the fragments of a hit are read, then the order and the read limit are pinned', () => {
  const empties = count => Array.from({ length: count }, () => '');
  const shown = snippets => snippets.map(textOf);

  test.each([
    [
      'nine empty fragments leave room for one more',
      [{ 'hit.teaser.content': empties(9) }, 'tenth', 'eleventh'],
      ['tenth']
    ],
    ['ten empty fragments fill the hit', [{ 'hit.teaser.content': empties(10) }, 'eleventh'], []],
    [
      'a value that is no string takes no place',
      [{ 'hit.teaser.content': [...new Array(9).fill(1), 'x'] }],
      ['x']
    ],
    [
      'only the first ten values of one field are looked at',
      [{ 'hit.teaser.content': [...new Array(10).fill(1), 'x'] }],
      []
    ],
    [
      'fields in their order, a plain string value read, the title skipped',
      [{ k1: empties(5), k2: 'plain', 'hit.teaser.title': 'T', k3: ['a', 'b'] }, 'c'],
      ['plain', 'a', 'b']
    ],
    [
      'a title in the middle of a map',
      [{ k1: ['one'], 'hit.teaser.title': ['T'], k2: 'two', k3: [null, 'three'] }],
      ['one', 'two', 'three']
    ],
    [
      'a full first field leaves no room for the next',
      [{ k1: [...empties(10), 'late'], k2: ['next'] }],
      []
    ],
    [
      'a full hit after the first map',
      [{ a: empties(4), b: empties(4), c: ['', '', 'late'] }, 'later'],
      []
    ],
    [
      'the room runs out inside the second field',
      [{ a: empties(8), b: ['x', 'y', 'z'] }, 'after'],
      ['x', 'y']
    ],
    [
      'null, numbers, nested lists and nested maps are skipped',
      [null, 7, ['nested'], { k: { x: 'y' } }, 'kept'],
      ['kept']
    ],
    [
      'one map without a list around it',
      { 'hit.teaser.content': ['a'], 'hit.teaser.title': ['t'] },
      ['a']
    ]
  ])('%s', (_label, teasers, expected) => {
    expect(shown(teasersToSegments(teasers))).toEqual(expected);
  });
});

describe('Given spaces next to surrogates, when a teaser becomes segments, then the snippet is trimmed and no half of a pair survives', () => {
  const emoji = String.fromCodePoint(0x1f600);
  const high = String.fromCodePoint(0xd83d);
  const low = String.fromCodePoint(0xde00);

  test.each([
    ['spaces around an emoji', ` ${emoji} `, [{ text: emoji, match: false }]],
    ['spaces inside and around a highlight', '  <em> x </em>  ', [{ text: 'x', match: true }]],
    ['a lone high surrogate between spaces', `a ${high} b`, [{ text: 'a b', match: false }]],
    ['a lone low surrogate before a trailing space', `x${low} `, [{ text: 'x', match: false }]],
    [
      'a pair split by a highlight, between spaces',
      ` ${high}<em>${low}</em> y `,
      [{ text: 'y', match: false }]
    ]
  ])('%s', (_label, html, expected) => {
    expect(teaserToSegments(html)).toEqual(expected);
  });
});

describe('Given the markup pattern built from named parts, when it runs over every code point, then it matches exactly as the single literal it replaced (SonarCloud S5843)', () => {
  /**
   * The pattern as it was written before it was split into named parts. Kept
   * as a string, so that it is compared and not used.
   */
  const LEGACY_MARKUP = new RegExp(
    String.raw`<!--[\s\S]*?(?:-->|$)|<[!?][^>]*(?:>|$)|<\/?[A-Za-z](?:"[^"]*(?:"|$)|'[^']*(?:'|$)|[^'">])*(?:>|$)`,
    'g'
  );

  /** Code points per probe string; every code point of a block is in each probe. */
  const BLOCK = 256;
  const LAST_CODE_POINT = 0x10ffff;
  const MARK = String.fromCodePoint(1);

  /** Every match of a pattern, framed by a mark, so that two runs compare as strings. */
  const framed = (pattern, text) => text.replace(pattern, `${MARK}$&${MARK}`);

  /** A character in every closed position: as text, in tags, comments, declarations and quoted values. */
  const inClosedMarkup = char =>
    `${char}<${char}><${char}a><a${char}><!${char}><?${char}><!--${char}--><a "${char}" '${char}' ${char}>` +
    `x${char}<em>${char}</em>${char}<a${char}"x>"${char}></${char}>`;

  /** A character right after the start of each construct, which only a later character (or the end) closes. */
  const OPENERS = ['<!--', '<?', '<!', '<a x="', "<a x='", '<a ', '</', '<'];

  test('the pattern has the same source and flags as the literal', () => {
    expect(MARKUP.source).toBe(LEGACY_MARKUP.source);
    expect(MARKUP.flags).toBe(LEGACY_MARKUP.flags);
  });

  test('every code point from U+0000 to U+10FFFF, lone surrogates included, gives the same matches', () => {
    const differences = [];
    for (let start = 0; start <= LAST_CODE_POINT; start += BLOCK) {
      const chars = [];
      for (
        let codePoint = start;
        codePoint < start + BLOCK && codePoint <= LAST_CODE_POINT;
        codePoint++
      ) {
        chars.push(String.fromCodePoint(codePoint));
      }
      const probes = [
        chars.map(inClosedMarkup).join(''),
        ...OPENERS.map(opener => chars.map(char => opener + char).join(''))
      ];
      for (const probe of probes) {
        if (framed(MARKUP, probe) !== framed(LEGACY_MARKUP, probe)) differences.push(start);
      }
    }
    expect(differences).toEqual([]);
  });
});
