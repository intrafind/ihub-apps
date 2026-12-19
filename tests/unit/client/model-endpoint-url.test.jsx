// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Switching a model's provider in the model editor moves the URL's endpoint
 * with the API (#3974): the Responses API posts to `…/responses`, the
 * Chat Completions providers to `…/chat/completions`.
 */
import { urlForProvider } from '../../../client/src/features/admin/utils/modelEndpointUrl';

describe('urlForProvider', () => {
  test('Chat Completions to Responses', () => {
    expect(urlForProvider('https://api.openai.com/v1/chat/completions', 'openai-responses')).toBe(
      'https://api.openai.com/v1/responses'
    );
  });

  test('Responses back to Chat Completions, for every provider that speaks it', () => {
    for (const provider of ['openai', 'local', 'mistral']) {
      expect(urlForProvider('https://host/v1/responses', provider)).toBe(
        'https://host/v1/chat/completions'
      );
    }
  });

  test('a trailing slash, a query and a fragment do not stop it, and the query stays', () => {
    expect(
      urlForProvider('https://host/v1/chat/completions/?api-version=1', 'openai-responses')
    ).toBe('https://host/v1/responses?api-version=1');
  });

  test('any other URL stays as it is', () => {
    expect(urlForProvider('https://host/v1/messages', 'openai-responses')).toBe(
      'https://host/v1/messages'
    );
    expect(urlForProvider('https://host/v1/chat/completions', 'openai')).toBe(
      'https://host/v1/chat/completions'
    );
    expect(urlForProvider('https://host/v1/responses', 'anthropic')).toBe(
      'https://host/v1/responses'
    );
    expect(urlForProvider('', 'openai-responses')).toBe('');
    expect(urlForProvider(undefined, 'openai-responses')).toBeUndefined();
  });
});
