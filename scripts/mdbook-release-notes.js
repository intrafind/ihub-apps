#!/usr/bin/env node

// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * mdBook preprocessor for the documentation site (registered in docs/book.toml): adds the release
 * notes from `docs/releases/` as a part of their own, one page per release, so the site shows what
 * **Admin → What's New** shows inside iHub.
 *
 * SUMMARY.md does not list them: the pages are generated at build time, so a new release needs no
 * edit there, and the admin documentation viewer (which reads SUMMARY.md) keeps sending release
 * notes to What's New.
 *
 * - The part goes before the part named by `before-part` in book.toml, or at the end.
 * - `releases/index.md` ("All releases") lists the releases; each minor series (`5.7`) is a page
 *   that lists its releases and holds them as sub-chapters; `releases/<version>/index.md` is one
 *   release.
 * - A release page reads like What's New: the highlights, then breaking changes, new & improved
 *   and fixes. Entry headings keep the ids What's New uses, so links written for it work here.
 * - The page sits in the directory of the release's files, so image and documentation links
 *   resolve as written. Links between the section files of a release point into the one page;
 *   links to another release point to its page.
 *
 * Protocol: as scripts/mdbook-frontmatter.js, which runs after this one and renders the page
 * header.
 */
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  RELEASE_SECTIONS,
  UNRELEASED_VERSION,
  countEntries,
  isReleaseVersionName,
  parseReleaseSections,
  sortVersionsNewestFirst,
  splitHighlights
} from '../server/utils/releaseNotes.js';

/** The part title and its entry page. */
export const PART_TITLE = 'Release notes';
const INDEX_PATH = 'releases/index.md';

/** Section headings, in What's New's words and order. */
const SECTION_HEADINGS = {
  breakingChanges: { title: 'Breaking changes', id: 'breaking-changes' },
  features: { title: 'New & improved', id: 'new-and-improved' },
  fixes: { title: 'Fixes', id: 'fixes' }
};

