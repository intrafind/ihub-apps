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
 * A chat turn of an app ({@link assembleTurn}: a person's chat, a scheduled
 * run, an app turn of the inference API) comes with the request its caller
 * built from what the person sent: its messages carry the template, and its
 * scopes were resolved for the chat. It is prepared as it is, for the run's
 * principal.
 *
 * @module services/run/assemble/fromApp
 */

import configCache from '../../../configCache.js';
import { findByIdCaseInsensitive } from '../../../utils/resourceLookup.js';
import { withAppPrompt } from '../../chat/appPrompt.js';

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
 * @param {boolean} [params.includeUnpublished] - also an app that is not published, when the
 *   principal may try it out (`configCache.getAppForRequest`: a content admin)
 * @param {boolean} [params.promptTemplate=true] - put the last message into the app's prompt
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
  chatId,
  includeUnpublished = false,
  promptTemplate = true
}) {
  const { data: knownApps = [] } = configCache.getApps();
  const app = includeUnpublished
    ? configCache.getAppForRequest(appId, principal)
    : findByIdCaseInsensitive(knownApps, appId);
  const prepared = await chatService.prepareChatRequest({
    appId,
    modelId,
    messages: withAppPrompt(messages, variables, (promptTemplate && app?.prompt) || null),
    language,
    user: principal,
    chatId,
    ...(includeUnpublished ? { resolvedApp: app } : {})
  });
  if (!prepared.success) return { ok: false, error: prepared.error };
  return { ok: true, data: prepared.data };
}

/**
 * Prepare a chat turn of an app for the principal of its run: the request
 * the caller built (`prepareChatRequest` options without `user`), prepared as
 * the run's principal. The principal's flags are the run context's
 * (`RunContext.js`): a scheduled run's request is built for the owner without
 * admin rights and with `scheduledRun`, so the tools it is offered are the
 * ones that principal may use.
 *
 * @param {Object} params
 * @param {{prepareChatRequest: Function}} params.chatService
 * @param {Object} params.request - the options of `prepareChatRequest`; a `user` in it is
 *   replaced by `principal`
 * @param {Object} params.principal - the identity the run acts as (the run context's)
 * @returns {Promise<{success: boolean, data?: Object, error?: Object}>} what
 *   `prepareChatRequest` returns
 */
export async function assembleTurn({ chatService, request, principal }) {
  return chatService.prepareChatRequest({ ...request, user: principal });
}

export default assembleFromApp;
