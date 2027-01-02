// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * This worker's runner of imports and comparisons.
 *
 * @module services/switchOver/jobs
 */
import { JobRunner } from './JobRunner.js';
import { importRecovery } from './importer.js';

export const switchOverJobs = new JobRunner(importRecovery);
