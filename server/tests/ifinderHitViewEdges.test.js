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
  MAX_SNIPPET_CHARS
} from '../services/integrations/ifinder/hitView.js';
import { seededRandom } from './helpers/ifinderQueryReader.js';

const SEED = Number(process.env.IFINDER_FILTER_SEED ?? 20261203);

const textOf = segments => segments.map(segment => segment.text).join('');

/** Runs one case of a property test; a failure names the seed, the run and the input. */
function property(stream, run, input, check, seed = SEED) {
  try {
    check();
  } catch (error) {
    error.message = `Property failed (seed ${seed}, stream ${stream}, run ${run}, input ${JSON.stringify(input)}; replay with IFINDER_FILTER_SEED=${seed})\n${error.message}`;
    throw error;
  }
}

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
    // A byte order mark (U+FEFF) is left out here: see ifinderS3aDefects.test.js.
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
    expect(textOf(teaserToSegments('a‎b‏c⁦d⁩e؜f\u0007g\u009Fh⁠i'))).toBe('abcdefghi');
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
    ['an invisible character inside the tag', 'a <e​m>b</e​m> c']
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
    '‮',
    '⁦',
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
