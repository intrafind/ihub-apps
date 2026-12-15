// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The ids of the workflows iHub ships in `server/defaults/workflows/`: what
 * the legacy inventory calls a shipped workflow, as opposed to one built on
 * the installation or installed from a marketplace.
 *
 * @module services/workflow/shippedWorkflows
 */

import { promises as fs } from 'node:fs';
import path from 'node:path';
import { getRootDir } from '../../pathUtils.js';
import logger from '../../utils/logger.js';

/** The directory of the shipped workflows. */
export function shippedWorkflowsDir() {
  return path.join(getRootDir(), 'server', 'defaults', 'workflows');
}

let cached = null;

/**
 * The ids of the shipped workflows, read once per process (the directory is
 * part of the release). A file that cannot be read is left out; a missing
 * directory gives an empty list.
 *
 * @param {Object} [options]
 * @param {string} [options.dir] - Another directory (tests); not cached.
 * @returns {Promise<string[]>}
 */
export async function readShippedWorkflowIds({ dir } = {}) {
  if (!dir && cached) return cached;
  const directory = dir || shippedWorkflowsDir();
  let names = [];
  try {
    names = (await fs.readdir(directory)).filter(name => name.endsWith('.json'));
  } catch (error) {
    logger.debug('No shipped workflows directory', {
      component: 'ShippedWorkflows',
      error: error.message
    });
  }
  const ids = [];
  for (const name of names) {
    try {
      const data = JSON.parse(await fs.readFile(path.join(directory, name), 'utf8'));
      ids.push(typeof data?.id === 'string' && data.id ? data.id : name.slice(0, -'.json'.length));
    } catch {
      // A shipped file that does not parse is a release defect the shipped
      // workflow tests catch; here it is simply not counted.
    }
  }
  ids.sort((a, b) => a.localeCompare(b));
  if (!dir) cached = ids;
  return ids;
}
