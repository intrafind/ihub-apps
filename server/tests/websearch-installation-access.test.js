#!/usr/bin/env node

// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Which web search a request gets, whichever way it asks for it, now that
 * every engine is its own installation of type `web-search`:
 *
 * - `app.websearch` offers native search on Google, OpenAI Responses and
 *   Anthropic models without any engine and without an integration grant,
 *   with the page reader next to it where the provider takes function tools;
 *   on other models it offers the search tool of the app's engine (`auto` or
 *   a named one) with the page reader, or nothing while no engine is available;
 * - the tools offered when a provider turns native search down follow the
 *   app's engine and the engine's grant.
 *
 * Run: node --test server/tests/websearch-installation-access.test.js
 */
import { describe, it, before, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';

import { getToolsForApp } from '../services/tools/appTools.js';
import {
  resolveAppNativeWebSearch,
  resolveNativeWebSearchFallbackTools,
  READ_URL_TOOL_ID
} from '../services/tools/webSearchResolver.js';
import {
  RESEARCHER,
  STAFF,
  engine,
  grantResearchOnly,
  setUpWebSearch,
  tearDownWebSearch,
  useWebSearch
} from './helpers/webSearchEngines.js';

const ids = list => list.map(t => t.id).sort();

before(setUpWebSearch);
after(tearDownWebSearch);

describe('an app with web search on', () => {
  const app = (websearch = {}, extra = {}) => ({
    id: 'web-chat',
    websearch: { enabled: true, enabledByDefault: true, provider: 'auto', ...websearch },
    ...extra
  });

  it('searches natively with no engine installed, and gets the page reader where it fits', async () => {
    useWebSearch({ installed: [] });
    for (const provider of ['google', 'openai-responses', 'anthropic']) {
      assert.equal(resolveAppNativeWebSearch(app(), provider, undefined)?.provider, provider);
    }
    for (const modelProvider of ['anthropic', 'openai-responses']) {
      const offered = await getToolsForApp(app(), 'en', { modelProvider, user: STAFF });
      assert.deepEqual(ids(offered), [READ_URL_TOOL_ID], modelProvider);
    }
    // Gemini drops function tools next to google_search: no reader there.
    const google = await getToolsForApp(app(), 'en', { modelProvider: 'google', user: STAFF });
    assert.deepEqual(ids(google), []);
  });

  it('searches natively without any integration grant', async () => {
    useWebSearch({ installed: [engine('staan')], groups: grantResearchOnly() });
    assert.equal(
      resolveAppNativeWebSearch(app(), 'anthropic', undefined, undefined)?.provider,
      'anthropic'
    );
    const offered = await getToolsForApp(app(), 'en', { modelProvider: 'anthropic', user: STAFF });
    assert.deepEqual(ids(offered), [READ_URL_TOOL_ID]);
  });

  it('gets nothing on a model without native search while no engine is installed', async () => {
    useWebSearch({ installed: [] });
    const offered = await getToolsForApp(app(), 'en', { modelProvider: 'mistral', user: STAFF });
    assert.deepEqual(ids(offered), []);
  });

  it('gets the auto engine with the page reader on a model without native search', async () => {
    useWebSearch({ installed: [engine('acme'), engine('staan')] });
    const offered = await getToolsForApp(app(), 'en', { modelProvider: 'mistral', user: STAFF });
    assert.deepEqual(ids(offered), [READ_URL_TOOL_ID, 'staanSearch']);
  });

  it('gets the engine instead of native search when the app turns native search off', async () => {
    useWebSearch({ installed: [engine('staan')] });
    const offered = await getToolsForApp(app({ useNativeSearch: false }), 'en', {
      modelProvider: 'anthropic',
      user: STAFF
    });
    assert.deepEqual(ids(offered), [READ_URL_TOOL_ID, 'staanSearch']);
  });

  it('with a named engine that is missing, gets no tool search but keeps native search', async () => {
    useWebSearch({ installed: [engine('staan')] });
    const named = app({ provider: 'brave' });
    const mistral = await getToolsForApp(named, 'en', { modelProvider: 'mistral', user: STAFF });
    assert.deepEqual(ids(mistral), []);
    assert.equal(resolveAppNativeWebSearch(named, 'anthropic', undefined)?.provider, 'anthropic');
    const anthropic = await getToolsForApp(named, 'en', {
      modelProvider: 'anthropic',
      user: STAFF
    });
    assert.deepEqual(ids(anthropic), [READ_URL_TOOL_ID]);
  });

  it('gets the engine only when the user’s groups grant it', async () => {
    useWebSearch({ installed: [engine('staan')], groups: grantResearchOnly('type:web-search') });
    const outside = await getToolsForApp(app(), 'en', { modelProvider: 'mistral', user: STAFF });
    assert.deepEqual(ids(outside), []);
    const inside = await getToolsForApp(app(), 'en', {
      modelProvider: 'mistral',
      user: RESEARCHER
    });
    assert.deepEqual(ids(inside), [READ_URL_TOOL_ID, 'staanSearch']);
  });

  it('applies its settings to the engine tool’s parameter defaults', async () => {
    useWebSearch({ installed: [engine('brave')] });
    const [search] = (
      await getToolsForApp(app({ maxResults: 50, contentMaxLength: 1000 }), 'en', {
        modelProvider: 'mistral',
        user: STAFF
      })
    ).filter(t => t.id === 'braveSearch');
    // Clamped to what Brave accepts.
    assert.equal(search.parameters.properties.maxResults.default, 20);
    assert.equal(search.parameters.properties.contentMaxLength.default, 1000);
    assert.equal(search._integration.instanceId, 'brave');
    assert.equal(search._integration.action, 'search');
  });

  it('gets a third-party engine’s search tool', async () => {
    useWebSearch({ installed: [engine('acme')] });
    const offered = await getToolsForApp(app(), 'en', { modelProvider: 'mistral', user: STAFF });
    assert.deepEqual(ids(offered), ['acme__search', READ_URL_TOOL_ID]);
    const search = offered.find(t => t.id === 'acme__search');
    assert.equal(search.parameters.properties.maxResults.default, 5);
  });

  it('gets nothing while the user turned web search off', async () => {
    useWebSearch({ installed: [engine('staan')] });
    const offered = await getToolsForApp(app(), 'en', {
      modelProvider: 'mistral',
      user: STAFF,
      websearchEnabled: false
    });
    assert.deepEqual(ids(offered), []);
    assert.equal(resolveAppNativeWebSearch(app(), 'anthropic', false), null);
  });
});

describe('a tool list on an app', () => {
  it('offers nothing: the engine tool comes with app.websearch only', async () => {
    useWebSearch({ installed: [engine('staan')] });
    const offered = await getToolsForApp({ id: 'a', tools: ['staanSearch', 'read_url'] }, 'en', {
      modelProvider: 'mistral',
      user: STAFF
    });
    assert.deepEqual(ids(offered), []);
  });
});

describe('the fallback tools when a provider turns native search down', () => {
  const directive = { provider: 'anthropic', fallback: 'auto' };

  beforeEach(() => useWebSearch({ installed: [engine('brave'), engine('staan')] }));

  it('are the app’s engine with the page reader', async () => {
    const app = { id: 'web-chat', websearch: { enabled: true, provider: 'staan' } };
    const offered = await resolveNativeWebSearchFallbackTools(directive, {
      app,
      language: 'en',
      user: STAFF
    });
    assert.deepEqual(ids(offered), [READ_URL_TOOL_ID, 'staanSearch']);
  });

  it('are the first engine the user may use without an app', async () => {
    const offered = await resolveNativeWebSearchFallbackTools(directive, {
      language: 'en',
      user: STAFF
    });
    assert.deepEqual(ids(offered), ['braveSearch', READ_URL_TOOL_ID]);
  });

  it('are nothing when the engine is not granted, or none is installed', async () => {
    useWebSearch({
      installed: [engine('brave'), engine('staan')],
      groups: grantResearchOnly('staan')
    });
    const app = { id: 'web-chat', websearch: { enabled: true, provider: 'brave' } };
    assert.deepEqual(
      await resolveNativeWebSearchFallbackTools(directive, {
        app,
        language: 'en',
        user: RESEARCHER
      }),
      []
    );
    useWebSearch({ installed: [] });
    assert.deepEqual(
      await resolveNativeWebSearchFallbackTools(directive, { language: 'en', user: STAFF }),
      []
    );
  });
});
