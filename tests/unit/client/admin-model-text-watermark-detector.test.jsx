// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Text watermark detector of a model (RAG-1183): with "vLLM watermark" the vLLM server holds the
 * key, so the only setting is an optional detector URL. Its placeholder shows the endpoint the
 * server derives (the Model Gateway's detection endpoint for a gateway proxy URL, the vLLM image's
 * endpoint otherwise), leaving the vLLM watermark drops the URL, and the removed key-holder and
 * detector-service fields are gone.
 */
import '@testing-library/jest-dom';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';

const mockApi = {
  makeAdminApiCall: jest.fn(),
  fetchMarketplaceInstallations: jest.fn()
};
jest.mock('../../../client/src/api/adminApi', () => ({
  __esModule: true,
  getAdminApiErrorMessage: () => 'error',
  fetchMarketplaceInstallations: (...args) => mockApi.fetchMarketplaceInstallations(...args),
  makeAdminApiCall: (...args) => mockApi.makeAdminApiCall(...args)
}));

jest.mock('react-i18next', () => ({
  __esModule: true,
  useTranslation: () => ({
    t: (key, fallback) => (typeof fallback === 'string' ? fallback : key),
    i18n: { language: 'en' }
  })
}));

// runtimeBasePath uses `import.meta`, which the Jest transform cannot parse.
jest.mock('../../../client/src/utils/runtimeBasePath', () => ({
  getBasePath: () => '',
  buildPath: path => path,
  buildAssetUrl: path => path
}));

// The form/JSON switcher is not under test: render the form it would show.
jest.mock('../../../client/src/shared/components/DualModeEditor', () => ({
  __esModule: true,
  default: ({ value, onChange, formComponent: Form, formProps }) => (
    <Form value={value} onChange={onChange} {...formProps} />
  )
}));
jest.mock('../../../client/src/features/admin/components/ChangeHistoryDrawer', () => ({
  __esModule: true,
  default: () => null
}));
jest.mock('../../../client/src/features/admin/components/AdminBreadcrumb', () => ({
  __esModule: true,
  default: () => null
}));
jest.mock('../../../client/src/utils/schemaService', () => ({
  fetchJsonSchema: jest.fn(async () => null)
}));
jest.mock('../../../client/src/features/admin/hooks/useUnsavedChanges', () => ({
  // Always dirty: the page's save bar is shown only for unsaved changes.
  useUnsavedChanges: () => ({
    blocker: { state: 'unblocked' },
    markSaved: () => {},
    isDirty: true
  })
}));

const AdminModelEditPage =
  require('../../../client/src/features/admin/pages/AdminModelEditPage').default;

const MODEL = {
  id: 'gpt-x',
  modelId: 'gpt-x',
  name: { en: 'GPT X' },
  description: { en: 'A model' },
  url: 'https://vllm.example.com/v1/chat/completions',
  provider: 'local',
  contextWindow: 128000,
  enabled: true
};

const renderPage = () =>
  render(
    <MemoryRouter initialEntries={['/admin/models/gpt-x']}>
      <Routes>
        <Route path="/admin/models/:modelId" element={<AdminModelEditPage />} />
        <Route path="/admin/models" element={<div>models list</div>} />
      </Routes>
    </MemoryRouter>
  );

// The save bar's primary button is its last one (Discard comes first).
const saveButton = () => {
  const buttons = within(screen.getByRole('region')).getAllByRole('button');
  return buttons[buttons.length - 1];
};

/** The body of the PUT the page sent when saved. */
const savedBody = async () => {
  await waitFor(() =>
    expect(mockApi.makeAdminApiCall).toHaveBeenCalledWith(
      '/admin/models/gpt-x',
      expect.objectContaining({ method: 'PUT' })
    )
  );
  return mockApi.makeAdminApiCall.mock.calls.find(([, options]) => options?.method === 'PUT')[1]
    .body;
};

const loadModel = async model => {
  mockApi.makeAdminApiCall.mockImplementation(async path =>
    path === '/admin/models/gpt-x' ? { data: model } : { data: [] }
  );
  renderPage();
  await screen.findByLabelText('Temperature');
};

