import { render, screen, fireEvent, act, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom';

/**
 * "Import from URL" with a new provider: the provider can be created without
 * picking a model — for an endpoint that lists none, or to import its models
 * later. An existing provider still needs at least one model to import.
 */

jest.mock('react-i18next', () =>
  require('./helpers/i18nMock').resolvingRefs({
    useTranslation: () => ({
      t: (key, fallback, options) => {
        const text = typeof fallback === 'string' ? fallback : key;
        return Object.entries(options || {}).reduce(
          (out, [name, value]) => out.replace(`{{${name}}}`, value),
          text
        );
      },
      i18n: { language: 'en' }
    })
  })
);

jest.mock('../../../client/src/shared/components/Icon', () => ({
  __esModule: true,
  default: () => null
}));

const mockMakeAdminApiCall = jest.fn();
jest.mock('../../../client/src/api/adminApi', () => ({
  makeAdminApiCall: (...args) => mockMakeAdminApiCall(...args),
  getAdminApiErrorMessage: err => err?.message || 'failed'
}));

const ModelImportDialog =
  require('../../../client/src/features/admin/components/ModelImportDialog').default;

const LLM_HUB = {
  id: 'llmhub',
  name: 'LLM Hub',
  category: 'llm',
  apiType: 'openai',
  baseUrl: 'https://hub.example/v1'
};

function mockApi({ providers = [], models = [] } = {}) {
  mockMakeAdminApiCall.mockImplementation(async (path, options = {}) => {
    if (path === '/admin/providers' && !options.method) return { data: { items: providers } };
    if (path === '/admin/models/_discover') {
      return {
        data: {
          apiType: 'openai',
          baseUrl: 'https://hub.example/v1',
          modelsUrl: 'https://hub.example/v1/models',
          models
        }
      };
    }
    return { data: {} };
  });
}

const calls = (path, method) =>
  mockMakeAdminApiCall.mock.calls.filter(
    ([p, options]) => p === path && (options?.method || 'GET') === method
  );

async function renderDialog(props = {}) {
  const onImported = jest.fn();
  await act(async () => {
    render(
      <ModelImportDialog
        onClose={() => {}}
        onImported={onImported}
        existingModelIds={[]}
        {...props}
      />
    );
  });
  return onImported;
}

async function loadModelsForNewProvider() {
  fireEvent.change(screen.getByLabelText(/^Name/), { target: { value: 'LLM Hub' } });
  fireEvent.change(screen.getByLabelText(/^Endpoint URL/), {
    target: { value: 'https://hub.example/v1' }
  });
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: /Load models/ }));
  });
}

beforeEach(() => {
  mockMakeAdminApiCall.mockReset();
});

test('a new provider is created without models when none is picked', async () => {
  mockApi({ models: [{ id: 'gpt-x', name: 'GPT X', type: 'chat' }] });
  const onImported = await renderDialog();
  await loadModelsForNewProvider();

  expect(screen.getByText(/or create the provider without models/)).toBeInTheDocument();
  const create = screen.getByRole('button', { name: 'Create provider without models' });
  expect(create).toBeEnabled();
  await act(async () => {
    fireEvent.click(create);
  });

  const [[, createProvider]] = calls('/admin/providers', 'POST');
  expect(createProvider.body).toMatchObject({
    id: 'llm-hub',
    name: 'LLM Hub',
    apiType: 'openai',
    baseUrl: 'https://hub.example/v1'
  });
  expect(calls('/admin/models', 'POST')).toHaveLength(0);
  expect(
    screen.getByText('The provider "LLM Hub" was created without models.')
  ).toBeInTheDocument();
  expect(onImported).toHaveBeenCalled();
});

test('an endpoint that lists no models still lets the new provider be created', async () => {
  mockApi({ models: [] });
  await renderDialog();
  await loadModelsForNewProvider();

  expect(screen.getByText('The endpoint lists no models.')).toBeInTheDocument();
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Create provider without models' }));
  });
  expect(calls('/admin/providers', 'POST')).toHaveLength(1);
});

