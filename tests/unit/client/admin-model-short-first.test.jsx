// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * "Short questions first" in the model editor, stored as `shortPromptsFirst`.
 * Off by default, and only offered for the vLLM provider ("local"): any other
 * server refuses the priority iHub then sends. Beside it "One very long file at
 * a time", stored as `oneLongPromptAtATime`.
 */
import '@testing-library/jest-dom';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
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
  useUnsavedChanges: () => ({ blocker: { state: 'unblocked' }, markSaved: () => {}, isDirty: true })
}));

const AdminModelEditPage =
  require('../../../client/src/features/admin/pages/AdminModelEditPage').default;
const en = require('../../../shared/i18n/en.json');
const de = require('../../../shared/i18n/de.json');

const MODEL = {
  id: 'gpt-x',
  modelId: 'gpt-x',
  name: { en: 'GPT X' },
  description: { en: 'A model' },
  url: 'https://api.example.com/v1/chat/completions',
  provider: 'local',
  contextWindow: 128000,
  enabled: true
};

const LABEL = 'Short questions first';

const renderPage = () =>
  render(
    <MemoryRouter initialEntries={['/admin/models/gpt-x']}>
      <Routes>
        <Route path="/admin/models/:modelId" element={<AdminModelEditPage />} />
        <Route path="/admin/models" element={<div>models list</div>} />
      </Routes>
    </MemoryRouter>
  );

// The page's save bar, shown while there are unsaved changes; its button is the shared "Save Changes".
const saveButton = () => screen.getByRole('button', { name: 'Save Changes' });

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

describe('short questions first', () => {
  test('is off by default and saves nothing', async () => {
    await loadModel(MODEL);
    expect(screen.getByLabelText(LABEL)).not.toBeChecked();
    fireEvent.click(saveButton());
    expect(await savedBody()).not.toHaveProperty('shortPromptsFirst');
  });

  test('saves true, and says what the server needs', async () => {
    await loadModel(MODEL);
    const box = screen.getByLabelText(LABEL);
    expect(document.getElementById(box.getAttribute('aria-describedby'))).toHaveTextContent(
      en.admin.models.hints.shortPromptsFirst
    );
    expect(de.admin.models.hints.shortPromptsFirst).toMatch(/--scheduling-policy priority/);
    fireEvent.click(box);
    fireEvent.click(saveButton());
    expect((await savedBody()).shortPromptsFirst).toBe(true);
  });

  test('one very long file at a time is a setting of its own', async () => {
    await loadModel(MODEL);
    const box = screen.getByLabelText(en.admin.models.fields.oneLongPromptAtATime);
    expect(box).not.toBeChecked();
    expect(document.getElementById(box.getAttribute('aria-describedby'))).toHaveTextContent(
      en.admin.models.hints.oneLongPromptAtATime
    );
    fireEvent.click(box);
    fireEvent.click(saveButton());
    const body = await savedBody();
    expect(body.oneLongPromptAtATime).toBe(true);
    expect(body).not.toHaveProperty('shortPromptsFirst');
  });

  test('only one file at a time is offered for another server with the OpenAI API', async () => {
    await loadModel({ ...MODEL, provider: 'openai' });
    expect(screen.queryByLabelText(LABEL)).not.toBeInTheDocument();
    expect(screen.getByLabelText(en.admin.models.fields.oneLongPromptAtATime)).toBeInTheDocument();
  });

  test('the longest file sent whole is a number, and empty means no limit', async () => {
    await loadModel(MODEL);
    const field = screen.getByLabelText(en.admin.models.fields.maxFileTokens);
    expect(field).toHaveValue(null);
    expect(document.getElementById(field.getAttribute('aria-describedby'))).toHaveTextContent(
      en.admin.models.hints.maxFileTokens
    );
    fireEvent.change(field, { target: { value: '100000' } });
    fireEvent.click(saveButton());
    expect((await savedBody()).maxFileTokens).toBe(100000);
  });

  test('clearing the longest file takes the limit away', async () => {
    await loadModel({ ...MODEL, maxFileTokens: 100000 });
    const field = screen.getByLabelText(en.admin.models.fields.maxFileTokens);
    expect(field).toHaveValue(100000);
    fireEvent.change(field, { target: { value: '' } });
    fireEvent.click(saveButton());
    expect(await savedBody()).not.toHaveProperty('maxFileTokens');
  });
});
