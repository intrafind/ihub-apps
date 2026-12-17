#!/usr/bin/env node

// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * `npm run storage:check`: check the configured blob storage without the server.
 *
 * An installation without this `scripts/` directory (the container image)
 * runs the same command as `node server/storage/commands/run.js check`.
 */
import { runCommand } from '../server/storage/commands/run.js';

await runCommand('check', process.argv.slice(2));
