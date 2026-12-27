// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { saveBlobAs } from '../../utils/externalNavigation';
import { apiClient } from '../client';

/**
 * Download a file a workflow run made. The request carries the session, so it
 * also works where iHub is embedded in another application.
 *
 * @param {string} executionId
 * @param {string} artifactId
 * @param {string} name - What the file is saved as.
 * @returns {Promise<void>}
 */
export async function downloadRunFile(executionId, artifactId, name) {
  const { data } = await apiClient.get(
    `/workflows/executions/${encodeURIComponent(executionId)}/artifacts/${encodeURIComponent(artifactId)}`,
    { responseType: 'blob' }
  );
  saveBlobAs(data, name);
}