test('picking a model imports it into the new provider, as before', async () => {
  mockApi({ models: [{ id: 'gpt-x', name: 'GPT X', type: 'chat' }] });
  await renderDialog();
  await loadModelsForNewProvider();

  fireEvent.click(screen.getByRole('checkbox', { name: 'GPT X' }));
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Import 1 models' }));
  });
  expect(calls('/admin/providers', 'POST')).toHaveLength(1);
  const [[, createModel]] = calls('/admin/models', 'POST');
  expect(createModel.body).toMatchObject({ providerId: 'llm-hub' });
});

test('an existing provider still needs a model to import', async () => {
  mockApi({ providers: [LLM_HUB], models: [{ id: 'gpt-x', name: 'GPT X', type: 'chat' }] });
  await renderDialog({ initialProviderId: 'llmhub' });
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: /Load models/ }));
  });

  expect(screen.queryByText(/or create the provider without models/)).not.toBeInTheDocument();
  expect(
    screen.queryByRole('button', { name: 'Create provider without models' })
  ).not.toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Import 0 models' })).toBeDisabled();
});

test('a key entered for an existing provider without one is saved on it at import', async () => {
  const openRouter = {
    id: 'openrouter',
    name: 'OpenRouter',
    category: 'llm',
    apiType: 'openai',
    baseUrl: 'https://openrouter.ai/api/v1',
    apiKeySet: false
  };
  mockApi({ providers: [openRouter], models: [{ id: 'gpt-x', name: 'GPT X', type: 'chat' }] });
  await renderDialog({ initialProviderId: 'openrouter' });

  expect(screen.getByText(/OPENROUTER_API_KEY/)).toBeInTheDocument();
  fireEvent.change(screen.getByLabelText('API key'), { target: { value: ' sk-or-1 ' } });
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: /Load models/ }));
  });
  const [[, discover]] = calls('/admin/models/_discover', 'POST');
  expect(discover.body).toMatchObject({ providerId: 'openrouter', apiKey: ' sk-or-1 ' });

  fireEvent.click(screen.getByRole('checkbox', { name: 'GPT X' }));
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Import 1 models' }));
  });
  const [[, saveKey]] = calls('/admin/providers/openrouter', 'PUT');
  expect(saveKey.body).toEqual({
    id: 'openrouter',
    name: 'OpenRouter',
    category: 'llm',
    apiType: 'openai',
    baseUrl: 'https://openrouter.ai/api/v1',
    apiKey: 'sk-or-1'
  });
  const [[, createModel]] = calls('/admin/models', 'POST');
  expect(createModel.body).toMatchObject({ providerId: 'openrouter' });
});

test('no key field for a provider that already holds a key', async () => {
  mockApi({ providers: [{ ...LLM_HUB, apiKeySet: true }] });
  await renderDialog({ initialProviderId: 'llmhub' });
  expect(screen.queryByLabelText('API key')).not.toBeInTheDocument();
  expect(screen.getByText('The API key stored on this provider is used.')).toBeInTheDocument();
});

test('speech models are imported for their backend; one iHub cannot run cannot be picked', async () => {
  const google = {
    id: 'google',
    name: 'Google',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
    apiKeySet: true
  };
  const liveUrl =
    'wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent';
  mockApi({
    providers: [google],
    models: [
      {
        id: 'gemini-3.5-transcribe-live',
        name: 'Gemini 3.5 Transcribe Live',
        type: 'transcription',
        modelType: 'transcription',
        backend: 'google-live',
        url: liveUrl
      },
      { id: 'speaker-x', name: 'Speaker X', type: 'tts', unsupported: true, url: 'https://g/x' }
    ]
  });
  await renderDialog({ initialProviderId: 'google' });
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: /Load models/ }));
  });

  expect(screen.getByText('Text-to-speech')).toBeInTheDocument();
  expect(screen.getByText('iHub cannot run this model from this provider')).toBeInTheDocument();
  expect(screen.getByRole('checkbox', { name: 'Speaker X' })).toBeDisabled();

  fireEvent.click(screen.getByRole('checkbox', { name: 'Gemini 3.5 Transcribe Live' }));
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Import 1 models' }));
  });
  const [[, createModel]] = calls('/admin/models', 'POST');
  expect(createModel.body).toMatchObject({
    id: 'gemini-3.5-transcribe-live',
    provider: 'google-live',
    modelType: 'transcription',
    url: liveUrl
  });
  expect(createModel.body.providerId).toBeUndefined();
});

