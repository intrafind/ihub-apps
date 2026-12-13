// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { apiClient } from '../../../api/client';

/** @type {import('../../admin/components/docs/docsSource').DocsSource} Help: the user pages, for everyone who may use iHub. */
export const HELP_DOCS_SOURCE = {
  routeBase: '/help',
  assetBase: 'help',
  homePage: 'user-guide.md',
  scrollerId: 'help-content',
  adminLinks: false,
  expandSections: true,
  loadToc: () => apiClient.get('/help/toc'),
  loadPage: path => apiClient.get(`/help/pages/${encodeURIComponent(path)}`),
  search: query => apiClient.get('/help/search', { params: { q: query } })
};
