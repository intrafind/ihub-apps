// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { isElementEmbed } from './elementEmbed';

/**
 * The `localStorage` key of the sign-in token that is sent next to the session
 * cookie. In `<ihub-app>` the storage belongs to the host page, which may keep a
 * token of its own under `authToken`: it must never reach the iHub server or be
 * removed. The auth gate (auth-gate.js) has a copy of this rule.
 *
 * @returns {string}
 */
export const authTokenKey = () => (isElementEmbed() ? 'ihub.authToken' : 'authToken');