test('a new iFinder Model Gateway provider is discovered as a gateway and imports each dialect', async () => {
  mockApi({
    models: [
      {
        id: 'mistral-large-3',
        name: 'mistral-large-3',
        type: 'chat',
        url: 'https://gw.example:9614/v1/gateway/proxy/chat/completions',
        modelProvider: 'mistral'
      }
    ]
  });
  await renderDialog();

  fireEvent.click(screen.getByRole('checkbox', { name: /iFinder Model Gateway/ }));
  fireEvent.change(screen.getByLabelText(/^Name/), { target: { value: 'iFinder Gateway' } });
  fireEvent.change(screen.getByLabelText(/^Endpoint URL/), {
    target: { value: 'https://gw.example:9614' }
  });
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: /Load models/ }));
  });
  const [[, discover]] = calls('/admin/models/_discover', 'POST');
  expect(discover.body).toMatchObject({
    url: 'https://gw.example:9614',
    apiType: 'openai',
    gateway: 'ifinder-model-gateway'
  });

  fireEvent.click(screen.getByRole('checkbox', { name: 'mistral-large-3' }));
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Import 1 models' }));
  });
  const [[, createProvider]] = calls('/admin/providers', 'POST');
  expect(createProvider.body).toMatchObject({ gateway: 'ifinder-model-gateway' });
  // The model speaks Mistral although the provider's API type is OpenAI.
  const [[, createModel]] = calls('/admin/models', 'POST');
  expect(createModel.body).toMatchObject({
    provider: 'mistral',
    providerId: 'ifinder-gateway',
    url: 'https://gw.example:9614/v1/gateway/proxy/chat/completions'
  });
});

test('an ordinary provider is discovered without a gateway marker', async () => {
  mockApi({ models: [{ id: 'gpt-x', name: 'GPT X', type: 'chat' }] });
  await renderDialog();
  await loadModelsForNewProvider();
  const [[, discover]] = calls('/admin/models/_discover', 'POST');
  expect(discover.body).not.toHaveProperty('gateway');
});

test('a model the provider declares as marked is imported with that declaration and the admin is told', async () => {
  const marking = { by: 'provider', scheme: 'synthid', statementRef: 'Google DeepMind, SynthID' };
  mockApi({
    models: [
      {
        id: 'gemini-2.5-flash',
        name: 'Gemini 2.5 Flash',
        type: 'chat',
        url: 'https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:streamGenerateContent',
        contentMarking: { text: marking }
      },
      { id: 'gemma-3-27b-it', name: 'Gemma 3', type: 'chat' }
    ]
  });
  await renderDialog();
  await loadModelsForNewProvider();

  // Nothing is declared for a model the provider says nothing about: no notice.
  fireEvent.click(screen.getByRole('checkbox', { name: 'Gemma 3' }));
  expect(screen.queryByRole('note')).not.toBeInTheDocument();

  fireEvent.click(screen.getByRole('checkbox', { name: 'Gemini 2.5 Flash' }));
  expect(screen.getByRole('note')).toHaveTextContent(/EU AI Act, Art\. 50/);

  fireEvent.click(screen.getByRole('button', { name: 'Import 2 models' }));
  await waitFor(() => expect(calls('/admin/models', 'POST')).toHaveLength(2));
  const bodies = calls('/admin/models', 'POST').map(([, options]) => options.body);
  const gemini = bodies.find(body => body.modelId === 'gemini-2.5-flash');
  const gemma = bodies.find(body => body.modelId === 'gemma-3-27b-it');
  expect(gemini.contentMarking).toEqual({ text: marking });
  expect(gemma).not.toHaveProperty('contentMarking');
});
