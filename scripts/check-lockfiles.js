#!/usr/bin/env node

// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Checks that each package-lock.json describes the package.json next to it.
 *
 * `npm ci` accepts a lockfile whose own version is old or that lists an optional dependency
 * twice, but `npm install` rewrites it, so everybody who runs `npm run install:all` gets a changed
 * file. This compares the lockfile's entry for the package itself with package.json. It needs no
 * network and no installed dependencies. Whether the locked packages fit the declared ranges is
 * checked by `npm ci`.
 *
 * Usage: node scripts/check-lockfiles.js [packageDir ...]
 *        (default: . client server nextcloud-app)
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DEFAULT_PACKAGE_DIRS = ['.', 'client', 'server', 'nextcloud-app'];
const MAP_FIELDS = [
  'dependencies',
  'devDependencies',
  'optionalDependencies',
  'peerDependencies',
  'engines'
];

/**
 * Lists the differences between a package.json and its package-lock.json.
 *
 * @returns {string[]} one readable line per difference
 */
export function findLockfileProblems(manifest, lock) {
  const entry = lock.packages?.[''] ?? {};
  const problems = [];
  const report = (label, locked, declared) => {
    if (locked !== declared) {
      problems.push(
        `${label}: lockfile has ${locked ?? 'nothing'}, package.json has ${declared ?? 'nothing'}`
      );
    }
  };

  report('version', lock.version, manifest.version);
  report('version of the "" entry', entry.version, manifest.version);

  for (const field of MAP_FIELDS) {
    const declared = { ...manifest[field] };
    // npm lists a package that is in both only as optional
    if (field === 'dependencies') {
      for (const name of Object.keys(manifest.optionalDependencies ?? {})) delete declared[name];
    }
    const locked = entry[field] ?? {};
    for (const name of new Set([...Object.keys(declared), ...Object.keys(locked)])) {
      report(`${field} ${name}`, locked[name], declared[name]);
    }
  }
  return problems;
}

/** Returns the report to print, or null when every lockfile is up to date. */
export function checkLockfiles(packageDirs, root = ROOT) {
  const readJson = file => JSON.parse(fs.readFileSync(path.resolve(root, file), 'utf8'));
  const sections = [];
  for (const dir of packageDirs) {
    const lockfile = path.posix.join(dir, 'package-lock.json');
    const problems = findLockfileProblems(
      readJson(path.join(dir, 'package.json')),
      readJson(lockfile)
    );
    if (problems.length > 0) {
      sections.push(`${lockfile}:\n${problems.map(p => `  - ${p}`).join('\n')}`);
    }
  }
  if (sections.length === 0) return null;
  return [
    'These lockfiles do not match package.json:',
    '',
    ...sections,
    '',
    'Run "npm install --package-lock-only" in each folder listed and commit package-lock.json.'
  ].join('\n');
}

function main() {
  const dirs = process.argv.slice(2);
  const report = checkLockfiles(dirs.length > 0 ? dirs : DEFAULT_PACKAGE_DIRS);
  if (report) {
    console.error(`\n${report}\n`);
    process.exitCode = 1;
  } else {
    console.log('All lockfiles match package.json.');
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
