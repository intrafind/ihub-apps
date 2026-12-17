// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The job summary of the walkthrough workflow (`.github/workflows/walkthrough.yml`):
 * for each journey that ran, its screens (title and description from
 * `manifest.json`) and the chapters of its video (`video/chapters.json`), and
 * where the artifact is. Markdown on stdout; the workflow appends it to
 * `$GITHUB_STEP_SUMMARY` and, on a pull request, posts it as one comment that it
 * updates on every push. The agent that wrote the pull request copies the
 * screen list and the chapters into the PR body ("Screens and video").
 *
 * Usage:
 *
 * ```bash
 * node tests/walkthrough/summary.mjs --artifact walkthrough-pr-42 \
 *   --artifact-url <url> --run-url <url> --outcome success \
 *   tests/walkthrough/chat-with-an-app.walkthrough.js
 * ```
 *
 * Without journey files it says that no journey changed. Run locally after
 * `npm run test:walkthrough` to see what CI will write.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const OUTPUT_ROOT = path.join(here, 'output');

/**
 * The options and journey files of the command line.
 *
 * @param {string[]} argv
 * @returns {{options: Record<string, string>, files: string[]}}
 */
export function parseArgs(argv) {
  const options = {};
  const files = [];
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg.startsWith('--')) {
      options[arg.slice(2)] = argv[i + 1] ?? '';
      i += 1;
    } else if (arg.trim()) {
      files.push(arg.trim());
    }
  }
  return { options, files };
}

/**
 * Read a JSON file, or `fallback` when it is missing or broken.
 *
 * @param {string} file
 * @param {*} fallback
 * @returns {*}
 */
function readJson(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return fallback;
  }
}

/**
 * A Markdown table cell: no line breaks; backslashes escaped before pipes, so a
 * backslash in the text cannot cancel the escape of the pipe after it.
 */
export const cell = text =>
  String(text ?? '')
    .replace(/\r?\n/g, ' ')
    .replaceAll('\\', '\\\\')
    .replaceAll('|', String.raw`\|`);

/** Seconds as `m:ss.s`. */
const clock = seconds => {
  const minutes = Math.floor(seconds / 60);
  const rest = (seconds - minutes * 60).toFixed(1).padStart(4, '0');
  return `${minutes}:${rest}`;
};

/**
 * The output of every journey that wrote one, by its source file.
 *
 * @param {string} outputRoot
 * @returns {Map<string, {dir: string, journey: Object}>}
 */
export function journeysBySource(outputRoot = OUTPUT_ROOT) {
  const found = new Map();
  if (!fs.existsSync(outputRoot)) return found;
  for (const entry of fs.readdirSync(outputRoot, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const dir = path.join(outputRoot, entry.name);
    const journey = readJson(path.join(dir, 'journey.json'), null);
    if (journey?.source) found.set(journey.source, { dir, journey });
  }
  return found;
}

/**
 * The Markdown of one journey: its screens and its video.
 *
 * @param {{dir: string, journey: Object}} output
 * @returns {string[]} lines
 */
function journeySection({ dir, journey }) {
  const lines = [`### ${journey.title}`, ''];
  lines.push(`\`${journey.source}\`, in the artifact under \`${path.basename(dir)}/\`.`, '');

  const screens = readJson(path.join(dir, 'manifest.json'), []);
  const desktop = screens.filter(screen => screen.look === 'desktop');
  if (desktop.length > 0) {
    lines.push('| Screen | Title | What it shows |', '| --- | --- | --- |');
    for (const screen of desktop) {
      lines.push(
        `| \`${cell(screen.file)}\` | ${cell(screen.title)} | ${cell(screen.description)} |`
      );
    }
    lines.push('');
  } else {
    lines.push('No screen was taken in the desktop look.', '');
  }
  const others = (journey.looks ?? []).filter(look => look !== 'desktop');
  for (const look of others) {
    const files = screens.filter(screen => screen.look === look).map(screen => screen.file);
    lines.push(
      files.length > 0
        ? `- **${look}**: ${files.length} screens (${files.map(file => `\`${path.basename(file)}\``).join(', ')})`
        : `- **${look}**: no screens (the play failed; see the log)`
    );
  }
  if (others.length > 0) lines.push('');

  lines.push(...videoSection({ dir, journey }));
  return lines;
}

/**
 * The Markdown of a journey's video: its file, its length and its chapters.
 *
 * @param {{dir: string, journey: Object}} output
 * @returns {string[]} lines
 */
function videoSection({ dir, journey }) {
  // A journey without a video may still have one on disk from an earlier local run.
  if (!journey.video) return [];
  const lines = [];
  const recordings = readJson(path.join(dir, 'video', 'chapters.json'), []);
  for (const recording of recordings) {
    const file = recording.files?.find(name => name.endsWith('.mp4')) ?? recording.files?.[0];
    const length = recording.durationSeconds ? `, ${recording.durationSeconds} s` : '';
    lines.push(`**Video** \`video/${file}\`${length}`, '');
    lines.push('| Start | Step | Caption |', '| --- | --- | --- |');
    for (const chapter of recording.chapters ?? []) {
      lines.push(`| ${clock(chapter.start)} | ${cell(chapter.step)} | ${cell(chapter.caption)} |`);
    }
    lines.push('');
  }
  if (recordings.length === 0) {
    lines.push('No video was saved (the recorded play failed; see the log).', '');
  }
  return lines;
}

/**
 * The whole summary.
 *
 * @param {{options: Record<string, string>, files: string[], outputRoot?: string}} input
 * @returns {string}
 */
export function renderSummary({ options, files, outputRoot = OUTPUT_ROOT }) {
  const lines = ['## Walkthrough: screens and video', ''];
  if (files.length === 0) {
    lines.push(
      'No walkthrough journey (`tests/walkthrough/*.walkthrough.js`) was added or changed, so nothing ran.',
      'A pull request that changes what a user or admin sees adds or updates one (`docs/walkthroughs.md`).'
    );
    return `${lines.join('\n')}\n`;
  }
  if (options.outcome && options.outcome !== 'success') {
    lines.push(
      '> [!WARNING]',
      '> A journey did not run through. The failed test is in the log; its trace and screenshot are in the artifact under `test-results/`.',
      ''
    );
  }
  const artifact = options.artifact
    ? `the workflow artifact **${options.artifact}**`
    : 'the artifact of this run';
  const download = options['artifact-url'] ? ` ([download](${options['artifact-url']}))` : '';
  const run = options['run-url'] ? ` of [this run](${options['run-url']})` : '';
  lines.push(
    `The screens and videos are in ${artifact}${download}${run}, one folder per journey. Screens are 2× PNGs; the video is an .mp4 with a caption per step.`,
    ''
  );

  const outputs = journeysBySource(outputRoot);
  for (const file of files) {
    const output = outputs.get(file);
    if (output) {
      lines.push(...journeySection(output));
    } else {
      lines.push(
        `### \`${file}\``,
        '',
        'No output: the journey failed before its first screen; see the log.',
        ''
      );
    }
  }
  return `${lines.join('\n')}\n`;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  process.stdout.write(renderSummary(parseArgs(process.argv.slice(2))));
}
