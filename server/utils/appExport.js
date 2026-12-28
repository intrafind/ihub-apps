// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import configCache from '../configCache.js';
import { findByIdCaseInsensitive } from './resourceLookup.js';

/**
 * Whether people may export their chats with this app: an app can switch exports off for
 * itself (`features.export: false`). A chat without an app, or of one that is gone, has no
 * such rule.
 *
 * @param {string} [appId]
 * @returns {boolean}
 */
export function appAllowsExport(appId) {
  if (typeof appId !== 'string' || !appId) return true;
  const app = findByIdCaseInsensitive(configCache.getApps(true)?.data || [], appId);
  return app?.features?.export !== false;
}
