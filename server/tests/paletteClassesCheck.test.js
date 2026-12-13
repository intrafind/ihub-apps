// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  findNewPaletteClasses,
  findPaletteClasses,
  parseArgs
} from '../../scripts/check-palette-classes.mjs';

/**
 * A zero-context diff of one file, as `git diff --unified=0` prints it.
 *
 * @param {string} file - Repository path
 * @param {string[]} removed - Lines the change removes
 * @param {string[]} added - Lines the change adds
 * @param {number} [start=10] - First line number of the added lines
 */
function diffOf(file, removed, added, start = 10) {
  return [
    `diff --git a/${file} b/${file}`,
    `--- a/${file}`,
    `+++ b/${file}`,
    `@@ -${start},${removed.length} +${start},${added.length} @@`,
    ...removed.map(line => `-${line}`),
    ...added.map(line => `+${line}`)
  ].join('\n');
}

const classes = diff => findNewPaletteClasses(diff).map(found => found.className);

describe('check-palette-classes: the matcher', () => {
  it('finds a palette class and leaves semantic utilities alone', () => {
    assert.deepEqual(findPaletteClasses('className="bg-indigo-600 text-white"'), ['bg-indigo-600']);
    assert.deepEqual(
      findPaletteClasses('className="bg-primary hover:bg-primary-hover text-on-primary"'),
      []
    );
    assert.deepEqual(findPaletteClasses('className="text-fg-muted border-line-control"'), []);
  });

  it('keeps variants and the opacity modifier with the class', () => {
    assert.deepEqual(findPaletteClasses('"dark:hover:text-gray-400/50"'), [
      'dark:hover:text-gray-400/50'
    ]);
    assert.deepEqual(findPaletteClasses('"data-[state=open]:bg-sky-50 !text-blue-700"'), [
      'data-[state=open]:bg-sky-50',
      '!text-blue-700'
    ]);
    assert.deepEqual(findPaletteClasses('"md:border-t-red-200 ring-offset-gray-800"'), [
      'md:border-t-red-200',
      'ring-offset-gray-800'
    ]);
  });

  it('knows the newer hues and the inset and text-shadow utilities', () => {
    assert.deepEqual(
      findPaletteClasses('"bg-mauve-100 text-olive-700 border-mist-200 fill-taupe-500"'),
      ['bg-mauve-100', 'text-olive-700', 'border-mist-200', 'fill-taupe-500']
    );
    assert.deepEqual(
      findPaletteClasses('"inset-shadow-gray-200 inset-ring-red-500/20 text-shadow-sky-300"'),
      ['inset-shadow-gray-200', 'inset-ring-red-500/20', 'text-shadow-sky-300']
    );
  });

  it('ignores black, white, arbitrary values and hues inside longer words', () => {
    assert.deepEqual(findPaletteClasses('"bg-black/50 text-white bg-[#4f46e5]"'), []);
    assert.deepEqual(findPaletteClasses('"my-text-gray-500 bg-gray-100x"'), []);
    assert.deepEqual(findPaletteClasses('"text-xs text-[0.6875rem]"'), []);
  });
});

