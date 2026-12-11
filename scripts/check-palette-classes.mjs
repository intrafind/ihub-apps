#!/usr/bin/env node

// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Palette colour class ratchet for pull requests (docs/design-tokens.md,
 * "Colour classes in new code").
 *
 * The client has thousands of palette colour classes (`bg-indigo-600`,
 * `text-gray-500`, …). They bypass the design tokens, so a customer theme and
 * a new look cannot reach them. This script fails when a change ADDS a new
 * one; existing classes are not flagged, so old code moves to the semantic
 * utilities (`bg-primary`, `text-fg-muted`, `border-line`) as it is touched.
 *
 * What counts as new: a palette class on an added line of a checked file that
 * no removed line of the same change had. Editing a line (`text-[10px]` to
 * `text-xs`) or moving a class string to another line or file keeps its
 * classes, so neither is flagged; adding a class that was not there before is.
 *
 * Checked files: `client/src/**\/*.{js,jsx,ts,tsx}` and everything under
 * `client/office/`, `client/extension/` and `client/nextcloud/`.
 *
 * Escape hatch: a line that has a real reason to use a palette colour (a
 * brand colour of a third party, a chart series) carries the comment
 * `palette-ok` with a reason, for example `// palette-ok: Google brand blue`.
 *
 * Usage:
 *   node scripts/check-palette-classes.mjs                    # against origin/main, incl. uncommitted changes
 *   node scripts/check-palette-classes.mjs --base origin/dev  # another base
 *   git diff --unified=0 origin/main...HEAD | node scripts/check-palette-classes.mjs --stdin
 *
 * In GitHub Actions `GITHUB_BASE_REF` (the pull request's target branch) sets
 * the default base to `origin/$GITHUB_BASE_REF`.
 *
 * Findings are printed as GitHub annotations, which show inline on the PR.
 * Exit code: 0 no new palette classes, 1 new ones found, 2 usage or git error.
 */

import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

/** Utilities that take a colour. `border-t-…`, `ring-offset-…` and friends included. */
const COLOUR_UTILITIES =
  'bg|text|border(?:-[xytrblse])?|ring(?:-offset)?|outline|fill|stroke|from|via|to|divide|placeholder|decoration|accent|caret|shadow';

/** Tailwind's default palette hues (black and white are not a palette ramp). */
const PALETTE_HUES =
  'indigo|blue|gray|slate|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|violet|purple|fuchsia|pink|rose';

/**
 * One palette colour class with its variants and opacity:
 * `bg-indigo-600`, `dark:hover:text-gray-400/50`, `md:border-t-red-200`,
 * `!text-blue-700`, `data-[state=open]:bg-sky-50`.
 *
 * Not matched: semantic utilities (`bg-primary`), arbitrary values
 * (`bg-[#fff]`), `black`/`white`, and a hue inside a longer word
 * (`bg-gray-100x`, `my-text-gray-500`).
 */
export const PALETTE_CLASS = new RegExp(
  String.raw`(?<![\w\-/\[])((?:[\w-]+(?:\[[^\]\s]*\])?:)*)!?(${COLOUR_UTILITIES})-(${PALETTE_HUES})-(\d{2,3})(?:\/(?:\d{1,3}|\[[^\]\s]+\]))?!?(?![\w-])`,
  'g'
);

/** The comment that exempts a line. */
export const ESCAPE_MARKER = 'palette-ok';

/** Repository paths whose added lines are checked. */
export const CHECKED_PATHS =
  /^client\/(?:src\/.*\.(?:js|jsx|ts|tsx)|(?:office|extension|nextcloud)\/.+)$/;

/**
 * The palette colour classes in one line of source.
 *
 * @param {string} line - A line of source code
 * @returns {string[]} The classes as written, with variants and opacity
 * @example
 * findPaletteClasses('className="bg-primary dark:hover:text-gray-400/50"');
 * // ['dark:hover:text-gray-400/50']
 */
export function findPaletteClasses(line) {
  return [...line.matchAll(PALETTE_CLASS)].map(match => match[0]);
}

/** Line number a zero-context hunk header ("@@ -a,b +c,d @@") starts its added lines at. */
function hunkStart(header) {
  const match = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(header);
  return match ? Number(match[1]) : null;
}

/**
 * The palette colour classes a unified diff adds, minus the ones it removes.
 *
 * Every removed line of a checked file gives back its classes; each added
 * class first uses up a removed one of exactly the same spelling (the line
 * was edited or moved), and only the rest is new. Lines with `palette-ok`
 * are skipped.
 *
 * @param {string} diff - Output of `git diff --unified=0 --no-color` (other context sizes work too)
 * @param {Object} [options]
 * @param {RegExp} [options.checked=CHECKED_PATHS] - The repository paths to check
 * @returns {{file: string, line: number, className: string}[]} The new classes, in diff order
 * @example
 * findNewPaletteClasses('+++ b/client/src/A.jsx\n@@ -0,0 +1 @@\n+<p className="bg-indigo-600" />');
 * // [{ file: 'client/src/A.jsx', line: 1, className: 'bg-indigo-600' }]
 */
export function findNewPaletteClasses(diff, { checked = CHECKED_PATHS } = {}) {
  const added = [];
  const removed = new Map();
  let file = null;
  let oldFile = null;
  let lineNumber = 0;

  for (const raw of diff.split('\n')) {
    if (raw.startsWith('--- ')) {
      // git ends the header with a tab when the path contains a space.
      oldFile = /^--- a\/(.+?)\t?$/.exec(raw)?.[1] ?? null;
      continue;
    }
    if (raw.startsWith('+++ ')) {
      file = /^\+\+\+ b\/(.+?)\t?$/.exec(raw)?.[1] ?? null;
      continue;
    }
    if (raw.startsWith('@@ ')) {
      lineNumber = hunkStart(raw) ?? lineNumber;
      continue;
    }
    if (raw.startsWith('diff --git ')) {
      file = null;
      oldFile = null;
      continue;
    }

    if (raw.startsWith('+')) {
      const current = lineNumber++;
      if (!file || !checked.test(file) || raw.includes(ESCAPE_MARKER)) continue;
      for (const className of findPaletteClasses(raw.slice(1))) {
        added.push({ file, line: current, className });
      }
    } else if (raw.startsWith('-')) {
      const source = oldFile || file;
      if (!source || !checked.test(source)) continue;
      for (const className of findPaletteClasses(raw.slice(1))) {
        removed.set(className, (removed.get(className) || 0) + 1);
      }
    } else if (raw.startsWith(' ')) {
      lineNumber++;
    }
  }

  return added.filter(({ className }) => {
    const left = removed.get(className) || 0;
    if (left === 0) return true;
    removed.set(className, left - 1);
    return false;
  });
}

/**
 * Parses the command line.
 *
 * @param {string[]} argv - `process.argv.slice(2)`
 * @param {NodeJS.ProcessEnv} env - The environment (`GITHUB_BASE_REF`)
 * @returns {{base: string, stdin: boolean}}
 */
export function parseArgs(argv, env = {}) {
  let base = env.GITHUB_BASE_REF ? `origin/${env.GITHUB_BASE_REF}` : 'origin/main';
  let stdin = false;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--base') base = argv[++i];
    else if (argv[i].startsWith('--base=')) base = argv[i].slice('--base='.length);
    else if (argv[i] === '--stdin') stdin = true;
    else throw new Error(`Unknown argument: ${argv[i]}`);
  }
  // A ref, never an option: git would read "--output=…" as one.
  if (!base || !/^\w[\w./~^@{}-]*$/.test(base)) throw new Error(`Invalid base ref: ${base}`);
  return { base, stdin };
}

