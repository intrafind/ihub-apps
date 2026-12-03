// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Admin → Security → Links in answers (`answers.unverifiedLinks`): loads the stored mode,
 * saves a change through the page's save bar as a scoped PATCH, and discards back.
 */
import '@testing-library/jest-dom';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';

const mockApi = jest.fn();
jest.mock('../../../client/src/api/adminApi', () => ({
  makeAdminApiCall: (...args) => mockApi(...args)
}));
jest.mock('../../../client/src/shared/components/Icon', () => ({
  __esModule: true,
  default: () => null
}));
jest.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key, fallback) => (typeof fallback === 'string' ? fallback : key),
    i18n: { language: 'en' }
  })
}));

const AnswerLinksConfig =
  require('../../../client/src/features/admin/components/AnswerLinksConfig').default;
const {
  SaveSectionsProvider,
  SaveSectionsBar
} = require('../../../client/src/features/admin/components/SaveSections');

beforeEach(() => {
  global.ResizeObserver = class {
    observe() {}
    disconnect() {}
  };
});

function serve(stored) {
  mockApi.mockReset();
  mockApi.mockImplementation(async (url, options = {}) => {
    if ((options.method || 'GET') === 'GET') return { data: stored };
    return { data: {} };
  });
}

const renderSection = () =>
  render(
    <SaveSectionsProvider>
      <AnswerLinksConfig />
      <SaveSectionsBar />
    </SaveSectionsProvider>
  );

describe('Admin → Security → Links in answers', () => {
  test('shows the stored mode, and confirm when none is stored', async () => {
    serve({ answers: { unverifiedLinks: 'text' } });
    const { unmount } = renderSection();
    expect(await screen.findByLabelText('Show as text')).toBeChecked();
    unmount();

    serve({});
    renderSection();
    expect(await screen.findByLabelText('Ask before opening (recommended)')).toBeChecked();
  });

  test('saves a change as a PATCH of the answers block only', async () => {
    serve({ answers: { unverifiedLinks: 'confirm' } });
    renderSection();
    fireEvent.click(await screen.findByLabelText('Open without asking (not recommended)'));
    const saveButton = await screen.findByRole('button', { name: /save/i });
    await act(async () => {
      fireEvent.click(saveButton);
    });
    await waitFor(() =>
      expect(mockApi).toHaveBeenCalledWith('/admin/configs/platform', {
        method: 'PATCH',
        body: { answers: { unverifiedLinks: 'allow' } }
      })
    );
    expect(await screen.findByText('Link settings saved.')).toBeInTheDocument();
  });

  test('discard puts the stored mode back', async () => {
    serve({ answers: { unverifiedLinks: 'confirm' } });
    renderSection();
    fireEvent.click(await screen.findByLabelText('Show as text'));
    fireEvent.click(await screen.findByRole('button', { name: /discard/i }));
    expect(screen.getByLabelText('Ask before opening (recommended)')).toBeChecked();
  });
});
