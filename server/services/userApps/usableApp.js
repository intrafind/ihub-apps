// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { canUserAccessResource } from '../../utils/authorization.js';
import { ServiceError } from '../../utils/ServiceError.js';
import { isStoreGrantedApp, isUnresolvedUserAppId, resolveAppForChat } from './resolveApp.js';

/**
 * An app, when the person may use it now: one of the installation or a personal one.
 *
 * @param {Object} user
 * @param {string} appId
 * @returns {Promise<Object>}
 * @throws {ServiceError} `NOT_FOUND`, the same for an unknown app and one that is not theirs.
 */
export async function usableAppFor(user, appId) {
  const found = appId ? await resolveAppForChat(appId, user) : null;
  const isAllowed =
    found?.app &&
    !isUnresolvedUserAppId(appId, found) &&
    (isStoreGrantedApp(found) || canUserAccessResource(user, 'apps', found.app.id));
  if (!isAllowed) throw new ServiceError('NOT_FOUND', 'App not found');
  return found.app;
}
