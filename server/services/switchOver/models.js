// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Whether a model somebody chose can answer for an app. The chat replaces one
 * that cannot without a word, so a switch-over refuses it beforehand.
 *
 * @module services/switchOver/models
 */
import configCache from '../../configCache.js';
import { filterModelsForApp } from '../chat/RequestBuilder.js';

export const knownModel = id =>
  (configCache.getModels()?.data || []).find(model => model.id === id);

/** By the rules of the chat: chat models only, tools, `allowedModels`, a fixed model. */
export function modelFitsApp(model, app) {
  if (app.disallowModelSelection === true && model.id !== app.preferredModel) return false;
  return filterModelsForApp([model], app).length > 0;
}
