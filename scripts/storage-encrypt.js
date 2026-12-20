#!/usr/bin/env node

// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * `npm run storage:encrypt`: encrypt the stored files that were stored before storage encryption was switched on.
 *
 * An installation without this `scripts/` directory (the container image)
 * runs the same command as `node server/storage/commands/run.js encrypt`.
 */
import { runCommand } from '../server/storage/commands/run.js';

await runCommand('encrypt', process.argv.slice(2));