/**
 * The diff of the change: the merge base with |base| against the working
 * tree, so uncommitted changes count when it runs locally.
 *
 * @param {string} base - The base ref
 * @returns {string}
 */
function gitDiff(base) {
  return execFileSync(
    'git',
    [
      '-c',
      'core.quotePath=false',
      'diff',
      '--unified=0',
      '--no-color',
      '--no-renames',
      '--merge-base',
      base,
      '--',
      'client/src',
      'client/office',
      'client/extension',
      'client/nextcloud'
    ],
    { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }
  );
}

/** The whole of stdin (a pipe is non-blocking, so not `readFileSync(0)`). */
async function readStdin() {
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  return Buffer.concat(chunks).toString('utf8');
}

/** Runs the check as a command. */
async function main() {
  let options;
  try {
    options = parseArgs(process.argv.slice(2), process.env);
  } catch (error) {
    console.error(error.message);
    console.error('Usage: node scripts/check-palette-classes.mjs [--base <ref>] [--stdin]');
    process.exit(2);
  }

  const diff = options.stdin ? await readStdin() : gitDiff(options.base);
  const found = findNewPaletteClasses(diff);

  for (const { file, line, className } of found) {
    console.log(
      `::error file=${file},line=${line},title=New palette colour class::${className} is a palette colour. ` +
        'Use a semantic utility (bg-primary, text-fg-muted, border-line, …) from docs/design-tokens.md.'
    );
  }

  if (found.length === 0) {
    console.log('No new palette colour classes.');
    return;
  }
  console.log(
    `\n${found.length} new palette colour class(es). Replace them with the semantic utilities in ` +
      `docs/design-tokens.md ("Colour classes in new code"). A line with a real reason to keep one ` +
      `carries the comment "${ESCAPE_MARKER}: <reason>".`
  );
  process.exit(1);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(error => {
    console.error(error.message || error);
    process.exit(2);
  });
}
