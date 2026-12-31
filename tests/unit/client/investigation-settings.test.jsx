// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The settings of the investigation workspace (`platform.investigations`) on Admin → Features:
 * when they show, what the page saves, and what it says about a wrong value or model.
 */

import '@testing-library/jest-dom';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';

const mockAdminApi = jest.fn();
jest.mock('../../../client/src/api/adminApi', () => ({
  __esModule: true,
  makeAdminApiCall: (...args) => mockAdminApi(...args)
}));
jest.mock('react-i18next', () => {
  const { enT } = require('./helpers/i18nMock');
  const translation = { t: enT, i18n: { language: 'en' } };
  return { useTranslation: () => translation };
});
jest.mock('../../../client/src/shared/contexts/PlatformConfigContext', () => ({
  __esModule: true,
  usePlatformConfig: () => ({ refreshConfig: jest.fn() })
}));
jest.mock('../../../client/src/features/admin/components/UnsavedChangesDialog', () => ({
  __esModule: true,
  default: () => null
}));

const en = require('../../../shared/i18n/en.json').admin.features;
const texts = en.investigations;
const AdminFeaturesPage =
  require('../../../client/src/features/admin/pages/AdminFeaturesPage').default;

const MODELS = [
  { id: 'own', name: { en: 'Own model' }, provider: 'openai', url: 'http://localhost:8000/v1' },
  { id: 'cloud', name: { en: 'Cloud model' }, provider: 'openai' },
  { id: 'off', name: { en: 'Switched off' }, provider: 'local', enabled: false },
  { id: 'voice', name: { en: 'Voice' }, provider: 'local', modelType: 'tts' }
];

let enabled;
let stored;
let refuse;

beforeEach(() => {
  global.ResizeObserver = class {
    observe() {}
    disconnect() {}
  };
  enabled = true;
  stored = {};
  refuse = null;
  mockAdminApi.mockReset();
  mockAdminApi.mockImplementation(async (url, options = {}) => {
    if (url === '/admin/features') {
      const item = {
        id: 'investigations',
        name: { en: 'Investigation workspace' },
        description: { en: 'Cases' },
        category: 'preview',
        enabled
      };
      return { data: { items: [item], categories: { preview: { name: { en: 'Preview' } } } } };
    }
    if (url === '/admin/models') return { data: { items: MODELS } };
    if (options.method === 'PATCH' && refuse) throw refuse;
    return { data: { investigations: stored } };
  });
});

const renderPage = async () => {
  render(<AdminFeaturesPage />);
  return screen.findByRole('switch', { name: 'Investigation workspace' });
};
const field = key => screen.findByLabelText(texts[key].label);
const patches = () =>
  mockAdminApi.mock.calls
    .filter(([, options]) => options?.method === 'PATCH')
    .map(([url, { body }]) => ({ url, body }));
const bar = () => screen.queryByRole('region', { name: 'Save changes' });
const save = () => fireEvent.click(within(bar()).getByRole('button', { name: 'Save Changes' }));

test('the settings show only while the feature is on, with the values in force', async () => {
  enabled = false;
  stored = { retentionDays: 30 };
  const feature = await renderPage();
  await waitFor(() =>
    expect(mockAdminApi).toHaveBeenCalledWith('/admin/models', { method: 'GET' })
  );
  expect(screen.queryByTestId('investigation-settings')).not.toBeInTheDocument();

  fireEvent.click(feature);
  expect(await field('retentionDays')).toHaveValue(30);
  expect(await field('maxJobMinutes')).toHaveValue(480);
  expect(await field('allowCloudModels')).not.toBeChecked();
  expect(screen.getByText(/The texts of the cases then leave your organization/)).toBeVisible();
});

test('a save sends only what changed', async () => {
  await renderPage();
  fireEvent.change(await field('retentionDays'), { target: { value: '90' } });
  fireEvent.click(await field('allowCloudModels'));
  save();
  await waitFor(() => expect(bar()).not.toBeInTheDocument());
  expect(patches()).toEqual([
    {
      url: '/admin/configs/platform',
      body: { investigations: { retentionDays: 90, allowCloudModels: true } }
    }
  ]);
});

test('the first choice removes the second model; only models that can read a case are offered', async () => {
  stored = { conflictModelId: 'own' };
  await renderPage();
  const select = await field('conflictModel');
  expect(select).toHaveValue('own');
  expect(
    within(select)
      .getAllByRole('option')
      .map(option => option.textContent)
  ).toEqual([texts.conflictModel.same, 'Own model', 'Cloud model']);
  fireEvent.change(select, { target: { value: '' } });
  save();
  await waitFor(() =>
    expect(patches()[0]?.body).toEqual({ investigations: { conflictModelId: null } })
  );
});

test('a second model the server would refuse is named', async () => {
  stored = { conflictModelId: 'off' };
  await renderPage();
  const select = await field('conflictModel');
  expect(select).toHaveAccessibleDescription(/model off cannot be used/);

  fireEvent.change(select, { target: { value: 'cloud' } });
  expect(select).toHaveAccessibleDescription(/Cloud model runs outside your organization/);
  fireEvent.click(await field('allowCloudModels'));
  expect(select).not.toHaveAccessibleDescription(/outside your organization/);
});

test('a number out of range is marked and not sent', async () => {
  await renderPage();
  const minutes = await field('maxJobMinutes');
  fireEvent.change(minutes, { target: { value: '5' } });
  expect(minutes).toBeInvalid();
  expect(minutes).toHaveAccessibleDescription(/whole number from 10 to 2880/);
  expect(within(bar()).getByText(texts.invalid)).toBeInTheDocument();
  save();
  expect(minutes).toHaveFocus();
  expect(patches()).toEqual([]);

  fireEvent.click(within(bar()).getByRole('button', { name: 'Discard' }));
  expect(minutes).toHaveValue(480);
  expect(bar()).not.toBeInTheDocument();
});

test.each([
  [0, 0],
  [-5, -5],
  ['180', null]
])('a stored number the server refuses shows as it is: %j', async (retentionDays, shown) => {
  stored = { retentionDays };
  await renderPage();
  const days = await field('retentionDays');
  expect(days).toHaveValue(shown);
  expect(days).toBeInvalid();
  fireEvent.click(await field('allowCloudModels'));
  save();
  expect(days).toHaveFocus();
  expect(patches()).toEqual([]);

  fireEvent.change(days, { target: { value: '180' } });
  save();
  await waitFor(() =>
    expect(patches()[0]?.body).toEqual({
      investigations: { retentionDays: 180, allowCloudModels: true }
    })
  );
});

test('a refusal of the server is shown, and the next save sends the setting again', async () => {
  jest.spyOn(console, 'error').mockImplementation(() => {});
  await renderPage();
  const calls = await field('callsPerJob');
  refuse = Object.assign(new Error('400'), {
    response: { status: 400, data: { detail: 'callsPerJob is too large' } }
  });
  fireEvent.change(calls, { target: { value: '4' } });
  save();
  expect(await screen.findByRole('alert')).toHaveTextContent(
    `${en.saveError}: callsPerJob is too large`
  );

  refuse = null;
  fireEvent.change(calls, { target: { value: '2' } });
  save();
  await waitFor(() => expect(patches()).toHaveLength(2));
  expect(patches()[1].body).toEqual({ investigations: { callsPerJob: 2 } });
  await waitFor(() => expect(bar()).not.toBeInTheDocument());
  console.error.mockRestore();
});
