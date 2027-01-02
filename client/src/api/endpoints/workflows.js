// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { apiClient } from '../client';
import { handleApiResponse } from '../utils/requestHandler';

/**
 * One workflow the caller may start, with its steps.
 *
 * @param {string} workflowId
 * @returns {Promise<Object>}
 */
export const fetchWorkflow = async workflowId =>
  handleApiResponse(
    () => apiClient.get(`/workflows/${encodeURIComponent(workflowId)}`),
    null,
    null,
    false
  );
