#!/usr/bin/env node

// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * `npm run storage:copy-blobs`: copy the blobs on local disk into the configured blob backend (S3).
 *
 * An installation without this `scripts/` directory (the container image)
 * runs the same command as `node server/storage/commands/run.js copy-blobs`.
 */
import { runCommand } from '../server/storage/commands/run.js';

await runCommand('copy-blobs', process.argv.slice(2));
