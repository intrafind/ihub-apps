// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The token estimate panel names where its budget comes from: the default
 * model (40 % of its context window) when that bound is the lower one, the
 * platform limit (`loadAllMaxTokens`) when an admin set one below it (also
 * without a default model), or the 50,000-token fallback without a model with
 * a known context window. The "context window of about X" line stays.
 */
import { render, screen } from '@testing-library/react';
import '@testing-library/jest-dom';

jest.mock('react-i18next', () => {
  const { enT } = require('./helpers/i18nMock');
  const translation = { t: enT, i18n: { language: 'en' } };
  return { useTranslation: () => translation };
});
// Icon pulls in runtimeBasePath (import.meta), which jest cannot load.
jest.mock('../../../client/src/shared/components/Icon', () => ({
  __esModule: true,
  default: () => null
}));

const ProjectEstimatePanel =
  require('../../../client/src/features/projects/components/ProjectEstimatePanel').default;
const {
  budgetTextOf
} = require('../../../client/src/features/projects/components/ProjectEstimatePanel');
const { enT } = require('./helpers/i18nMock');

const BASE = {
  projectId: 'prj_1',
  tokens: 10752,
  recommendation: 'prompt',
  reason: 'comfortable',
  minContextWindow: 26880,
  unmeasured: 0,
  items: []
};

describe('ProjectEstimatePanel: where the budget comes from', () => {
  test('Given the default model bounds the budget, then the panel names the model', () => {
    render(
      <ProjectEstimatePanel
        estimate={{
          ...BASE,
          budgetTokens: 51200,
          share: 10752 / 51200,
          budgetModel: {
            id: 'gpt-5',
            name: { en: 'GPT-5', de: 'GPT-5 (de)' },
            contextWindow: 128000
          },
          budgetLimitedBy: 'model'
        }}
      />
    );
    const panel = screen.getByTestId('project-estimate');
    expect(panel).toHaveTextContent(
      '21 % of the 51.2K tokens GPT-5 (the default model) loads in full'
    );
    expect(panel).not.toHaveTextContent('platform limit');
    expect(panel).toHaveTextContent('A model needs a context window of about 26.9K tokens');
  });

  test('Given the platform limit bounds the budget, then the panel says so, with or without a default model', () => {
    const { rerender } = render(
      <ProjectEstimatePanel
        estimate={{
          ...BASE,
          budgetTokens: 50000,
          share: 10752 / 50000,
          budgetModel: { id: 'big', name: { en: 'Big' }, contextWindow: 1000000 },
          budgetLimitedBy: 'platform'
        }}
      />
    );
    const text = '22 % of the 50.0K tokens a prompt may load in full (platform limit)';
    expect(screen.getByTestId('project-estimate')).toHaveTextContent(text);
    expect(screen.getByTestId('project-estimate')).not.toHaveTextContent('Big');
    rerender(
      <ProjectEstimatePanel
        estimate={{
          ...BASE,
          budgetTokens: 50000,
          share: 10752 / 50000,
          budgetModel: null,
          budgetLimitedBy: 'platform'
        }}
      />
    );
    expect(screen.getByTestId('project-estimate')).toHaveTextContent(text);
    expect(screen.getByTestId('project-estimate')).toHaveTextContent(
      'A model needs a context window of about 26.9K tokens'
    );
  });

  test('Given no model with a known context window and no platform limit, then the panel says the budget is assumed', () => {
    render(
      <ProjectEstimatePanel
        estimate={{
          ...BASE,
          budgetTokens: 50000,
          share: 10752 / 50000,
          budgetModel: null,
          budgetLimitedBy: 'fallback'
        }}
      />
    );
    const panel = screen.getByTestId('project-estimate');
    expect(panel).toHaveTextContent(
      '22 % of the 50.0K tokens assumed for a prompt (no model with a known context window)'
    );
    expect(panel).not.toHaveTextContent('platform limit');
    expect(panel).not.toHaveTextContent('the default model');
  });

  test('Given a model name in another language or no name, then its localized name or id is used', () => {
    const estimate = {
      share: 0.5,
      budgetTokens: 4000,
      budgetModel: { id: 'local-llm', name: { en: 'Local', de: 'Lokal' }, contextWindow: 10000 },
      budgetLimitedBy: 'model'
    };
    expect(budgetTextOf(enT, estimate, 'de')).toBe(
      '50 % of the 4.0K tokens Lokal (the default model) loads in full'
    );
    expect(
      budgetTextOf(
        enT,
        { ...estimate, budgetModel: { id: 'local-llm', contextWindow: 10000 } },
        'en'
      )
    ).toBe('50 % of the 4.0K tokens local-llm (the default model) loads in full');
  });
});
