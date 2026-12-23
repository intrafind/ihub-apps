// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The admin card of a redaction app (#4436): ticking the AI search picks a
 * model so the app can be saved, and a model that may run outside the
 * organisation gets a warning (Q6).
 */
import '@testing-library/jest-dom';
import { fireEvent, render, screen } from '@testing-library/react';

jest.mock('react-i18next', () => {
  const english = require('../../../shared/i18n/en.json');
  const lookup = key => key.split('.').reduce((node, part) => node?.[part], english);
  const t = (key, options = {}) => {
    const found = lookup(key);
    const text = typeof found === 'string' ? found : key;
    return text.replace(/\{\{(\w+)\}\}/g, (_, name) => String(options?.[name] ?? ''));
  };
  const translation = { t, i18n: { language: 'en' } };
  return { useTranslation: () => translation };
});

const RedactionConfigSection =
  require('../../../client/src/features/admin/components/app-form/RedactionConfigSection').default;
const { t } = require('react-i18next').useTranslation();

const MODELS = [
  { id: 'local', name: { en: 'Local Llama' }, provider: 'local', url: 'http://vllm:8000/v1' },
  { id: 'gpt', name: { en: 'GPT' }, provider: 'openai' },
  { id: 'whisper', name: 'Whisper', modelType: 'transcription' }
];

function renderCard(redactionConfig) {
  const onChange = jest.fn();
  render(
    <RedactionConfigSection
      app={{ id: 'redact', type: 'redaction', redactionConfig }}
      onChange={onChange}
      availableModels={MODELS}
      t={t}
    />
  );
  return onChange;
}

describe('RedactionConfigSection', () => {
  it('picks the first chat model when the AI search is ticked', () => {
    const onChange = renderCard({ engines: ['patterns'] });
    fireEvent.click(screen.getByLabelText(/AI search/));
    expect(onChange).toHaveBeenCalledWith('redactionConfig', {
      engines: ['patterns', 'llm'],
      llmModel: 'local'
    });
  });

  it('offers chat models only, and warns for one that may run in the cloud', () => {
    renderCard({ engines: ['patterns', 'llm'], llmModel: 'gpt' });
    const select = screen.getByLabelText('Model of the AI search');
    expect([...select.options].map(option => option.textContent)).toEqual(['Local Llama', 'GPT']);
    expect(screen.getByTestId('redaction-cloud-warning')).toHaveTextContent(
      'GPT may run outside your organisation'
    );
  });

  it('shows no warning for a model on the own network', () => {
    renderCard({ engines: ['patterns', 'llm'], llmModel: 'local' });
    expect(screen.queryByTestId('redaction-cloud-warning')).not.toBeInTheDocument();
  });
});
