// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The installations of `com.intrafind/outlook-mail`: the Entra app
 * registration, whether people's own mailboxes may be read, the shared
 * mailboxes the admin listed, whether iHub may write (categories, drafts) and
 * whether it may read people's own calendars.
 * Every user signs in with their own Microsoft account; the tokens live in the
 * token store under the service `outlookmail`, one file per installation.
 *
 * Kept free of service imports, so the service, the connector and the
 * connection providers can all read it without an import cycle.
 *
 * @module services/integrations/outlookMailConfig
 */
import configCache from '../../configCache.js';
import { buildPublicBaseUrl, getForwardedHost } from '../../utils/publicBaseUrl.js';

export const OUTLOOK_MAIL_DEFINITION_ID = 'com.intrafind/outlook-mail';
/** The token store service the users' connections are filed under. */
export const OUTLOOK_MAIL_TOKEN_SERVICE = 'outlookmail';
/** The one callback of every integration (`routes/integrations/oauthCallback.js`). */
export const OUTLOOK_MAIL_CALLBACK_PATH = '/api/integrations/oauth/callback';

/** The name of the signed-in person's own mailbox in the `mailbox` argument. */
export const OWN_MAILBOX = 'me';

/** The Graph permission to read the person's own calendar; iHub never writes to it. */
export const CALENDAR_SCOPE = 'Calendars.Read';

/** An SMTP address as a shared mailbox is named by; it becomes one URL path segment. */
const MAILBOX_ADDRESS = /^[^\s@/?#\\]+@[^\s@/?#\\]+\.[^\s@/?#\\]+$/;

function text(value) {
  return typeof value === 'string' ? value.trim() : '';
}

/**
 * The listed shared mailboxes: trimmed, in lower case, without repeats and
 * without entries that are no address.
 *
 * @param {unknown} value
 * @returns {string[]}
 */
export function sharedMailboxesOf(value) {
  const entries = Array.isArray(value) ? value : [];
  return [...new Set(entries.map(e => text(e).toLowerCase()).filter(e => MAILBOX_ADDRESS.test(e)))];
}

/**
 * The entries of the shared mailbox list that are no address, for the
 * installation test.
 *
 * @param {unknown} value
 * @returns {string[]}
 */
export function invalidMailboxesOf(value) {
  const entries = Array.isArray(value) ? value : [];
  return entries.map(text).filter(e => e && !MAILBOX_ADDRESS.test(e.toLowerCase()));
}

/**
 * @typedef {Object} OutlookMailConfig
 * @property {string} id - The installation id
 * @property {boolean} enabled
 * @property {string} tenantId
 * @property {string} clientId
 * @property {string} clientSecretRef
 * @property {string} redirectUri
 * @property {boolean} ownMailbox - People may use their own mailbox
 * @property {string[]} sharedMailboxes - Addresses iHub may open for people who have access
 * @property {boolean} write - Categories and drafts are offered
 * @property {boolean} calendar - People may have their own calendar read
 */

/**
 * @param {object|null} instance
 * @param {object} [values] - Unsaved values (the installation test); the instance's by default
 * @returns {OutlookMailConfig|null}
 */
export function outlookMailConfigFromInstance(instance, values = instance?.values || {}) {
  if (!instance) return null;
  return {
    id: instance.id,
    enabled: instance.enabled !== false,
    tenantId: text(values.tenantId),
    clientId: text(values.clientId),
    clientSecretRef: text(values.clientSecretRef),
    redirectUri: text(values.redirectUri),
    ownMailbox: values.ownMailbox !== false,
    sharedMailboxes: sharedMailboxesOf(values.sharedMailboxes),
    write: values.write !== false,
    calendar: values.calendar === true
  };
}

/** The installation with this id when it is an Outlook mail one, or null. */
export function getOutlookMailInstallation(installationId) {
  if (!installationId) return null;
  try {
    const installed = configCache.getIntegrations?.()?.data?.installed || [];
    return (
      installed.find(
        entry => entry?.id === installationId && entry.definition === OUTLOOK_MAIL_DEFINITION_ID
      ) || null
    );
  } catch {
    return null;
  }
}

/** Whether a user can sign in: tenant, client id and a secret reference are set. */
export function isOutlookMailConfigured(cfg) {
  return Boolean(cfg?.enabled && cfg.tenantId && cfg.clientId && cfg.clientSecretRef);
}

/** The mailboxes the installation offers, the default one first. */
export function mailboxesOf(cfg) {
  return [...(cfg.ownMailbox ? [OWN_MAILBOX] : []), ...cfg.sharedMailboxes];
}

/**
 * The Graph permission for mail this installation needs. The `.Shared`
 * variant covers the person's own mail and shared mail; none of them allows
 * sending (`Mail.Send` is never asked for).
 *
 * @param {OutlookMailConfig} cfg
 * @returns {string}
 *
 * @example
 * mailScopeOf({ write: true, sharedMailboxes: [] }); // 'Mail.ReadWrite'
 */
export function mailScopeOf(cfg) {
  return `Mail.${cfg.write ? 'ReadWrite' : 'Read'}${cfg.sharedMailboxes.length > 0 ? '.Shared' : ''}`;
}

/** Everything a sign-in asks Microsoft for. */
export function outlookMailScopes(cfg) {
  return [
    'User.Read',
    'offline_access',
    mailScopeOf(cfg),
    ...(cfg.calendar ? [CALENDAR_SCOPE] : [])
  ];
}

/**
 * The redirect URI of one sign-in: the configured one, or derived from the
 * request as the browser sees it (proxy headers, base path).
 *
 * @param {import('express').Request|null|undefined} req
 * @param {{ redirectUri: string }} cfg
 * @returns {string}
 * @throws {Error} when nothing is configured and the request names no host
 */
export function resolveOutlookMailRedirectUri(req, cfg) {
  if (cfg.redirectUri) return cfg.redirectUri;
  if (!req || !getForwardedHost(req)) {
    throw new Error(
      'No redirect URI configured for Outlook mail and none can be derived from the request (no host)'
    );
  }
  return `${buildPublicBaseUrl(req)}${OUTLOOK_MAIL_CALLBACK_PATH}`;
}
