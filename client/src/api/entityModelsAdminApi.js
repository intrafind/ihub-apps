// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { makeAdminApiCall } from './adminApi.js';

/**
 * Entity models on Admin → Models (`modelType: "entities"`,
 * `server/routes/admin/entityModels.js`): the catalogue a new model starts
 * from, the state of a model's files, and their install.
 */

const enc = encodeURIComponent;

/**
 * Whether an entity model can read a text now: enabled, and an NER service
 * or with its files installed.
 *
 * @param {Object} model - As `GET /admin/models` lists it
 * @returns {boolean}
 */
export function isEntityModelReady(model) {
  if (!model || model.modelType !== 'entities' || model.enabled === false) return false;
  return (
    model.provider === 'ner-service' ||
    model.provider === 'presidio' ||
    model.entityFiles?.state === 'installed'
  );
}

/**
 * The kinds an entity model finds: the values of its `entities.kinds`.
 *
 * @param {Object} model
 * @returns {string[]}
 */
export function entityModelKinds(model) {
  return [...new Set(Object.values(model?.entities?.kinds || {}))].sort((a, b) =>
    a.localeCompare(b)
  );
}

/**
 * The entity models of this installation, enabled or not, with the state of
 * their files (`entityFiles`).
 *
 * @returns {Promise<Object[]>}
 */
export async function fetchEntityModels() {
  const response = await makeAdminApiCall('/admin/models');
  const items = Array.isArray(response.data?.items) ? response.data.items : [];
  return items.filter(model => model.modelType === 'entities');
}

/** @returns {Promise<Object[]>} The models whose files iHub can install. */
export async function fetchEntityCatalogue() {
  const response = await makeAdminApiCall('/admin/entity-model-catalogue');
  return Array.isArray(response.data?.items) ? response.data.items : [];
}

/** @returns {Promise<Object>} Where the files of an entity model stand. */
export async function fetchEntityModelFiles(id) {
  const response = await makeAdminApiCall(`/admin/models/${enc(id)}/files`);
  return response.data;
}

/** Start downloading a model's files; follow them with {@link fetchEntityModelFiles}. */
export async function installEntityModelFiles(id) {
  await makeAdminApiCall(`/admin/models/${enc(id)}/_install`, { method: 'POST' });
}
