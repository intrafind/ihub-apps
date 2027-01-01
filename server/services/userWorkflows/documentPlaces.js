// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Where a Find documents step can search on this installation. The editor and
 * the drafter only offer a place that is set up: a step that searches anywhere
 * else would fail in its first run.
 *
 * @module services/userWorkflows/documentPlaces
 */
import configCache from '../../configCache.js';
import { isIFinderConfigured } from '../integrations/ifinderConfig.js';
import { isProjectsConfigured } from '../projects/projectSettings.js';

/**
 * @returns {{ifinder: boolean, project: boolean}}
 */
export function documentPlaces() {
  return {
    ifinder: isIFinderConfigured(),
    project: isProjectsConfigured(configCache.getFeatures() || {})
  };
}
