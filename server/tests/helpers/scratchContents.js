// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Points `CONTENTS_DIR` at a scratch directory of its own, so whatever a test
 * writes there (the audit log, above all) never lands in the repository's
 * `contents/`. The server reads the variable once, when its configuration
 * loads, so import this module first, before any server module:
 *
 * @example
 * import '../helpers/scratchContents.js';
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ihub-contents-')));
process.env.CONTENTS_DIR = path.join(root, 'contents');

process.on('exit', () => {
  try {
    fs.rmSync(root, { recursive: true, force: true });
  } catch {
    // A scratch directory left behind is the operating system's to clear.
  }
});
