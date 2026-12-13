// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * "Copy an existing app" on the personal "New app" page: which apps a person
 * can copy into an app of their own, and what of such an app the copy takes.
 *
 * The apps come from the user API (`GET /api/apps`, the company apps the
 * person may use, and `GET /api/apps?scope=personal`, the personal apps they
 * own or that are shared with them). An app is offered only when a personal
 * app can become it and the person can read its content:
 *
 * - a company app that is a chat app and switched on (a link app or a
 *   website shown inside iHub has no personal form), and that is not
 *   connected to the iAssistant (a copy would lose the connection and answer
 *   without the documents the original searches);
 * - a personal app the person may use, sent with its instructions: a reduced
 *   body (switched off, shares suspended), an app retired for the person and
 *   an open offer are left out.
 *
 * The copy takes only the content keys a personal app may hold
 * (`pickUserAppContent`); the source's ID, owner, members, sharing,
 * publishing state and every company-only setting stay behind. What the
 * installation does not allow in an app of this person is removed on create
 * (`limitToAllowed` of `userAppSource.js`), and the server decides. Both are
 * named to the person on the copy screen: {@link featuresNotCopied} lists what
 * no personal app can hold, `capabilitiesLeftOut` what this person may not use.
 *
 * Pure: no React, no request.
 *
 * Design: concepts/app-builder-rework-2026-11/02-personal-apps.md, section 11.3.
 *
 * @module features/apps/builder/userAppCopy
 */

import { isUserAppId, pickUserAppContent } from '../../../../../shared/userAppContent.js';

/**
 * The settings of a company app that no personal app can hold, by the code
 * the copy screen names them with (`userApps.create.leftOut.<code>`). Only
 * what a person could notice is named: an ID, the category or the order of
 * the source is not something its copy is missing.
 */
const NOT_COPIED_FEATURES = Object.freeze([
  ['outputSchema', ['outputSchema']],
  ['responseRenderer', ['customResponseRenderer', 'rendererConfig']],
  ['workflows', ['workflows']],
  ['imageGeneration', ['imageGeneration']],
  ['thinking', ['thinking']],
  ['documentTemplate', ['documentTemplate', 'allowUserTemplateUploads']],
  ['modelSettings', ['settings']],
  ['style', ['preferredStyle']],
  ['usageGuide', ['usageGuide']]
]);

/**
 * The `code` of the error a copy rejects with when the app cannot become a
 * personal app. `useCopySource` (`features/admin/components/app-create/`)
 * reads the same value; it is written out here so this module stays free of
 * React, and a test keeps the two equal.
 */
export const APP_NOT_COPYABLE = 'APP_NOT_COPYABLE';

const isPlainObject = value => Boolean(value) && typeof value === 'object' && !Array.isArray(value);

/**
 * Whether an app of the user API is a personal app (and not a company app).
 *
 * @param {object} app
 * @returns {boolean}
 */
export function isPersonalApp(app) {
  return app?.ownership === 'user' || isUserAppId(app?.id);
}

/**
 * Whether an app is connected to the iAssistant: it carries `iassistant`
 * settings or binds the integration `iassistant`.
 *
 * @param {object} app
 * @returns {boolean}
 */
export function usesIAssistant(app) {
  if (isPlainObject(app?.iassistant)) return true;
  const integrations = app?.integrations;
  if (Array.isArray(integrations)) {
    return integrations.some(
      entry => entry === 'iassistant' || (isPlainObject(entry) && entry.id === 'iassistant')
    );
  }
  return isPlainObject(integrations) && Object.hasOwn(integrations, 'iassistant');
}

/**
 * Whether a person can copy an app into an app of their own.
 *
 * @param {object|null|undefined} app - An app as `GET /api/apps` or
 *   `GET /api/apps/{appId}` answers it.
 * @returns {boolean}
 *
 * @example
 * isCopyableAsUserApp({ id: 'faq', type: 'chat', enabled: true }); // → true
 * isCopyableAsUserApp({ id: 'intranet', type: 'redirect' }); // → false
 * isCopyableAsUserApp({ id: 'ask', type: 'chat', iassistant: {} }); // → false (iAssistant)
 * isCopyableAsUserApp({ id: 'uap_…', ownership: 'user', name: { en: 'X' } }); // → false (reduced)
 */
