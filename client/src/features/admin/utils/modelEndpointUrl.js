// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The endpoint a model's URL names must match its provider's API: the
 * Responses API (`openai-responses`) posts to `…/responses`, the providers that
 * speak Chat Completions to `…/chat/completions`. Switching the provider in the
 * model editor moves the URL with it, so the server does not send a Responses
 * body to the Chat Completions endpoint (or the other way round).
 *
 * @module features/admin/utils/modelEndpointUrl
 */

const CHAT_COMPLETIONS = '/chat/completions';
const RESPONSES = '/responses';

/** Providers whose adapter posts to `…/chat/completions`. */
const CHAT_COMPLETIONS_PROVIDERS = new Set(['openai', 'local', 'mistral']);
const RESPONSES_PROVIDERS = new Set(['openai-responses']);

/** Splits off a query string or fragment, which stays as it is. */
function splitSuffix(url) {
  const index = url.search(/[?#]/);
  return index >= 0 ? [url.slice(0, index), url.slice(index)] : [url, ''];
}

/**
 * The URL a model gets when its provider changes to `nextProvider`. Only the
 * endpoint at the end of the path changes, and only between Chat Completions
 * and Responses; any other URL (a gateway path, another provider's endpoint, an
 * empty field) is returned unchanged.
 *
 * @param {string|undefined} url - The model's URL.
 * @param {string} nextProvider - The provider (API type) the model switches to.
 * @returns {string|undefined}
 * @example
 * urlForProvider('https://api.openai.com/v1/chat/completions', 'openai-responses')
 * // => 'https://api.openai.com/v1/responses'
 */
export function urlForProvider(url, nextProvider) {
  if (typeof url !== 'string' || url === '') return url;
  const [path, suffix] = splitSuffix(url);
  const trimmed = path.replace(/\/+$/, '');
  if (RESPONSES_PROVIDERS.has(nextProvider) && trimmed.endsWith(CHAT_COMPLETIONS)) {
    return `${trimmed.slice(0, -CHAT_COMPLETIONS.length)}${RESPONSES}${suffix}`;
  }
  if (
    CHAT_COMPLETIONS_PROVIDERS.has(nextProvider) &&
    trimmed.endsWith(RESPONSES) &&
    !trimmed.endsWith(CHAT_COMPLETIONS)
  ) {
    return `${trimmed.slice(0, -RESPONSES.length)}${CHAT_COMPLETIONS}${suffix}`;
  }
  return url;
}