describe('check-palette-classes: the diff', () => {
  it('fails on an added bg-indigo-600 and passes an added bg-primary', () => {
    const file = 'client/src/features/chat/components/Example.jsx';
    assert.deepEqual(classes(diffOf(file, [], ['<button className="bg-indigo-600" />'])), [
      'bg-indigo-600'
    ]);
    assert.deepEqual(classes(diffOf(file, [], ['<button className="bg-primary" />'])), []);
  });

  it('reports the file and the line number of the added line', () => {
    const file = 'client/src/A.jsx';
    assert.deepEqual(
      findNewPaletteClasses(diffOf(file, [], ['<p />', '<p className="text-red-600" />'], 40)),
      [{ file, line: 41, className: 'text-red-600' }]
    );
  });

  it('ignores unchanged context lines and removed lines', () => {
    const diff = [
      'diff --git a/client/src/A.jsx b/client/src/A.jsx',
      '--- a/client/src/A.jsx',
      '+++ b/client/src/A.jsx',
      '@@ -1,3 +1,3 @@',
      ' <div className="bg-gray-100">',
      '-  <p className="text-gray-500" />',
      '+  <p className="text-fg-muted" />',
      ' </div>'
    ].join('\n');
    assert.deepEqual(classes(diff), []);
  });

  it('does not flag a class an edited or moved line keeps', () => {
    const file = 'client/src/A.jsx';
    // An edited line: only the text size changed.
    assert.deepEqual(
      classes(
        diffOf(
          file,
          ['<span className="text-[10px] text-gray-700" />'],
          ['<span className="text-xs text-gray-700" />']
        )
      ),
      []
    );
    // Moved to another line of the same file.
    const movedWithin = [
      'diff --git a/client/src/A.jsx b/client/src/A.jsx',
      '--- a/client/src/A.jsx',
      '+++ b/client/src/A.jsx',
      '@@ -3 +2,0 @@',
      '-<p className="bg-red-50" />',
      '@@ -20,0 +20 @@',
      '+<p className="bg-red-50" />'
    ].join('\n');
    assert.deepEqual(classes(movedWithin), []);
  });

  it('credits a removed class only to its own file', () => {
    const moved = [
      diffOf('client/src/A.jsx', ['<p className="bg-red-50" />'], []),
      diffOf('client/src/B.jsx', [], ['<p className="bg-red-50" />'])
    ].join('\n');
    assert.deepEqual(findNewPaletteClasses(moved), [
      { file: 'client/src/B.jsx', line: 10, className: 'bg-red-50' }
    ]);
    // One removal credits one addition, not two.
    assert.deepEqual(
      classes(
        diffOf(
          'client/src/A.jsx',
          ['<p className="bg-red-50" />'],
          ['<p className="bg-red-50" />', '<i className="bg-red-50" />']
        )
      ),
      ['bg-red-50']
    );
  });

  it('keeps the classes of a renamed file', () => {
    const renamed = [
      'diff --git a/client/src/Old.jsx b/client/src/New.jsx',
      'similarity index 90%',
      'rename from client/src/Old.jsx',
      'rename to client/src/New.jsx',
      '--- a/client/src/Old.jsx',
      '+++ b/client/src/New.jsx',
      '@@ -4 +4 @@',
      '-export function Old() { return <p className="text-gray-500" />; }',
      '+export function New() { return <p className="text-gray-500" />; }'
    ].join('\n');
    assert.deepEqual(classes(renamed), []);
  });

  it('flags a class an edited line adds next to the ones it keeps', () => {
    assert.deepEqual(
      classes(
        diffOf(
          'client/src/A.jsx',
          ['<p className="text-gray-700" />'],
          ['<p className="text-gray-700 dark:text-gray-300" />']
        )
      ),
      ['dark:text-gray-300']
    );
  });

  it('ignores classes named in comments', () => {
    const file = 'client/src/A.jsx';
    assert.deepEqual(
      classes(
        diffOf(
          file,
          [],
          [
            '// was bg-indigo-600 before the tokens',
            'const a = 1; /* text-gray-500 is gone */',
            '{/* border-red-200 */}',
            '/**',
            ' * Replaces `bg-blue-500`.',
            ' */',
            '<a href="https://example.com/x" className="bg-blue-50" />'
          ]
        )
      ),
      ['bg-blue-50']
    );
    // A block comment over several added lines.
    assert.deepEqual(
      classes(
        diffOf(file, [], ['/* old:', '   bg-gray-100 text-gray-700', '*/ const c = "bg-sky-50";'])
      ),
      ['bg-sky-50']
    );
  });

  it('does not take /* inside a string for a comment', () => {
    const file = 'client/src/A.jsx';
    assert.deepEqual(
      classes(
        diffOf(
          file,
          [],
          [
            '<input type="file" accept="image/*" />',
            '<div className="bg-indigo-600" />',
            "const types = ['audio/*', 'video/*']; const c = 'text-red-600';"
          ]
        )
      ),
      ['bg-indigo-600', 'text-red-600']
    );
  });

  it('needs a reason after palette-ok', () => {
    assert.deepEqual(
      classes(diffOf('client/src/A.jsx', [], ['<p className="bg-blue-600" /> {/* palette-ok */}'])),
      ['bg-blue-600']
    );
  });

  it('skips a line marked palette-ok with a reason', () => {
    assert.deepEqual(
      classes(
        diffOf(
          'client/src/A.jsx',
          [],
          ['<Logo className="fill-blue-600" /> {/* palette-ok: Google brand blue */}']
        )
      ),
      []
    );
  });

  it('checks client/src sources and the embed folders only', () => {
    const line = ['<p className="bg-blue-500" />'];
    assert.deepEqual(classes(diffOf('client/src/A.jsx', [], line)), ['bg-blue-500']);
    assert.deepEqual(classes(diffOf('client/office/taskpane.jsx', [], line)), ['bg-blue-500']);
    assert.deepEqual(classes(diffOf('client/extension/popup.html', [], line)), ['bg-blue-500']);
    assert.deepEqual(classes(diffOf('client/nextcloud/main.jsx', [], line)), ['bg-blue-500']);
    assert.deepEqual(classes(diffOf('client/src/styles/App.css', [], line)), []);
    assert.deepEqual(classes(diffOf('server/routes/a.js', [], line)), []);
    assert.deepEqual(classes(diffOf('tests/unit/client/a.test.jsx', [], line)), []);
  });
});

describe('check-palette-classes: arguments', () => {
  it('defaults to origin/main, or the pull request target in GitHub Actions', () => {
    assert.equal(parseArgs([], {}).base, 'origin/main');
    assert.equal(parseArgs([], { GITHUB_BASE_REF: 'release' }).base, 'origin/release');
    assert.equal(parseArgs(['--base', 'origin/dev'], {}).base, 'origin/dev');
    assert.equal(parseArgs(['--stdin'], {}).stdin, true);
  });

  it('refuses a base that git would read as an option', () => {
    assert.throws(() => parseArgs(['--base', '--output=/tmp/x'], {}), /Invalid base ref/);
  });
});