beforeEach(() => {
  mockApi.makeAdminApiCall.mockReset();
  mockApi.fetchMarketplaceInstallations.mockReset().mockResolvedValue({});
});

const markingBy = () => document.getElementById('contentMarking.text.by');
const detectorUrl = () => document.getElementById('contentMarking.text.detectorUrl');
const IHUB = { by: 'ihub', scheme: 'vllm-gumbel' };

describe('text watermark detector URL', () => {
  test('with "vLLM watermark" only the optional detector URL is offered', async () => {
    await loadModel({ ...MODEL, contentMarking: { text: IHUB } });
    expect(markingBy()).toHaveDisplayValue('vLLM watermark');
    expect(screen.getByLabelText('Detector URL')).toBe(detectorUrl());
    expect(detectorUrl()).toHaveValue('');
    expect(
      screen.getByText(/Leave empty to use the detection endpoint next to the model URL/)
    ).toBeInTheDocument();
    for (const id of ['keyHolder', 'detectorCredentialRef', 'tokenizer', 'contextWidth']) {
      expect(document.getElementById(`contentMarking.text.${id}`)).toBeNull();
    }
    expect(screen.queryByLabelText('Watermark key')).toBeNull();
  });

  test('a typed detector URL is saved with the marking', async () => {
    await loadModel({ ...MODEL, contentMarking: { text: IHUB } });
    fireEvent.change(detectorUrl(), {
      target: { value: 'https://gpu-02.internal/watermark/v1/detect' }
    });
    expect(detectorUrl()).toHaveValue('https://gpu-02.internal/watermark/v1/detect');
    fireEvent.click(saveButton());
    expect((await savedBody()).contentMarking.text).toEqual({
      ...IHUB,
      detectorUrl: 'https://gpu-02.internal/watermark/v1/detect'
    });
  });

  test('an emptied detector URL is dropped, not saved as an empty string', async () => {
    await loadModel({
      ...MODEL,
      contentMarking: { text: { ...IHUB, detectorUrl: 'https://gpu-02.internal/detect' } }
    });
    fireEvent.change(detectorUrl(), { target: { value: '' } });
    fireEvent.click(saveButton());
    expect((await savedBody()).contentMarking.text).toEqual(IHUB);
  });

  test.each([
    ['provider', { by: 'provider', scheme: 'vllm-gumbel' }],
    ['none', { by: 'none' }]
  ])('leaving the vLLM watermark for "%s" clears the detector URL', async (by, expected) => {
    await loadModel({
      ...MODEL,
      contentMarking: { text: { ...IHUB, detectorUrl: 'https://gpu-02.internal/detect' } }
    });
    fireEvent.change(markingBy(), { target: { value: by } });
    expect(detectorUrl()).toBeNull();
    fireEvent.click(saveButton());
    const text = (await savedBody()).contentMarking.text;
    expect(text).toEqual(expected);
    expect(text).not.toHaveProperty('detectorUrl');
  });

  test('the placeholder is the vLLM image endpoint next to a directly served model', async () => {
    await loadModel({
      ...MODEL,
      url: 'https://vllm.example.com/llama/v1/chat/completions',
      contentMarking: { text: IHUB }
    });
    expect(detectorUrl()).toHaveAttribute(
      'placeholder',
      'https://vllm.example.com/llama/watermark/v1/detect'
    );
  });

  test('the placeholder is the gateway detection endpoint for a Model Gateway proxy URL', async () => {
    await loadModel({
      ...MODEL,
      url: 'https://gateway.example:9614/ai/v1/gateway/proxy/llama/v1/chat/completions',
      contentMarking: { text: IHUB }
    });
    expect(detectorUrl()).toHaveAttribute(
      'placeholder',
      'https://gateway.example:9614/ai/v1/gateway/detections/text'
    );
    // Gateway models need no extra configuration: no hint asks for a container address.
    expect(
      screen.queryByText(/chat goes through an iFinder Model Gateway, which has no/)
    ).toBeNull();
  });
});
