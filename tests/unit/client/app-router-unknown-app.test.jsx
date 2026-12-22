// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { fireEvent, render, screen } from '@testing-library/react';
import '@testing-library/jest-dom';
import { MemoryRouter, Routes, Route } from 'react-router-dom';

/**
 * An app URL that names no app (#4386) is a wrong URL: it shows the 404 page
 * with "Return Home", not an error with a Retry button that cannot help.
 * Other load failures keep Retry.
 */

const mockApi = { fetchAppDetails: jest.fn() };
jest.mock('../../../client/src/api', () => ({
  fetchAppDetails: (...args) => mockApi.fetchAppDetails(...args)
}));
jest.mock('../../../client/src/shared/components/Icon', () => ({
  __esModule: true,
  default: () => null
}));
jest.mock('../../../client/src/shared/contexts/UIConfigContext', () => ({
  useUIConfig: () => ({ uiConfig: {} })
}));
jest.mock('../../../client/src/features/apps/pages/AppChat', () => ({
  __esModule: true,
  default: ({ preloadedApp }) => (
    <div data-testid="chat">
      {preloadedApp.id}
      <input aria-label="message" />
    </div>
  )
}));
jest.mock('../../../client/src/features/apps/pages/RedirectApp', () => ({
  __esModule: true,
  default: () => null
}));
jest.mock('../../../client/src/features/apps/pages/IframeApp', () => ({
  __esModule: true,
  default: () => null
}));
const mockI18n = {
  t: (key, fallback) => (typeof fallback === 'string' ? fallback : key),
  i18n: { language: 'en' }
};
jest.mock('react-i18next', () => ({ useTranslation: () => mockI18n }));

const AppRouterWrapper =
  require('../../../client/src/features/apps/components/AppRouterWrapper').default;

const renderAt = path =>
  render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path="/apps/:appId" element={<AppRouterWrapper />} />
      </Routes>
    </MemoryRouter>
  );

const failWith = status =>
  Object.assign(new Error('The requested resource was not found.'), { status });

beforeEach(() => mockApi.fetchAppDetails.mockReset());

test('an unknown app shows the 404 page with "Return Home"', async () => {
  mockApi.fetchAppDetails.mockRejectedValue(failWith(404));
  renderAt('/apps/this-app-does-not-exist');

  expect(await screen.findByRole('heading', { name: '404' })).toBeInTheDocument();
  expect(screen.getByRole('link', { name: 'Return Home' })).toHaveAttribute('href', '/');
  expect(screen.queryByRole('button', { name: 'app.retry' })).not.toBeInTheDocument();
});

test('a server error keeps the error with Retry', async () => {
  jest.spyOn(console, 'error').mockImplementation(() => {});
  mockApi.fetchAppDetails.mockRejectedValue(
    Object.assign(new Error('A server error occurred.'), { status: 500 })
  );
  renderAt('/apps/chat');

  expect(await screen.findByText('A server error occurred.')).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'app.retry' })).toBeInTheDocument();
  expect(screen.queryByRole('heading', { name: '404' })).not.toBeInTheDocument();
});

test('a chat keeps the typed text when the translations arrive late', async () => {
  const { t } = mockI18n;
  mockApi.fetchAppDetails.mockResolvedValue({ id: 'chat', type: 'chat' });
  const page = () => (
    <MemoryRouter initialEntries={['/apps/chat']}>
      <Routes>
        <Route path="/apps/:appId" element={<AppRouterWrapper />} />
      </Routes>
    </MemoryRouter>
  );
  const { rerender } = render(page());
  fireEvent.change(await screen.findByLabelText('message'), { target: { value: 'hello' } });

  // i18next hands out a new `t` once the texts of the language are there.
  mockI18n.t = key => t(key);
  rerender(page());
  expect(await screen.findByLabelText('message')).toHaveValue('hello');
  expect(mockApi.fetchAppDetails).toHaveBeenCalledTimes(1);
  mockI18n.t = t;
});
