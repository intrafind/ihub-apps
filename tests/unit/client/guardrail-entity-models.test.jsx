// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Admin → Guardrails → Entity models and the entity model of a guardrail
 * (#4434 slices 4 and 5).
 *
 * Pinned here: the page lists the catalogue model with its licence and
 * installs it; a model a guardrail uses cannot be removed; a failed install
 * says why; the guardrail form offers installed models only, marks a model
 * that is not installed, and keeps at least one kind ticked.
 */
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import '@testing-library/jest-dom';
import { MemoryRouter } from 'react-router-dom';
import AdminGuardrailEntityModelsPage from '../../../client/src/features/admin/pages/AdminGuardrailEntityModelsPage';
import GuardrailEntityFields from '../../../client/src/features/admin/components/guardrails/GuardrailEntityFields';
import { fetchEntityModels, installEntityModel } from '../../../client/src/api/guardrailsAdminApi';

jest.mock('react-i18next', () => {
  const interpolate = (text, values = {}) =>
    String(text).replace(/{{(\w+)}}/g, (_, name) => String(values[name] ?? ''));
  return {
    useTranslation: () => ({
      t: (key, fallback, values) =>
        typeof fallback === 'string'
          ? interpolate(fallback, values)
          : interpolate(fallback?.defaultValue || key, fallback),
      i18n: { language: 'en' }
    })
  };
});
jest.mock('../../../client/src/shared/components/Icon', () => ({
  __esModule: true,
  default: () => null
}));
jest.mock('../../../client/src/api/guardrailsAdminApi', () => ({
  fetchEntityModels: jest.fn(),
  installEntityModel: jest.fn(() => Promise.resolve()),
  removeEntityModel: jest.fn(() => Promise.resolve())
}));
jest.mock('../../../client/src/api/adminApi', () => ({
  getAdminApiErrorMessage: error => error?.message || 'error'
}));

const flush = () =>
  act(async () => {
    for (let i = 0; i < 10; i++) await Promise.resolve();
  });

const catalogueModel = {
  id: 'privaite-pii-minilm',
  name: 'PrivAiTe PII MiniLM (int8)',
  source: 'https://huggingface.co/crp4222/privaite-pii-minilm',
  languages: ['de', 'en'],
  kinds: ['address', 'dateOfBirth', 'name', 'organisation'],
  licence: { model: 'BSD-3-Clause', trainingData: ['nvidia/Nemotron-PII (CC-BY-4.0)'] },
  usedBy: [],
  origin: 'catalogue',
  state: 'available',
  bytes: 135_000_000
};

beforeEach(() => jest.clearAllMocks());

describe('Entity models page', () => {
  it('shows the licence and installs a catalogue model', async () => {
    fetchEntityModels.mockResolvedValue([catalogueModel]);
    render(
      <MemoryRouter>
        <AdminGuardrailEntityModelsPage />
      </MemoryRouter>
    );
    await flush();
    const card = screen.getByTestId('entity-model-privaite-pii-minilm');
    expect(within(card).getByText(/Licence: BSD-3-Clause/)).toBeInTheDocument();
    expect(within(card).getByText('Not installed')).toBeInTheDocument();
    fetchEntityModels.mockResolvedValue([
      { ...catalogueModel, state: 'installing', progress: { bytes: 50, totalBytes: 100 } }
    ]);
    fireEvent.click(within(card).getByRole('button', { name: /Install/ }));
    await flush();
    expect(installEntityModel).toHaveBeenCalledWith('privaite-pii-minilm');
    expect(screen.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '50');
  });

  it('keeps a model guardrails use and says why an install failed', async () => {
    fetchEntityModels.mockResolvedValue([
      { ...catalogueModel, state: 'installed', usedBy: ['people'] },
      {
        ...catalogueModel,
        id: 'other',
        name: 'Other',
        state: 'failed',
        error: 'CHECKSUM_MISMATCH'
      }
    ]);
    render(
      <MemoryRouter>
        <AdminGuardrailEntityModelsPage />
      </MemoryRouter>
    );
    await flush();
    const used = screen.getByTestId('entity-model-privaite-pii-minilm');
    expect(within(used).getByRole('button', { name: /Remove/ })).toBeDisabled();
    expect(within(used).getByRole('link', { name: 'people' })).toHaveAttribute(
      'href',
      '/admin/guardrails/people'
    );
    const failed = screen.getByTestId('entity-model-other');
    expect(within(failed).getByText(/A file differs/)).toBeInTheDocument();
    expect(within(failed).getByRole('button', { name: /Try again/ })).toBeInTheDocument();
  });
});

describe('Entity model of a guardrail', () => {
  it('offers installed models and marks one that is not installed', async () => {
    fetchEntityModels.mockResolvedValue([
      { ...catalogueModel, state: 'installed' },
      { ...catalogueModel, id: 'not-yet', name: 'Not yet', state: 'available' }
    ]);
    const onChange = jest.fn();
    const { rerender } = render(
      <MemoryRouter>
        <GuardrailEntityFields
          detector={{ type: 'entities', model: '' }}
          onChange={onChange}
          onRemove={() => {}}
        />
      </MemoryRouter>
    );
    await flush();
    const select = screen.getByLabelText('Model');
    expect(
      within(select)
        .getAllByRole('option')
        .map(option => option.value)
    ).toEqual(['', 'privaite-pii-minilm']);
    rerender(
      <MemoryRouter>
        <GuardrailEntityFields
          detector={{ type: 'entities', model: 'gone' }}
          onChange={onChange}
          onRemove={() => {}}
        />
      </MemoryRouter>
    );
    expect(screen.getByLabelText('Model')).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByText(/This model is not installed/)).toBeInTheDocument();
  });

  it('keeps the chosen model when the list cannot be loaded', async () => {
    fetchEntityModels.mockRejectedValue(new Error('offline'));
    render(
      <MemoryRouter>
        <GuardrailEntityFields
          detector={{ type: 'entities', model: 'privaite-pii-minilm' }}
          onChange={() => {}}
          onRemove={() => {}}
        />
      </MemoryRouter>
    );
    await flush();
    expect(screen.getByLabelText('Model')).toHaveValue('privaite-pii-minilm');
    expect(screen.getByLabelText('Model')).not.toHaveAttribute('aria-invalid');
    expect(screen.getByText(/could not be loaded/)).toBeInTheDocument();
  });

  it('turns all kinds into a list when one is unticked, and keeps the last one', async () => {
    fetchEntityModels.mockResolvedValue([{ ...catalogueModel, state: 'installed' }]);
    const onChange = jest.fn();
    const { rerender } = render(
      <MemoryRouter>
        <GuardrailEntityFields
          detector={{ type: 'entities', model: 'privaite-pii-minilm' }}
          onChange={onChange}
          onRemove={() => {}}
        />
      </MemoryRouter>
    );
    await flush();
    fireEvent.click(screen.getByLabelText('organisation'));
    expect(onChange).toHaveBeenCalledWith({ kinds: ['name', 'address', 'dateOfBirth'] });
    rerender(
      <MemoryRouter>
        <GuardrailEntityFields
          detector={{ type: 'entities', model: 'privaite-pii-minilm', kinds: ['name'] }}
          onChange={onChange}
          onRemove={() => {}}
        />
      </MemoryRouter>
    );
    expect(screen.getByLabelText('name')).toBeDisabled();
  });
});
