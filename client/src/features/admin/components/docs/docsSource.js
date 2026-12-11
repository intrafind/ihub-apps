// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { createContext, use } from 'react';
import { makeAdminApiCall } from '../../../../api/adminApi';
import { apiClient } from '../../../../api/client';

/**
 * Where a documentation viewer gets its pages and where its pages live in the app. The same
 * viewer components serve Admin → Documentation (every page, admins only) and Help (the user
 * pages, everyone): the source is the only difference.
 *
 * @typedef {object} DocsSource
 * @property {string} routeBase the client route of the viewer (`/admin/docs`, `/help`)
 * @property {string} assetBase the API path the pages' images load from (without `/api/`)
 * @property {string} homePage the page the viewer opens on
 * @property {string} scrollerId the id of the element the viewer scrolls
 * @property {boolean} adminLinks whether links to release notes and admin pages are shown
 * @property {boolean} [expandSections] whether every section of the contents starts open
 * @property {() => Promise<{ data: object }>} loadToc
 * @property {(path: string) => Promise<{ data: object }>} loadPage
 * @property {(query: string) => Promise<{ data: object }>} search
 */

/** @type {DocsSource} Admin → Documentation. */
export const ADMIN_DOCS_SOURCE = {
  routeBase: '/admin/docs',
  assetBase: 'admin/docs',
  homePage: 'README.md',
  scrollerId: 'admin-main-content',
  adminLinks: true,
  loadToc: () => makeAdminApiCall('/admin/docs/toc', { method: 'GET' }),
  loadPage: path =>
    makeAdminApiCall(`/admin/docs/page?path=${encodeURIComponent(path)}`, { method: 'GET' }),
  search: query =>
    makeAdminApiCall(`/admin/docs/search?q=${encodeURIComponent(query)}`, { method: 'GET' })
};

/** @type {DocsSource} Help: the user pages, for everyone who may use iHub. */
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

export const DocsSourceContext = createContext(ADMIN_DOCS_SOURCE);

/** The documentation source of the viewer around the caller (Admin → Documentation by default). */
export function useDocsSource() {
  return use(DocsSourceContext);
}
