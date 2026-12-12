// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { act, fireEvent, render, screen, within } from '@testing-library/react';
import '@testing-library/jest-dom';
import { MemoryRouter, Route, Routes } from 'react-router-dom';

/**
 * The page editor saves through the shared bottom bar: no bar while
 * nothing changed, the bar with Discard once something did, "Create" on a new resource, and
 * a Save that runs the page's own save. The change tracking is the real one (not mocked).
 */

jest.mock('react-i18next', () => {
  const { enT } = require('./helpers/i18nMock');
  const translation = { t: enT, i18n: { language: 'en' } };
  return { useTranslation: () => translation };
});

const mockCreatePage = jest.fn();
const mockUpdatePage = jest.fn();
const mockFetchAdminPage = jest.fn();
jest.mock('../../../client/src/api/adminApi', () => ({
  createPage: (...a) => mockCreatePage(...a),
  updatePage: (...a) => mockUpdatePage(...a),
  fetchAdminPage: (...a) => mockFetchAdminPage(...a),
  fetchAdminApps: jest.fn().mockResolvedValue([]),
  fetchAdminModels: jest.fn().mockResolvedValue([]),
  fetchAdminGroups: jest.fn().mockResolvedValue({ groups: {} }),
  getAdminApiErrorMessage: err => err?.message || 'error'
}));

jest.mock('@monaco-editor/react', () => ({
  __esModule: true,
  default: ({ value, onChange }) => (
    <textarea aria-label="JSON" value={value} onChange={e => onChange(e.target.value)} />
  )
}));
jest.mock('../../../client/src/features/admin/components/AdminBreadcrumb', () => ({
  __esModule: true,
  default: () => null
}));
jest.mock('../../../client/src/shared/components/Icon', () => ({
  __esModule: true,
  default: () => null
}));
jest.mock('../../../client/src/shared/components/DynamicLanguageEditor', () => ({
  __esModule: true,
  default: () => null
}));
jest.mock('../../../client/src/shared/components/IconPicker', () => ({
  __esModule: true,
  default: () => null
}));
jest.mock('../../../client/src/shared/components/CapabilityFields', () => ({
  __esModule: true,
  default: () => null
}));
jest.mock('../../../client/src/shared/hooks/useFeatureFlags', () => ({
  __esModule: true,
  default: () => ({ isEnabled: (name, fallback) => fallback })
}));
jest.mock('../../../client/src/shared/components/SkillsSelector', () => ({
  __esModule: true,
  default: () => null
}));
jest.mock('../../../client/src/features/admin/components/ProjectPicker', () => ({
  __esModule: true,
  default: () => null
}));

const AdminPageEditPage =
  require('../../../client/src/features/admin/pages/AdminPageEditPage').default;

const flush = async () => {
  await act(async () => {
    for (let i = 0; i < 5; i++) await Promise.resolve();
  });
};

const renderAt = async path => {
  render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path="/admin/pages/:pageId" element={<AdminPageEditPage />} />
        <Route path="/admin/pages" element={<p>pages list</p>} />
      </Routes>
    </MemoryRouter>
  );
  await flush();
};

const bar = () => screen.queryByRole('region', { name: 'Save changes' });
const barButtons = () => within(bar()).getAllByRole('button');
const saveButton = () => barButtons()[barButtons().length - 1];
const discardButton = () => within(bar()).getByRole('button', { name: 'Discard' });

beforeEach(() => {
  jest.clearAllMocks();
  mockCreatePage.mockResolvedValue({});
  mockUpdatePage.mockResolvedValue({});
});

describe('page editor', () => {
  test('a new page shows no bar until something is typed, then offers Create and Discard', async () => {
    await renderAt('/admin/pages/new');
    expect(bar()).not.toBeInTheDocument();

    fireEvent.change(screen.getByLabelText('Page ID'), { target: { value: 'faq' } });

    expect(bar()).toBeInTheDocument();
    expect(saveButton()).toHaveTextContent('Create');
    fireEvent.click(discardButton());
    expect(screen.getByLabelText('Page ID')).toHaveValue('');
    expect(bar()).not.toBeInTheDocument();
  });

  test('Save in the bar runs the form submit: the page is created', async () => {
    await renderAt('/admin/pages/new');
    fireEvent.change(screen.getByLabelText('Page ID'), { target: { value: 'faq' } });

    fireEvent.click(saveButton());
    await flush();

    expect(mockCreatePage).toHaveBeenCalledTimes(1);
    expect(mockCreatePage.mock.calls[0][0].id).toBe('faq');
    expect(await screen.findByText('pages list')).toBeInTheDocument();
  });

  test('the bar saves nothing for an id of only spaces and says so at the field', async () => {
    await renderAt('/admin/pages/new');
    fireEvent.change(screen.getByLabelText('Page ID'), { target: { value: '   ' } });

    fireEvent.click(saveButton());
    await flush();

    expect(mockCreatePage).not.toHaveBeenCalled();
    expect(screen.getByRole('alert')).toHaveTextContent('ID is required');
  });
});
