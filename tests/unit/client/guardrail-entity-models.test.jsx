// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Entity models on Admin → Models and the entity model of a guardrail
 * (#4434 slices 4 and 5).
 *
 * Pinned here: a new entity model starts from the catalogue with its
 * settings and licence; a saved model installs its files and says why an
 * install failed; the entity types map to kinds; the guardrail form offers
 * ready models only, marks one that is not ready, and keeps at least one
 * kind ticked.
 */
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import '@testing-library/jest-dom';
import { MemoryRouter } from 'react-router-dom';
import EntityModelSettings from '../../../client/src/features/admin/components/models/EntityModelSettings';
import GuardrailEntityFields from '../../../client/src/features/admin/components/guardrails/GuardrailEntityFields';
import { withoutDroppedParts } from '../../../client/src/features/admin/utils/modelPayload';
import {
  fetchEntityCatalogue,
  fetchEntityModelFiles,
  fetchEntityModels,
  installEntityModelFiles
} from '../../../client/src/api/entityModelsAdminApi';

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
jest.mock('../../../client/src/api/entityModelsAdminApi', () => ({
  ...jest.requireActual('../../../client/src/api/entityModelsAdminApi'),
  fetchEntityModels: jest.fn(),
  fetchEntityCatalogue: jest.fn(),
  fetchEntityModelFiles: jest.fn(),
  installEntityModelFiles: jest.fn(() => Promise.resolve())
}));
jest.mock('../../../client/src/api/adminApi', () => ({
  getAdminApiErrorMessage: error => error?.message || 'error'
}));

const flush = () =>
  act(async () => {
    for (let i = 0; i < 10; i++) await Promise.resolve();
  });

const settings = {
  source: 'https://huggingface.co/crp4222/privaite-pii-minilm',
  languages: ['de', 'en'],
  kinds: {
    PERSON: 'name',
    ADDRESS: 'address',
    ORGANIZATION: 'organisation',
    DATE_OF_BIRTH: 'dateOfBirth'
  },
  minScore: 0.5,
  licence: { model: 'BSD-3-Clause', trainingData: ['nvidia/Nemotron-PII (CC-BY-4.0)'] }
};

/** A ready model, as GET /admin/models lists it. */
const readyModel = {
  id: 'privaite-pii-minilm',
  modelId: 'privaite-pii-minilm',
  modelType: 'entities',
  provider: 'onnx',
  name: { en: 'PrivAiTe PII MiniLM (int8)' },
  description: { en: 'Finds names' },
  enabled: true,
  entities: { ...settings, catalogueId: 'privaite-pii-minilm' },
  entityFiles: { state: 'installed', bytes: 118_000_000 }
};

const catalogueItem = {
  id: 'privaite-pii-minilm',
  name: 'PrivAiTe PII MiniLM (int8)',
  description: { en: 'Finds names' },
  bytes: 135_000_000,
  licence: settings.licence,
  kinds: ['address', 'dateOfBirth', 'name', 'organisation'],
  languages: ['de', 'en'],
  model: {
    id: 'privaite-pii-minilm',
    modelId: 'privaite-pii-minilm',
    modelType: 'entities',
    provider: 'onnx',
    name: { en: 'PrivAiTe PII MiniLM (int8)', de: 'PrivAiTe PII MiniLM (int8)' },
    description: { en: 'Finds names', de: 'Findet Namen' },
    enabled: true,
    entities: { ...settings, catalogueId: 'privaite-pii-minilm' }
  }
};

beforeEach(() => {
  jest.clearAllMocks();
  fetchEntityCatalogue.mockResolvedValue([catalogueItem]);
});

const newModel = {
  id: '',
  modelType: 'entities',
  provider: 'onnx',
  name: { en: '' },
  description: { en: '' },
  entities: { kinds: {} }
};

describe('Entity model settings on the Models page', () => {
  it('starts a new model from the catalogue with its settings and licence', async () => {
    const onChange = jest.fn();
    const { rerender } = render(
      <EntityModelSettings model={newModel} onChange={onChange} isNewModel />
    );
    await flush();
    fireEvent.change(screen.getByLabelText('Model from the catalogue'), {
      target: { value: 'privaite-pii-minilm' }
    });
    const chosen = onChange.mock.calls.at(-1)[0];
    expect(chosen.id).toBe('privaite-pii-minilm');
    expect(chosen.name.en).toBe('PrivAiTe PII MiniLM (int8)');
    expect(chosen.entities.catalogueId).toBe('privaite-pii-minilm');
    expect(chosen.entities.kinds.PERSON).toBe('name');
    rerender(<EntityModelSettings model={chosen} onChange={onChange} isNewModel />);
    expect(screen.getByText(/Licence BSD-3-Clause, trained on 1 data sets/)).toBeInTheDocument();
    // The rows follow the chosen entry.
    expect(screen.getAllByLabelText('Entity type of the model').map(input => input.value)).toEqual([
      'PERSON',
      'ADDRESS',
      'ORGANIZATION',
      'DATE_OF_BIRTH'
    ]);
    // A new model has no files yet.
    expect(screen.getByText(/Save the model once/)).toBeInTheDocument();
  });

  it('maps an entity type of the model to a kind', async () => {
    const onChange = jest.fn();
    render(
      <EntityModelSettings
        model={{ ...newModel, id: 'own', provider: 'ner-service' }}
        onChange={onChange}
        isNewModel
      />
    );
    await flush();
    // An NER service has no catalogue and no files.
    expect(screen.queryByLabelText('Model from the catalogue')).not.toBeInTheDocument();
    fireEvent.click(screen.getByText('+ Add an entity type'));
    fireEvent.change(screen.getByLabelText('Entity type of the model'), {
      target: { value: 'PER' }
    });
    expect(onChange.mock.calls.at(-1)[0].entities.kinds).toEqual({ PER: 'name' });
  });

  it('offers a model that runs in iHub to browsers (#4437)', async () => {
    const onChange = jest.fn();
    const { rerender } = render(
      <EntityModelSettings model={readyModel} onChange={onChange} isNewModel={false} />
    );
    await flush();
    const box = screen.getByRole('checkbox', { name: 'Also offer it to browsers' });
    expect(box).not.toBeChecked();
    fireEvent.click(box);
    expect(onChange.mock.calls.at(-1)[0].entities.browser).toBe(true);
    // A service of its own is never sent to a browser.
    rerender(
      <EntityModelSettings
        model={{ ...readyModel, provider: 'ner-service' }}
        onChange={onChange}
        isNewModel={false}
      />
    );
    expect(screen.queryByTestId('entity-model-browser')).not.toBeInTheDocument();
  });

  it('installs the files of a saved model and shows the download', async () => {
    fetchEntityModelFiles.mockResolvedValue({
      state: 'missing',
      installable: true,
      totalBytes: 135_000_000,
      usedBy: []
    });
    render(<EntityModelSettings model={readyModel} onChange={() => {}} isNewModel={false} />);
    await flush();
    expect(screen.getByText(/Install downloads 135 MB/)).toBeInTheDocument();
    fetchEntityModelFiles.mockResolvedValue({
      state: 'installing',
      installable: true,
      progress: { bytes: 50, totalBytes: 100 },
      usedBy: []
    });
    fireEvent.click(screen.getByTestId('entity-model-install'));
    await flush();
    expect(installEntityModelFiles).toHaveBeenCalledWith('privaite-pii-minilm');
    expect(screen.getByRole('progressbar')).toHaveAttribute('value', '50');
  });

  it('says why an install failed and offers to try again', async () => {
    fetchEntityModelFiles.mockResolvedValue({
      state: 'failed',
      installable: true,
      error: 'CHECKSUM_MISMATCH',
      usedBy: ['people']
    });
    render(<EntityModelSettings model={readyModel} onChange={() => {}} isNewModel={false} />);
    await flush();
    const files = screen.getByTestId('entity-model-files');
    expect(within(files).getByText(/A file differs/)).toBeInTheDocument();
    expect(within(files).getByRole('button', { name: 'Try again' })).toBeInTheDocument();
    expect(within(files).getByText('Used by guardrails: people')).toBeInTheDocument();
  });

  it('tells where to place the files of a model from no catalogue', async () => {
    fetchEntityModelFiles.mockResolvedValue({ state: 'missing', installable: false, usedBy: [] });
    const placed = { ...readyModel, id: 'own-model', entities: { kinds: { PER: 'name' } } };
    render(<EntityModelSettings model={placed} onChange={() => {}} isNewModel={false} />);
    await flush();
    expect(screen.getByText(/contents\/data\/entity-models\/own-model\//)).toBeInTheDocument();
    expect(screen.queryByTestId('entity-model-install')).not.toBeInTheDocument();
  });
});

describe('Entity model of a guardrail', () => {
  it('offers installed models and marks one that is not installed', async () => {
    fetchEntityModels.mockResolvedValue([
      readyModel,
      { ...readyModel, id: 'not-yet', entityFiles: { state: 'missing' } },
      { ...readyModel, id: 'off', enabled: false }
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
    expect(screen.getByText(/This model is not ready/)).toBeInTheDocument();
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
    fetchEntityModels.mockResolvedValue([readyModel]);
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

describe('Saving an entity model', () => {
  it('drops the entity settings of a model switched back to chat', () => {
    const chat = { ...catalogueItem.model, modelType: 'chat', provider: 'openai' };
    expect(withoutDroppedParts(chat).entities).toBeUndefined();
  });
});
