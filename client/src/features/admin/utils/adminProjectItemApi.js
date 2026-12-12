// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import {
  addAdminProjectItem,
  addAdminProjectItems,
  checkProjectPickerUrl,
  crawlProjectPickerUrl,
  fetchProjectPickerPages,
  getAdminApiErrorMessage,
  importAdminProjectItems,
  previewProjectPickerUrl,
  uploadAdminProjectItem
} from '../../../api/adminApi';

/**
 * What the shared "Add item" dialog calls for an admin project: the admin
 * item routes and the user picker endpoints. Admin projects get no cloud tab.
 * A ZIP archive goes to the admin import route, which unpacks it. The iFinder
 * browser adds through the admin batch route (E6) and keeps its selection
 * apart from the same project's user page (`selectionScope`).
 */
export const ADMIN_ITEM_API = {
  addItem: (...args) => addAdminProjectItem(...args),
  uploadItem: (...args) => uploadAdminProjectItem(...args),
  importItem: (projectId, upload) => importAdminProjectItems(projectId, upload),
  fetchPages: () => fetchProjectPickerPages(),
  addIFinderDocuments: (projectId, items, options) =>
    addAdminProjectItems(projectId, items, options),
  selectionScope: 'adminProject',
  // The profile choice of a saved search in the edit dialog: the admin's own
  // profiles (E1), as the browser lists them. Loaded when a saved search is
  // edited, so the editor does not pull in the user API client up front.
  fetchIFinderProfiles: async options => {
    const { fetchIFinderProfiles } = await import('../../../api/endpoints/ifinderBrowser');
    return fetchIFinderProfiles(options);
  },
  checkUrl: url => checkProjectPickerUrl(url),
  previewUrl: url => previewProjectPickerUrl(url),
  crawlUrl: (url, options) => crawlProjectPickerUrl(url, options),
  errorMessage: err => getAdminApiErrorMessage(err)
};
