// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Text watermark key holder (RAG-1183, review of PR 3978): switching who holds the key clears
 * the detector URL, so the model's API key never goes to the old iHub detector service, and a
 * model whose chat goes through an iFinder Model Gateway's proxy is told that the gateway has no
 * image detection endpoint.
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

const GATEWAY_HINT = /chat goes through an iFinder Model Gateway/;
const keyHolder = () => document.getElementById('contentMarking.text.keyHolder');
const detectorUrl = () => document.getElementById('contentMarking.text.detectorUrl');

describe('text watermark key holder', () => {
  test('switching to the model image clears the detector URL of the iHub detector', async () => {
    await loadModel({
      ...MODEL,
      contentMarking: {
        text: {
          by: 'ihub',
          scheme: 'vllm-gumbel',
          detectorUrl: 'https://detector.internal:8443/detect',
          detectorCredentialRef: 'wm-detector'
        }
      }
    });
    fireEvent.change(keyHolder(), { target: { value: 'model' } });
    expect(detectorUrl()).toHaveValue('');
    fireEvent.click(saveButton());
    const text = (await savedBody()).contentMarking.text;
    expect(text).toMatchObject({ by: 'ihub', keyHolder: 'model' });
    expect(text.detectorUrl).toBeUndefined();
    expect(text.detectorCredentialRef).toBeUndefined();
  });

  test('a URL typed after the switch is kept', async () => {
    await loadModel({
      ...MODEL,
      contentMarking: { text: { by: 'ihub', scheme: 'vllm-gumbel', keyHolder: 'model' } }
    });
    fireEvent.change(detectorUrl(), {
      target: { value: 'https://vllm.example.com/watermark/v1/detect' }
    });
    expect(detectorUrl()).toHaveValue('https://vllm.example.com/watermark/v1/detect');
  });

  test('a gateway proxy model without its own detector URL gets the gateway hint', async () => {
    await loadModel({
      ...MODEL,
      url: 'https://gateway.example:9614/v1/gateway/proxy/chat/completions',
      contentMarking: { text: { by: 'ihub', scheme: 'vllm-gumbel', keyHolder: 'model' } }
    });
    expect(screen.getByText(GATEWAY_HINT)).toBeInTheDocument();
    fireEvent.change(detectorUrl(), {
      target: { value: 'https://gpu-02.internal/watermark/v1/detect' }
    });
    expect(screen.queryByText(GATEWAY_HINT)).toBeNull();
  });

  test('a model served directly gets no gateway hint', async () => {
    await loadModel({
      ...MODEL,
      contentMarking: { text: { by: 'ihub', scheme: 'vllm-gumbel', keyHolder: 'model' } }
    });
    expect(screen.queryByText(GATEWAY_HINT)).toBeNull();
  });
});
