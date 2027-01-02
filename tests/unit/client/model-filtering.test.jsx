import { describe, it, expect } from '@jest/globals';
import {
  filterModelsForApp,
  pickInitialModelForApp
} from '../../../client/src/utils/modelFiltering';

const models = [
  { id: 'plain', supportsTools: 'none' },
  { id: 'chooser', supportsTools: 'auto' },
  { id: 'forced', supportsTools: 'required' },
  { id: 'legacy' }
];

const ids = list => list.map(model => model.id);

describe('filterModelsForApp', () => {
  it('keeps every model for an app without tools', () => {
    expect(ids(filterModelsForApp(models, { id: 'chat' }))).toEqual([
      'plain',
      'chooser',
      'forced',
      'legacy'
    ]);
  });

  it('keeps models that can take tools, and only those, for an app that binds an integration', () => {
    // "none" is a non-empty string: a truthiness check would keep it.
    expect(ids(filterModelsForApp(models, { id: 'agent', integrations: { jira: {} } }))).toEqual([
      'chooser',
      'forced'
    ]);
    expect(ids(filterModelsForApp(models, { id: 'search', websearch: { enabled: true } }))).toEqual(
      ['chooser', 'forced']
    );
  });

  it('keeps models without tools when the web search allows them, never beside an integration', () => {
    const websearch = { enabled: true, allowModelsWithoutTools: true };
    expect(ids(filterModelsForApp(models, { id: 'chat', websearch }))).toEqual(ids(models));
    expect(
      ids(filterModelsForApp(models, { id: 'chat', websearch, integrations: { jira: {} } }))
    ).toEqual(['chooser', 'forced']);
  });

  it('matches a settings.model.filter value as is, or any entry of an array', () => {
    const app = filter => ({ id: 'a', settings: { model: { filter } } });

    expect(ids(filterModelsForApp(models, app({ supportsTools: 'required' })))).toEqual(['forced']);
    expect(ids(filterModelsForApp(models, app({ supportsTools: ['auto', 'required'] })))).toEqual([
      'chooser',
      'forced'
    ]);
  });
});

describe('transcription models', () => {
  const live = { id: 'gemini-live', modelType: 'transcription', default: true };
  const withLive = [...models, live];

  it('stay selectable in an app with tools: they never answer a prompt', () => {
    expect(filterModelsForApp(withLive, { integrations: { jira: {} } }).map(m => m.id)).toEqual([
      'chooser',
      'forced',
      'gemini-live'
    ]);
  });

  it('are still bound by allowedModels', () => {
    expect(filterModelsForApp(withLive, { allowedModels: ['plain'] }).map(m => m.id)).toEqual([
      'plain'
    ]);
  });

  it('are not where a chat opens, unless the app prefers one', () => {
    expect(pickInitialModelForApp(withLive, {})).toBe('plain');
    expect(pickInitialModelForApp(withLive, { preferredModel: 'gemini-live' })).toBe('gemini-live');
  });
});

describe('the router ("Automatisch")', () => {
  const router = {
    id: 'auto',
    router: true,
    supportsTools: 'auto',
    availability: { default: false, apps: { hr: true } }
  };
  const list = [router, { id: 'gpt', default: true }, { id: 'local' }];

  it('is offered only where its rollout mode lets it be chosen', () => {
    expect(ids(filterModelsForApp(list, { id: 'chat' }))).toEqual(['gpt', 'local']);
    expect(ids(filterModelsForApp(list, { id: 'hr' }))).toEqual(['auto', 'gpt', 'local']);
  });

  it('is never preselected, only as the app prefers it', () => {
    expect(pickInitialModelForApp(list, { id: 'hr' })).toBe('gpt');
    expect(pickInitialModelForApp(list, { id: 'hr', preferredModel: 'auto' })).toBe('auto');
    expect(
      pickInitialModelForApp([router, { id: 'local' }], { id: 'hr', preferredModel: 'local' })
    ).toBe('local');
  });

  it('an app that allows only the router offers only it', () => {
    expect(ids(filterModelsForApp(list, { id: 'hr', allowedModels: ['auto'] }))).toEqual(['auto']);
  });
});
