// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Assemble a run from an app: model, messages, tools and options, the way a
 * chat turn of the app is prepared (`ChatService.prepareChatRequest`).
 *
 * The app's prompt template and the call's variables are put on the last user
 * message (`withAppPrompt`), where the prompt service reads them: a headless
 * caller builds its messages itself, without the browser that puts them there.
 *
 * @module services/run/assemble/fromApp
 */

import configCache from '../../../configCache.js';
import { findByIdCaseInsensitive } from '../../../utils/resourceLookup.js';
import { withAppPrompt } from '../../chat/ChatService.js';

/**
 * Prepare the run of an app.
 *
 * @param {Object} params
 * @param {{prepareChatRequest: Function}} params.chatService - prepares the request
 * @param {string} params.appId
 * @param {Array<Object>} params.messages - the conversation; the last entry is the user's message
 * @param {Object} [params.variables] - app variables for the prompt template
 * @param {string} [params.modelId] - a model override (checked against the app and the principal)
 * @param {string} params.language
 * @param {Object} params.principal - the identity the run acts as
 * @param {string} params.chatId
 * @returns {Promise<{ok: true, data: Object} | {ok: false, error: {code?: string, message: string}}>}
 */
export async function assembleFromApp({
  chatService,
  appId,
  messages,
  variables = {},
  modelId,
  language,
  principal,
  chatId
}) {
  const { data: knownApps = [] } = configCache.getApps();
  const app = findByIdCaseInsensitive(knownApps, appId);
  const prepared = await chatService.prepareChatRequest({
    appId,
    modelId,
    messages: withAppPrompt(messages, variables, app?.prompt || null),
    language,
    user: principal,
    chatId
  });
  if (!prepared.success) return { ok: false, error: prepared.error };
  return { ok: true, data: prepared.data };
}

export default assembleFromApp;
