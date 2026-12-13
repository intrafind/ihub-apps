// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps
import { execFileSync } from 'child_process';
import path from 'path';

/**
 * The release binaries are built on Windows as well as Linux and macOS. A
 * tracked file whose name Windows cannot create (a colon, `?`, a trailing dot,
 * a reserved device name like `CON`) makes `actions/checkout` fail on the
 * Windows runner with "invalid path", which cancels the whole release matrix
 * and leaves the release without any binaries. Pull requests only build on
 * Linux, so nothing else catches it before a release is cut.
 */

const repoRoot = path.resolve(__dirname, '../../..');

const INVALID_CHARS = /[<>:"|?*\\\x00-\x1f]/;
const RESERVED_NAMES = /^(con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])(\..*)?$/i;

function problemsWith(filePath) {
  return filePath.split('/').flatMap(segment => {
    const problems = [];
    if (INVALID_CHARS.test(segment)) problems.push('contains a character Windows forbids');
    if (/[ .]$/.test(segment)) problems.push('ends with a space or dot');
    if (RESERVED_NAMES.test(segment)) problems.push('is a reserved Windows device name');
    return problems.map(problem => `${filePath}: "${segment}" ${problem}`);
  });
}

function trackedFiles() {
  const output = execFileSync('git', ['ls-files', '-z'], { cwd: repoRoot, encoding: 'utf8' });
  return output.split('\0').filter(Boolean);
}

describe('tracked file names', () => {
  it('can all be checked out on Windows', () => {
    expect(trackedFiles().flatMap(problemsWith)).toEqual([]);
  });

  it('are unique when compared case-insensitively', () => {
    const seen = new Map();
    const clashes = [];
    for (const file of trackedFiles()) {
      const key = file.toLowerCase();
      if (seen.has(key)) clashes.push(`${seen.get(key)} <-> ${file}`);
      else seen.set(key, file);
    }
    expect(clashes).toEqual([]);
  });

  it('flags the names the Windows checkout rejects', () => {
    expect(problemsWith('concepts/a: b.md')).toHaveLength(1);
    expect(problemsWith('docs/aux.md')).toHaveLength(1);
    expect(problemsWith('docs/name.')).toHaveLength(1);
    expect(problemsWith('concepts/2026-08-25 RAGFlow — Comparison.md')).toEqual([]);
  });
});
