#!/usr/bin/env node

// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Which areas of the repository a pull request changes, so that the pull request
 * workflows skip the jobs that cannot be affected (.github/workflows/changed-areas.yml).
 *
 * A concept or a documentation page does not need the accessibility scan, the
 * browser suites or the server tests; a client change does not need the
 * cross-user authorization attack on the API. Each job asks for one area and is
 * skipped when the pull request does not touch it. A skipped job counts as passed
 * for a required status check.
 *
 * The rules err towards running: a path that no rule names counts for every area
 * (`all`), and so do the paths that every job depends on (the root package files,
 * tests/, scripts/, .github/). When the classification fails, the jobs run.
 *
 * Areas:
 *   client  client/ or shared/
 *   server  server/, shared/ or docker/
 *   ui      what changes a rendered page: client/, shared/, server/defaults/
 *   app     client or server: the jobs that start the whole app in a browser
 *   docs    docs/
 *   build   client, server, docs or browser-extension/: what the production build packs
 *   code    client or server: the full unit and server test suite (otherwise only
 *           the jest suite runs, which holds the checks of docs/ and of file names)
 *   ifinder the iFinder project browser and what it adds to: its client, projects,
 *           the iFinder integration, and what the real-server suite starts
 *           (IFINDER_BROWSER_PATHS); its harness under tests/ counts as `all`
 *
 * Usage (stdin: one changed file per line; a rename as `new<TAB>old`):
 *   gh api "repos/$REPO/pulls/$PR/files?per_page=100" --paginate \
 *     --jq '.[] | [.filename, .previous_filename // ""] | @tsv' \
 *     | node scripts/ci-changed-areas.js
 *
 * Writes `<area>=true|false` lines to $GITHUB_OUTPUT (stdout without it) and a table
 * to $GITHUB_STEP_SUMMARY when that is set.
 */

import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

export const AREAS = Object.freeze([
  'client',
  'server',
  'ui',
  'app',
  'docs',
  'build',
  'code',
  'ifinder'
]);

/**
 * GitHub lists at most 3000 files of a pull request. A list that long may be cut
 * off, so it counts for every area.
 */
export const MAX_LISTED_FILES = 3000;

/** Text that no build, test or running app reads. */
const TEXT_PREFIXES = ['concepts/', '.claude/', '.agents/', 'teams/', 'LICENSES/'];
const TEXT_FILES = new Set([
  '.coderabbit.yaml',
  '.deepsource.toml',
  '.mcp.json',
  '.sonarcloud.properties',
  'opencode.json',
  'skills-lock.json',
  'REUSE.toml'
]);

/**
 * What the real-server iFinder browser suite (`npm run test:e2e:ifinder`) runs
 * through, besides the paths that count for every area: the browser and the
 * project pages it adds from, the projects service and routes, the iFinder
 * integration (routes, services, token, grant, origin check, its definition,
 * and `httpConfig.js`, through which the server reaches iFinder), the server's
 * startup, defaults and migrations it seeds its contents with, the stand-in it
 * talks to, and the client's base path and build. Matched by prefix, without
 * regard to case (`iFinderService.js` and `ifinderConfig.js` alike).
 */
export const IFINDER_BROWSER_PATHS = Object.freeze([
  'client/src/features/ifinder-browser/',
  'client/src/features/projects/',
  'client/src/features/admin/pages/AdminProject',
  'client/src/utils/runtimeBasePath.js',
  'client/index.html',
  'client/package',
  'client/vite.config',
  'server/routes/integrations/ifinder',
  'server/routes/project',
  'server/routes/admin/projects',
  'server/services/projects/',
  'server/services/integrations/ifinder',
  'server/services/integrations/integrationAccess.js',
  'server/utils/ifinder',
  'server/utils/httpConfig.js',
  'server/defaults/integration-definitions/com.intrafind__ifinder/',
  'server/middleware/requestOrigin.js',
  'server/validators/ifinderBrowserSchema.js',
  'server/validators/projectSchema.js',
  'server/startup/',
  'server/defaults/config/',
  'server/migrations/',
  'server/tests/golden/surfaces/ifinderStandIn.js',
  'server/tests/helpers/ifinder',
  'shared/i18n/'
]);

