// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { apiClient } from '../client';
import { handleApiResponse } from '../utils/requestHandler';

/**
 * Where the iFinder search page loads the iFinder web UI from:
 * `{ url, scriptUrl, configUrl }`. Not cached: the admin can change it.
 */
export const fetchIFinderSearchUi = async () =>
  handleApiResponse(() => apiClient.get('/integrations/ifinder/search-ui'), null, null, false);

/** A token the iFinder web UI signs in with: `{ token, expiresAt, expiresIn }`. */
export const createIFinderSearchToken = async () =>
  handleApiResponse(
    () => apiClient.post('/integrations/ifinder/search-ui/_token'),
    null,
    null,
    false
  );
