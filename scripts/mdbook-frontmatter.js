#!/usr/bin/env node

// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * mdBook preprocessor for the documentation site (registered in docs/book.toml). It reads the
 * YAML front-matter of every chapter (see shared/docsFrontMatter.js) and:
 *
 * - removes it, so `docs:build` does not render it as text;
 * - renders the page header the admin docs viewer shows: the SUMMARY section as an eyebrow above
 *   the title, and the front-matter `description` as the lead paragraph below it.
 *
 * The title stays a Markdown heading, so mdBook still gives it an id and indexes it for search.
 *
 * Protocol: mdBook first runs `<command> supports <renderer>` (exit 0: supported), then passes
 * `[context, book]` as JSON on stdin and reads the processed book as JSON from stdout.
 */
import { splitDocsFrontMatter } from '../shared/docsFrontMatter.js';

if (process.argv[2] === 'supports') process.exit(0);

const escapeHtml = value =>
  String(value)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');

/**
 * A top-level scalar of the front-matter block: `key: value`, `key: "value"` or `key: 'value'`.
 * The docs only use one-line strings here; anything else reads as absent.
 *
 * @param {string|null} block front-matter without the `---` lines
 * @param {string} key
 * @returns {string}
 */
function frontMatterString(block, key) {
  if (!block) return '';
  const line = block
    .split(/\r?\n/)
    .find(candidate => new RegExp(String.raw`^["']?${key}["']?[ \t]*:`).test(candidate));
  if (!line) return '';
  const raw = line.slice(line.indexOf(':') + 1).trim();
  if (raw.startsWith('"')) {
    try {
      return String(JSON.parse(raw.slice(0, raw.lastIndexOf('"') + 1)));
    } catch {
      return '';
    }
  }
  if (raw.startsWith("'")) return raw.slice(1, raw.lastIndexOf("'")).replaceAll("''", "'");
  // A plain scalar ends before a ` #` comment.
  const comment = raw.search(/\s#/);
  return (comment === -1 ? raw : raw.slice(0, comment)).trim();
}

const FENCE_RE = /^\s*(```|~~~)/;

/**
 * The body with its first `# Title` wrapped in the page header. A page without a level-1 heading
 * gets one from its SUMMARY title.
 *
 * @param {string} body Markdown without front-matter
 * @param {{ name: string, section?: string, description?: string }} page
 * @returns {string}
 */
function withPageHeader(body, { name, section, description }) {
  const lines = body.split('\n');
  let inFence = false;
  let titleAt = -1;
  for (let i = 0; i < lines.length; i++) {
    if (FENCE_RE.test(lines[i])) inFence = !inFence;
    if (!inFence && /^#[ \t]+\S/.test(lines[i])) {
      titleAt = i;
      break;
    }
  }
  const title = titleAt === -1 ? `<h1>${escapeHtml(name)}</h1>` : lines[titleAt].trimEnd();
  const header = [
    '<header class="docs-page-header">',
    ...(section ? [`<p class="docs-eyebrow">${escapeHtml(section)}</p>`] : []),
    '',
    title,
    '',
    ...(description ? [`<p class="docs-lead">${escapeHtml(description)}</p>`] : []),
    '</header>',
    ''
  ];
  if (titleAt === -1) return [...header, body].join('\n');
  return [...lines.slice(0, titleAt), ...header, ...lines.slice(titleAt + 1)].join('\n');
}

/** Process every chapter, whatever the book's JSON layout of this mdBook version. */
function processItems(items, state, depth) {
  for (const item of items || []) {
    if (item && typeof item === 'object' && typeof item.PartTitle === 'string') {
      state.section = item.PartTitle;
      continue;
    }
    const chapter = item?.Chapter;
    if (!chapter || typeof chapter.content !== 'string') continue;
    const { block, body } = splitDocsFrontMatter(chapter.content);
    // The first chapter before any part is the start page: no eyebrow, like the admin viewer.
    const section = depth === 0 && !state.section ? '' : state.section;
    chapter.content = withPageHeader(body, {
      name: chapter.name || '',
      section,
      description: frontMatterString(block, 'description')
    });
    processItems(chapter.sub_items, state, depth + 1);
  }
}

let input = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', chunk => {
  input += chunk;
});
process.stdin.on('end', () => {
  const [, book] = JSON.parse(input);
  // mdBook 0.5 calls the list `items`, 0.4 `sections`.
  processItems(book.items || book.sections, { section: '' }, 0);
  process.stdout.write(JSON.stringify(book));
});