export function isCopyableAsUserApp(app) {
  if (!isPlainObject(app) || typeof app.id !== 'string' || app.id === '') return false;
  if (isPersonalApp(app)) {
    // Only the full body carries the instructions; the reduced one has none to copy.
    return (
      isPlainObject(app.system) &&
      app.state !== 'retired' &&
      !app.disabled &&
      app.permissions?.canUse === true
    );
  }
  return (app.type ?? 'chat') === 'chat' && app.enabled !== false && !usesIAssistant(app);
}

/**
 * The apps of the copy dialog: the company apps first, then the personal
 * ones, each once, and only those {@link isCopyableAsUserApp} accepts.
 *
 * @param {object[]|null|undefined} companyApps - `GET /api/apps`.
 * @param {object[]|null|undefined} personalApps - `GET /api/apps?scope=personal`.
 * @returns {object[]}
 */
export function copyableApps(companyApps, personalApps) {
  const seen = new Set();
  const result = [];
  for (const app of [
    ...(Array.isArray(companyApps) ? companyApps : []),
    ...(Array.isArray(personalApps) ? personalApps : [])
  ]) {
    if (!isCopyableAsUserApp(app) || seen.has(app.id)) continue;
    seen.add(app.id);
    result.push(app);
  }
  return result;
}

/**
 * What a copy starts from: the content a personal app may hold, plus the
 * source's ID (the create screens name the copied app by it; it is never
 * sent). Every language of the texts is kept; `capabilities` is the personal
 * form of what the app uses for this person.
 *
 * @param {object} app - A copyable app as `GET /api/apps/{appId}` answers it.
 * @returns {object} A new object.
 *
 * @example
 * copySourceOf({ id: 'faq', category: 'hr', name: { en: 'FAQ' }, system: { en: '…' },
 *   websearch: { enabled: true }, allowedModels: ['a'] });
 * // → { id: 'faq', name: { en: 'FAQ' }, system: { en: '…' },
 * //     capabilities: { upload: false, webSearch: true, skills: false, integrations: [] } }
 */
export function copySourceOf(app) {
  const notCopied = featuresNotCopied(app);
  return {
    id: app.id,
    ...pickUserAppContent(app),
    ...(notCopied.length > 0 ? { notCopied } : {})
  };
}

/** Whether a setting of the source has a value a person would miss. */
function isSet(value) {
  if (value === undefined || value === null || value === false || value === '') return false;
  if (Array.isArray(value)) return value.length > 0;
  if (isPlainObject(value)) {
    if (value.enabled === false) return false;
    return Object.keys(value).length > 0;
  }
  return true;
}

/** The IDs of the systems an app config binds, whatever form `integrations` has. */
function integrationIdsOf(integrations) {
  if (Array.isArray(integrations)) {
    return integrations
      .map(entry => (typeof entry === 'string' ? entry : entry?.id))
      .filter(id => typeof id === 'string' && id !== '');
  }
  return isPlainObject(integrations) ? Object.keys(integrations) : [];
}

/**
 * What of `app` no personal app can hold, so a copy is without it: the
 * company-only settings it uses, and each connected system a personal app
 * cannot bind (`pickUserAppContent` leaves such a binding out, for example
 * one that names no action or iHub's own installation).
 *
 * @param {object} app - The source as `GET /api/apps/{appId}` answers it.
 * @returns {Array<{ code: string, id?: string }>} In a stable order; empty
 *   when the copy takes everything a person would notice.
 *
 * @example
 * featuresNotCopied({ outputSchema: { type: 'object' }, integrations: [{ id: 'ihub', actions: ['x'] }] });
 * // → [{ code: 'outputSchema' }, { code: 'integration', id: 'ihub' }]
 */
export function featuresNotCopied(app) {
  if (!isPlainObject(app)) return [];
  const result = NOT_COPIED_FEATURES.filter(([, keys]) => keys.some(key => isSet(app[key]))).map(
    ([code]) => ({ code })
  );
  const kept = new Set(
    (pickUserAppContent(app).capabilities?.integrations || []).map(binding => binding.id)
  );
  for (const id of new Set(integrationIdsOf(app.integrations))) {
    if (!kept.has(id)) result.push({ code: 'integration', id });
  }
  return result;
}

/**
 * The error a copy rejects with for an app a personal app cannot become.
 *
 * @param {string} appId
 * @returns {Error} With `code` {@link APP_NOT_COPYABLE}.
 */
export function notCopyableError(appId) {
  const error = new Error(`The app "${appId}" cannot be copied into a personal app`);
  error.code = APP_NOT_COPYABLE;
  return error;
}
