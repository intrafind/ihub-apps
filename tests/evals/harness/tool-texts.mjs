// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Lets a test iHub start with other tool descriptions. iHub reads its own tools in place from
 * `server/defaults/tools/`, which the harness must not change: `start-ihub.mjs` loads this
 * file before the server (`node --import`), and a read of that folder gets the file of the
 * same name in `HARNESS_TOOLS_DIR`. Nothing of it is part of iHub.
 */

import fs from 'node:fs';
import path from 'node:path';
import { syncBuiltinESMExports } from 'node:module';
import { fileURLToPath } from 'node:url';

const shipped = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../../server/defaults/tools'
);
const own = process.env.HARNESS_TOOLS_DIR;
const read = fs.readFileSync;

if (own) {
  fs.readFileSync = (file, ...options) => {
    const isShipped = typeof file === 'string' && path.dirname(path.resolve(file)) === shipped;
    return read(isShipped ? path.join(own, path.basename(file)) : file, ...options);
  };
  syncBuiltinESMExports();
}