/**
 * Whether a path is one the real-server iFinder browser suite runs through.
 *
 * @param {string} file - Relative to the repository root, with forward slashes.
 * @returns {boolean}
 */
export function isIFinderBrowserPath(file) {
  const lower = file.toLowerCase();
  return IFINDER_BROWSER_PATHS.some(prefix => lower.startsWith(prefix.toLowerCase()));
}

/**
 * The raw areas of one path, before they are combined. First match wins.
 *
 * @param {string} file - Relative to the repository root, with forward slashes.
 * @returns {string[]} Raw areas: client, server, ui, docs, build or all. Empty for text.
 */
export function rawAreas(file) {
  if (file.startsWith('docs/')) return ['docs'];
  if (file.startsWith('client/')) return ['client'];
  if (file.startsWith('shared/')) return ['client', 'server'];
  // Default apps, models, UI texts and pages: what a fresh install shows.
  if (file.startsWith('server/defaults/')) return ['server', 'ui'];
  if (file.startsWith('server/')) return ['server'];
  if (file.startsWith('docker/')) return ['server'];
  if (file.startsWith('browser-extension/')) return ['build'];
  // Built and tested by build-nextcloud-plugin.yml.
  if (file.startsWith('nextcloud-app/')) return [];
  if (TEXT_PREFIXES.some(prefix => file.startsWith(prefix))) return [];
  if (TEXT_FILES.has(file)) return [];
  // Markdown outside the code directories (README.md, CLAUDE.md, .github/**/*.md, ...).
  // The ones inside client/, server/ and shared/ were matched above.
  if (file.toLowerCase().endsWith('.md')) return [];
  return ['all'];
}

/**
 * The areas a set of changed paths touches.
 *
 * @param {string[]} files - Changed paths, a renamed file with its old and its new path.
 * @param {{ truncated?: boolean }} [options] - `truncated`: the list may be incomplete.
 * @returns {Record<string, boolean>} One entry per name in AREAS.
 */
export function classify(files, { truncated = false } = {}) {
  const raw = new Set(truncated ? ['all'] : []);
  for (const file of files) {
    if (!file) continue;
    for (const area of rawAreas(file)) raw.add(area);
    if (isIFinderBrowserPath(file)) raw.add('ifinder');
  }
  const all = raw.has('all');
  const client = all || raw.has('client');
  const server = all || raw.has('server');
  const ui = all || client || raw.has('ui');
  const docs = all || raw.has('docs');
  return {
    client,
    server,
    ui,
    app: client || server,
    docs,
    build: client || server || docs || raw.has('build'),
    code: client || server,
    ifinder: all || raw.has('ifinder')
  };
}

/**
 * The paths of the `gh api .../pulls/N/files` lines: `new` or `new<TAB>old`.
 *
 * @param {string} text
 * @returns {{ files: string[], count: number }} count: the number of listed files.
 */
export function parseFileList(text) {
  const lines = text.split('\n').filter(line => line.trim() !== '');
  const files = lines.flatMap(line => line.split('\t').filter(Boolean));
  return { files, count: lines.length };
}

function summary(areas, count) {
  const rows = AREAS.map(area => `| ${area} | ${areas[area] ? 'yes' : 'no, jobs skipped'} |`);
  return [
    `### Changed areas (${count} file${count === 1 ? '' : 's'})`,
    '',
    '| Area | Changed |',
    '| --- | --- |',
    ...rows,
    '',
    'Rules: `scripts/ci-changed-areas.js`.',
    ''
  ].join('\n');
}

function main() {
  const { files, count } = parseFileList(fs.readFileSync(0, 'utf8'));
  const areas = classify(files, { truncated: count >= MAX_LISTED_FILES });
  const output = AREAS.map(area => `${area}=${areas[area]}`).join('\n') + '\n';
  if (process.env.GITHUB_OUTPUT) fs.appendFileSync(process.env.GITHUB_OUTPUT, output);
  else process.stdout.write(output);
  if (process.env.GITHUB_STEP_SUMMARY) {
    fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, summary(areas, count));
  }
  console.log(AREAS.map(area => `${area}: ${areas[area]}`).join(', '));
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