const FENCE_RE = /^ {0,3}(`{3,}|~{3,})/;
const HEADING_RE = /^( {0,3})(#{1,6})(?=\s|$)/;
const LINK_RE = /(\]\()([^)\s]+)((?:\s+"[^"]*")?\))/g;

/** Letters and digits only: how What's New compares a link fragment with an entry id. */
const compact = text =>
  String(text ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '');

const releaseLabel = version =>
  version === UNRELEASED_VERSION ? 'Unreleased' : `Version ${version}`;

/** `5.7` for `5.7.1`; null for `next` and anything that is not a version. */
const minorOf = version => /^(\d+\.\d+)\./.exec(version)?.[1] ?? null;

/**
 * Apply `fn` to every line outside fenced code blocks.
 *
 * @param {string} markdown
 * @param {(line: string) => string} fn
 */
function mapProseLines(markdown, fn) {
  let openFence = null;
  return String(markdown ?? '')
    .split('\n')
    .map(line => {
      const fence = FENCE_RE.exec(line);
      if (fence) {
        if (!openFence) openFence = fence[1];
        else if (fence[1].startsWith(openFence[0]) && fence[1].length >= openFence.length) {
          openFence = null;
        }
        return line;
      }
      return openFence ? line : fn(line);
    })
    .join('\n');
}

const demote = (markdown, levels) =>
  levels === 0
    ? markdown
    : mapProseLines(markdown, line =>
        line.replace(
          HEADING_RE,
          (_, indent, hashes) => `${indent}${'#'.repeat(Math.min(hashes.length + levels, 6))}`
        )
      );

/**
 * Read every release directory that has entries.
 *
 * @param {string} releasesDir
 * @returns {Array<{ version: string, highlights: object|null, sections: object, counts: object }>}
 *   newest first, unreleased changes ahead
 */
export function readReleases(releasesDir) {
  if (!existsSync(releasesDir)) return [];
  const names = readdirSync(releasesDir, { withFileTypes: true })
    .filter(dirent => dirent.isDirectory() && isReleaseVersionName(dirent.name))
    .map(dirent => dirent.name);
  return sortVersionsNewestFirst(names)
    .map(version => {
      const files = {};
      for (const section of RELEASE_SECTIONS) {
        const file = join(releasesDir, version, section.file);
        files[section.file] = existsSync(file) ? readFileSync(file, 'utf8') : '';
      }
      const { highlights, sections } = splitHighlights(parseReleaseSections(files));
      return { version, highlights, sections, counts: countEntries(sections) };
    })
    .filter(release => release.counts.total > 0);
}

/**
 * The ids a release page gives its headings, by compact form, so a link fragment in either style
 * (`#configtoolsjson-is-removed`, `#config-tools-json-is-removed`) finds its entry.
 */
function anchorIndex(release) {
  const byCompact = new Map();
  const add = id => {
    if (!byCompact.has(compact(id))) byCompact.set(compact(id), id);
  };
  if (release.highlights) add('highlights');
  for (const section of RELEASE_SECTIONS) {
    if (release.sections[section.key].entries.length === 0) continue;
    add(SECTION_HEADINGS[section.key].id);
    for (const entry of release.sections[section.key].entries) add(entry.id);
  }
  return byCompact;
}

/**
 * Point a link written in a release's section file at the generated pages.
 *
 * @param {string} target link target as written
 * @param {string} version the release the link appears in
 * @param {Map<string, Map<string, string>>} anchors per version, from {@link anchorIndex}
 * @returns {string}
 */
export function rewriteReleaseLink(target, version, anchors) {
  if (/^[a-z][a-z0-9+.-]*:/i.test(target)) return target; // https:, mailto:, …
  const hash = target.indexOf('#');
  const path = hash === -1 ? target : target.slice(0, hash);
  const fragment = hash === -1 ? '' : target.slice(hash + 1);

  let targetVersion = null;
  if (path === '') targetVersion = version;
  const sameRelease = /^(?:\.\/)?(breaking-changes|features|fixes)\.md$/i.exec(path);
  if (sameRelease) targetVersion = version;
  const otherRelease = /^\.\.\/([^/]+)\/(breaking-changes|features|fixes)\.md$/i.exec(path);
  if (otherRelease && anchors.has(otherRelease[1])) targetVersion = otherRelease[1];
  if (!targetVersion) return target;

  const known = anchors.get(targetVersion);
  const section = sameRelease?.[1] ?? otherRelease?.[2];
  const anchor =
    (fragment && known?.get(compact(decodeURIComponent(fragment)))) ||
    fragment ||
    (section && SECTION_HEADINGS[RELEASE_SECTIONS.find(s => s.file === `${section}.md`).key].id) ||
    '';
  const page = targetVersion === version ? '' : `../${targetVersion}/index.md`;
  const suffix = anchor ? '#' + anchor : '';
  return page + suffix || target;
}

const rewriteLinks = (markdown, version, anchors) =>
  mapProseLines(markdown, line =>
    line.replace(
      LINK_RE,
      (_, open, target, close) => `${open}${rewriteReleaseLink(target, version, anchors)}${close}`
    )
  );

/** `59 breaking changes · 84 new & improved · 92 fixes` — the sections with entries. */
function describeCounts(counts) {
  const nouns = {
    breakingChanges: n => `${n} breaking ${n === 1 ? 'change' : 'changes'}`,
    features: n => `${n} new & improved`,
    fixes: n => `${n} ${n === 1 ? 'fix' : 'fixes'}`
  };
  return RELEASE_SECTIONS.filter(section => counts[section.key] > 0)
    .map(section => nouns[section.key](counts[section.key]))
    .join(' · ');
}

/**
 * One release as a page.
 *
 * @param {{ version: string, highlights: object|null, sections: object, counts: object }} release
 * @param {Map<string, Map<string, string>>} anchors
 * @returns {string}
 */
export function renderReleasePage(release, anchors) {
  const { version } = release;
  const blocks = [`# ${releaseLabel(version)}`];
  blocks.push(
    version === UNRELEASED_VERSION
      ? 'Changes that are not part of a tagged release yet. In iHub, admins find these notes under **Admin → What’s New**.'
      : `${describeCounts(release.counts)}. In iHub, admins find these notes under **Admin → What’s New**.`
  );
  const used = new Set(['highlights']);
  if (release.highlights) {
    blocks.push('## Highlights {#highlights}');
    if (release.highlights.body) {
      blocks.push(rewriteLinks(release.highlights.body.trim(), version, anchors));
    }
  }
  for (const section of RELEASE_SECTIONS) {
    blocks.push(...renderSection(section, release, anchors, used));
  }
  return `${blocks.join('\n\n')}\n`;
}

/** `id`, or `id-2`, `id-3`, … when the page already has it; the result is added to `used`. */
function uniqueId(id, used) {
  let unique = id;
  let n = 2;
  while (used.has(unique)) {
    unique = `${id}-${n}`;
    n += 1;
  }
  used.add(unique);
  return unique;
}

/** The blocks of one section of a release page: none when the section has no entries. */
function renderSection(section, release, anchors, used) {
  const entries = release.sections[section.key].entries;
  if (entries.length === 0) return [];
  const heading = SECTION_HEADINGS[section.key];
  used.add(heading.id);
  const blocks = [`## ${heading.title} {#${heading.id}}`];
  if (section.key === 'breakingChanges') {
    blocks.push('> [!WARNING]\n> Action is needed before or after upgrading.');
  }
  for (const entry of entries) {
    blocks.push(`### ${entry.title} {#${uniqueId(entry.id, used)}}`);
    if (entry.body) {
      blocks.push(rewriteLinks(demote(entry.body.trim(), 1), release.version, anchors));
    }
  }
  return blocks;
}

/** The part's entry page: every release with what it holds. */
function renderIndexPage(releases) {
  const lines = releases.map(
    release =>
      `- [${releaseLabel(release.version)}](${release.version}/index.md) — ${describeCounts(release.counts)}`
  );
  return [
    `# ${PART_TITLE}`,
    'What each iHub release changed, newest first. Read the **breaking changes** of every release between your version and the one you upgrade to: they say what to do before and after the upgrade. In iHub, admins find the same notes under **Admin → What’s New**.',
    lines.join('\n'),
    ''
  ].join('\n\n');
}

function renderSeriesPage(minor, releases) {
  return [
    `# ${minor}.x releases`,
    releases
      .map(
        release =>
          `- [${releaseLabel(release.version)}](${release.version}/index.md) — ${describeCounts(release.counts)}`
      )
      .join('\n'),
    ''
  ].join('\n\n');
}

const chapter = (name, path, content, parentNames, number, subItems = []) => ({
  Chapter: {
    name,
    content,
    number,
    sub_items: subItems,
    path,
    source_path: null,
    parent_names: parentNames
  }
});

const INDEX_TITLE = 'All releases';

/**
 * The book items to add: a part title, then at the top level of that part the index page,
 * unreleased changes, and one page per minor series that holds its releases.
 *
 * mdBook nests a chapter in the navigation by the length of its section number, so every chapter
 * gets one, from `firstNumber` on. The site does not show the numbers (`no-section-label`).
 *
 * @param {ReturnType<typeof readReleases>} releases
 * @param {number} [firstNumber] the section number of the first chapter
 * @returns {object[]} empty when there are no release notes
 */
export function buildReleaseNotesItems(releases, firstNumber = 1) {
  if (releases.length === 0) return [];
  const anchors = new Map(releases.map(release => [release.version, anchorIndex(release)]));
  let next = firstNumber;
  const page = (release, parents, number) =>
    chapter(
      releaseLabel(release.version),
      `releases/${release.version}/index.md`,
      renderReleasePage(release, anchors),
      parents,
      number
    );

  const items = [
    { PartTitle: PART_TITLE },
    chapter(INDEX_TITLE, INDEX_PATH, renderIndexPage(releases), [], [next++])
  ];
  const series = new Map();
  for (const release of releases) {
    const minor = minorOf(release.version);
    if (!minor) {
      items.push(page(release, [], [next++]));
      continue;
    }
    if (!series.has(minor)) series.set(minor, []);
    series.get(minor).push(release);
  }
  for (const [minor, list] of series) {
    const name = `${minor}.x`;
    const number = next++;
    items.push(
      chapter(
        name,
        `releases/${minor}.md`,
        renderSeriesPage(minor, list),
        [],
        [number],
        list.map((release, index) => page(release, [name], [number, index + 1]))
      )
    );
  }
  return items;
}

/**
 * Insert the items before the part titled `beforePart`, or at the end when there is none.
 *
 * @param {object[]} items the book's top-level items
 * @param {object[]} added
 * @param {string} [beforePart]
 */
export function insertItems(items, added, beforePart) {
  const at = beforePart ? items.findIndex(item => item?.PartTitle === beforePart) : -1;
  if (at === -1) items.push(...added);
  else items.splice(at, 0, ...added);
}

/**
 * The highest top-level section number in the book, so the release notes do not reuse one.
 *
 * @param {object[]} items
 * @returns {number}
 */
export function lastNumber(items) {
  return items.reduce((max, item) => Math.max(max, item?.Chapter?.number?.[0] ?? 0), 0);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  if (process.argv[2] === 'supports') process.exit(0);
  let input = '';
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', chunk => {
    input += chunk;
  });
  process.stdin.on('end', () => {
    const [context, book] = JSON.parse(input);
    const config = context.config?.preprocessor?.['release-notes'] ?? {};
    const srcDir = join(context.root, context.config?.book?.src ?? '.');
    const items = book.items || book.sections;
    insertItems(
      items,
      buildReleaseNotesItems(readReleases(join(srcDir, 'releases')), lastNumber(items) + 1),
      config['before-part']
    );
    process.stdout.write(JSON.stringify(book));
  });
}
