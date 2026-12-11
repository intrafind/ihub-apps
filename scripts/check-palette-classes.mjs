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
 * no removed line of the same file had. Editing a line (`text-[10px]` to
 * `text-xs`) or moving a class string within a file keeps its classes, so
 * neither is flagged; adding a class that was not there before, or moving one
 * into another file, is. Classes in comments are ignored.
 *
 * Checked files: `client/src/**\/*.{js,jsx,ts,tsx}` and everything under
 * `client/office/`, `client/extension/` and `client/nextcloud/`.
 *
 * Escape hatch: a line that has a real reason to use a palette colour (a
 * brand colour of a third party, a chart series) carries the comment
 * `palette-ok:` with a reason, for example `// palette-ok: Google brand blue`.
 * A bare `palette-ok` without a reason does not exempt the line.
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
import { gitExecutable } from './git-executable.js';

/**
 * Utilities that take a colour. `border-t-…`, `ring-offset-…`, `inset-ring-…`,
 * `inset-shadow-…` and `text-shadow-…` included; the longer names come first,
 * so `text-shadow-gray-500` is one class, not `text-…`.
 */
const COLOUR_UTILITIES =
  'inset-shadow|inset-ring|text-shadow|bg|text|border(?:-[xytrblse])?|ring(?:-offset)?|outline|fill|stroke|from|via|to|divide|placeholder|decoration|accent|caret|shadow';

/** Tailwind's default palette hues, v4.1+ included (black and white are not a palette ramp). */
const PALETTE_HUES =
  'indigo|blue|gray|slate|zinc|neutral|stone|mauve|olive|mist|taupe|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|violet|purple|fuchsia|pink|rose';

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

/** The exemption with its reason: `palette-ok: Google brand blue`. A bare marker does not count. */
const ESCAPE_WITH_REASON = /palette-ok:\s*\S/;

/**
 * The code of one source line without its comments, so a class named in a
 * comment ("was bg-indigo-600") is not flagged.
 *
 * A heuristic without a parser: it removes `/* … *\/` blocks (also across
 * lines, through |state|), a `//` comment that follows the start of the line,
 * a space or one of `{;,()` (so `https://` stays), and JSDoc continuation
 * lines (`* …`), whose opening line a zero-context diff may not show.
 *
 * @param {string} line - A line of source
 * @param {{inBlock: boolean}} state - Whether a block comment is open; updated
 * @returns {string} The line without comments
 */
export function stripComments(line, state) {
  let code = '';
  let rest = line;
  while (rest) {
    if (state.inBlock) {
      const end = rest.indexOf('*/');
      if (end === -1) return code;
      state.inBlock = false;
      rest = rest.slice(end + 2);
      continue;
    }
    // A comment opens only where code can start (line start, whitespace or `{;,()`),
    // so `accept="image/*"` or `'https://…'` inside a string is not taken for one.
    const blockComment = /(^|[\s{;,()])\/\*/.exec(rest);
    const start = blockComment ? blockComment.index + blockComment[1].length : -1;
    const lineComment = /(^|[\s{;,()])\/\//.exec(rest);
    const lineAt = lineComment ? lineComment.index + lineComment[1].length : -1;
    if (lineAt !== -1 && (start === -1 || lineAt < start)) return code + rest.slice(0, lineAt);
    if (start === -1) return code + rest;
    code += rest.slice(0, start);
    state.inBlock = true;
    rest = rest.slice(start + 2);
  }
  if (/^\s*\*(?:\s|$)/.test(code) && !code.includes('*/')) return '';
  return code;
}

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
 * Every removed line of a checked file gives back its classes to that file;
 * each added class first uses up a removed one of exactly the same spelling
 * in the same file (the line was edited or moved within the file), and only
 * the rest is new. A renamed file counts as one file when the diff detects
 * the rename. Comments are ignored, and lines with `palette-ok: <reason>` are
 * skipped.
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
  /** Removed classes per file: Map<file, Map<className, count>>. */
  const removed = new Map();
  let file = null;
  let oldFile = null;
  let lineNumber = 0;
  // Block comments are tracked per side and reset at each hunk.
  let addedState = { inBlock: false };
  let removedState = { inBlock: false };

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
      addedState = { inBlock: false };
      removedState = { inBlock: false };
      continue;
    }
    if (raw.startsWith('diff --git ')) {
      file = null;
      oldFile = null;
      continue;
    }

    if (raw.startsWith('+')) {
      const current = lineNumber++;
      const code = stripComments(raw.slice(1), addedState);
      if (!file || !checked.test(file) || ESCAPE_WITH_REASON.test(raw)) continue;
      for (const className of findPaletteClasses(code)) {
        added.push({ file, line: current, className });
      }
    } else if (raw.startsWith('-')) {
      // Credited to the file as it is now (the new name of a renamed file).
      const source = file || oldFile;
      const code = stripComments(raw.slice(1), removedState);
      if (!source || !checked.test(source)) continue;
      const credits = removed.get(source) || new Map();
      for (const className of findPaletteClasses(code)) {
        credits.set(className, (credits.get(className) || 0) + 1);
      }
      removed.set(source, credits);
    } else if (raw.startsWith(' ')) {
      lineNumber++;
    }
  }

  return added.filter(({ file: addedFile, className }) => {
    const credits = removed.get(addedFile);
    const left = credits?.get(className) || 0;
    if (left === 0) return true;
    credits.set(className, left - 1);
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
    gitExecutable(),
    [
      '-c',
      'core.quotePath=false',
      'diff',
      '--unified=0',
      '--no-color',
      // Renames detected, so a renamed file keeps its classes.
      '--find-renames',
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
