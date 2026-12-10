// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Adding documents from iFinder on the project page (plan 5.2 S6c; UX 4.11,
 * 4.12; frontend.md 1.8):
 *
 * - An empty project offers "Search iFinder", which opens the add dialog on
 *   the one iFinder tab (it replaces the two old iFinder tabs).
 * - Closing the dialog with a selection asks "Discard N selected documents?".
 * - A full add closes the dialog, gives focus to the "Documents" heading,
 *   announces "N documents added from iFinder", shows that banner (no timeout)
 *   and marks the added rows "New".
 * - Undo removes exactly the items the add created, and nothing else.
 *
 * The browser talks to the shared API mock, which answers from the S6a
 * fixtures; the batch add is E5 (`addProjectItems`).
 */
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import '@testing-library/jest-dom';
import { MemoryRouter, Route, Routes } from 'react-router-dom';

const mockApi = {
  fetchProject: jest.fn(),
  fetchProjectsConfig: jest.fn(),
  deleteProjectItem: jest.fn()
};
const mockAnnounce = jest.fn();
jest.mock('../../../client/src/api/endpoints/ifinderBrowser', () =>
  require('./helpers/ifinderBrowserApiMock').sharedIFinderBrowserApiMock()
);
jest.mock('../../../client/src/api', () => {
  const browserApi = () => require('./helpers/ifinderBrowserApiMock').sharedIFinderBrowserApiMock();
  return {
    fetchProject: (...args) => mockApi.fetchProject(...args),
    fetchProjects: () => Promise.resolve([]),
    fetchProjectList: () => Promise.resolve({ items: [], warnings: [] }),
    fetchProjectsConfig: (...args) => mockApi.fetchProjectsConfig(...args),
    fetchProjectCatalog: () => Promise.resolve({ items: [] }),
    fetchProjectItemText: jest.fn(),
    fetchProjectChats: () => Promise.resolve({ items: [], nextCursor: null, total: 0 }),
    fetchPickerPages: () => Promise.resolve([]),
    addProjectItems: (...args) => browserApi().addProjectItems(...args),
    fetchIFinderProfiles: (...args) => browserApi().fetchIFinderProfiles(...args),
    checkPickerUrl: () => Promise.resolve({}),
    previewPickerUrl: () => Promise.resolve({}),
    crawlPickerUrl: () => Promise.resolve({}),
    fetchPickerCloudProviders: () => Promise.resolve([]),
    estimateProjectTokens: jest.fn(),
    addProjectItem: jest.fn(),
    uploadProjectItem: jest.fn(),
    updateProject: jest.fn(),
    deleteProject: jest.fn(),
    deleteProjectItem: (...args) => mockApi.deleteProjectItem(...args),
    createProject: jest.fn()
  };
});
jest.mock('../../../client/src/shared/announce/AnnouncerProvider', () => ({
  __esModule: true,
  default: ({ children }) => children,
  AnnouncerProvider: ({ children }) => children,
  useAnnounce: () => mockAnnounce
}));
jest.mock('../../../client/src/shared/contexts/PlatformConfigContext', () => ({
  usePlatformConfig: () => ({
    platformConfig: { projects: { enabled: true, userProjects: true } },
    isLoading: false
  })
}));
jest.mock('../../../client/src/shared/contexts/UIConfigContext', () => ({
  useUIConfig: () => ({ uiConfig: {} })
}));
jest.mock('../../../client/src/shared/contexts/authContextValue', () => ({
  useOptionalAuth: () => ({
    isAuthenticated: true,
    isLoading: false,
    user: { id: 'u_42', name: 'Ann' }
  })
}));
jest.mock('../../../client/src/shared/hooks/useApps', () => ({
  __esModule: true,
  default: () => ({ apps: [{ id: 'chat', name: { en: 'Chat' } }], loading: false, error: null })
}));
jest.mock('../../../client/src/shared/components/Icon', () => ({
  __esModule: true,
  default: () => null
}));
jest.mock('../../../client/src/features/chat/components/AppChatStarter', () => ({
  __esModule: true,
  default: ({ app }) => <textarea aria-label={`Message ${app?.id}`} />
}));
jest.mock('react-i18next', () => {
  const { enT } = require('./helpers/i18nMock');
  const translation = { t: enT, i18n: { language: 'en' } };
  return { useTranslation: () => translation, Trans: ({ children }) => children };
});

const ProjectPage = require('../../../client/src/features/projects/pages/ProjectPage').default;
const {
  invalidateProjectsConfig,
  invalidateProjectsList
} = require('../../../client/src/features/projects/hooks/useProjects');
const { loadFixture } = require('./helpers/ifinderBrowserApiMock');

const PROJECT_ID = 'prj_case';
const PAGE1 = loadFixture('search-page1');

const CONFIG = {
  enabled: true,
  userProjects: { enabled: true, canCreate: true, canShare: true, maxProjects: 20, used: 1 },
  limits: { maxFiles: 50, maxFileBytes: 20971520, maxProjectBytes: 209715200 },
  sharing: { allowUsers: true, allowGroups: true, allowEveryone: false, allowCatalog: true },
  kinds: [
    { id: 'url', name: { en: 'Web page (URL)' }, picker: { type: 'url' } },
    { id: 'ifinder-document', name: { en: 'iFinder document' }, picker: { type: 'ifinder' } }
  ],
  upload: { available: true, accept: ['.pdf'], summary: 'PDF' },
  ifinder: { available: true, writable: true, maxDocuments: 200 }
};

/** An item the project holds before the add: Undo must leave it alone. */
const EARLIER_ITEM = {
  id: 'itm_earlier',
  kind: 'url',
  name: 'Supplier portal',
  ref: { url: 'https://example.com/portal' },
  status: 'ready',
  pinned: false,
  provenance: { origin: 'linked' }
};

/** The items the project holds now; the page reads them again after an add. */
let storedItems = [];

/** A project item as E5 creates one for a hit. */
function itemFor(hit, index) {
  return {
    id: `itm_new${index}`,
    kind: 'ifinder-document',
    name: hit.title,
    ref: { documentId: hit.documentId, searchProfile: 'contracts' },
    status: 'ready',
    pinned: false,
    provenance: { origin: 'linked', source: { site: 'iFinder' } }
  };
}

function projectNow() {
  return {
    id: PROJECT_ID,
    ownership: 'user',
    tier: 'ihub',
    name: 'Case 2026-114',
    description: '',
    instructions: '',
    owner: { id: 'u_42', name: 'Ann', active: true },
    memberCount: 0,
    members: [],
    usage: { items: storedItems.length, bytes: 0 },
    role: 'owner',
    permissions: {
      canUse: true,
      canEdit: true,
      canShare: true,
      canDelete: true,
      canTransfer: true,
      isOwner: true
    },
    items: storedItems
  };
}

function renderPage() {
  return render(
    <MemoryRouter initialEntries={[`/projects/${PROJECT_ID}`]}>
      <Routes>
        <Route path="/projects/:projectId" element={<ProjectPage />} />
      </Routes>
    </MemoryRouter>
  );
}

/** Search in the dialog and tick hits 1..count of page 1. */
async function searchAndSelect(dialog, count) {
  const query = await within(dialog).findByRole('searchbox', {
    name: 'Search documents in iFinder'
  });
  fireEvent.change(query, { target: { value: 'rahmenvertrag' } });
  fireEvent.click(within(dialog).getByRole('button', { name: 'Search' }));
  await waitFor(() =>
    expect(
      within(dialog)
        .getAllByRole('option')
        .filter(option => option.closest('[aria-multiselectable]')).length
    ).toBeGreaterThan(count)
  );
  const options = within(dialog)
    .getAllByRole('option')
    .filter(option => option.closest('[aria-multiselectable]'));
  for (let index = 1; index <= count; index += 1) fireEvent.click(options[index]);
}

describe('project page: adding documents from iFinder (S6c)', () => {
  let browserApi;

  beforeEach(() => {
    jest.clearAllMocks();
    invalidateProjectsConfig();
    invalidateProjectsList();
    sessionStorage.clear();
    storedItems = [];
    browserApi = require('./helpers/ifinderBrowserApiMock').sharedIFinderBrowserApiMock();
    browserApi.__control.reset();
    mockApi.fetchProject.mockImplementation(() => Promise.resolve(projectNow()));
    mockApi.fetchProjectsConfig.mockResolvedValue(CONFIG);
    mockApi.deleteProjectItem.mockImplementation((projectId, itemId) => {
      storedItems = storedItems.filter(item => item.id !== itemId);
      return Promise.resolve();
    });
  });

  test('Given an empty project, then "Search iFinder" opens the add dialog on the one iFinder tab', async () => {
    renderPage();
    fireEvent.click(await screen.findByRole('button', { name: 'Search iFinder' }));
    const dialog = await screen.findByRole('dialog');
    const tab = within(dialog).getByRole('tab', { name: 'iFinder' });
    expect(tab).toHaveAttribute('aria-selected', 'true');
    // One iFinder tab: the old "iFinder document" and "iFinder search" tabs are gone.
    const names = within(dialog)
      .getAllByRole('tab')
      .map(candidate => candidate.textContent);
    expect(names.filter(name => /ifinder/i.test(name))).toEqual(['iFinder']);
    expect(
      within(dialog).getByRole('heading', { name: 'Add documents to Case 2026-114' })
    ).toBeInTheDocument();
    expect(await within(dialog).findByTestId('ifinder-item-tab')).toBeInTheDocument();
  });

  test('Given 2 selected documents, when the dialog is closed, then it asks "Discard 2 selected documents?"', async () => {
    renderPage();
    fireEvent.click(await screen.findByRole('button', { name: 'Search iFinder' }));
    const dialog = await screen.findByRole('dialog');
    await searchAndSelect(dialog, 2);
    // The iFinder tab has no Cancel button: Escape closes the dialog.
    fireEvent.keyDown(window, { key: 'Escape' });
    const question = await screen.findByRole('alertdialog');
    expect(question).toHaveTextContent('Discard 2 selected documents?');
    fireEvent.click(within(question).getByRole('button', { name: 'Keep editing' }));
    expect(screen.getByRole('dialog')).toBe(dialog);
    expect(within(dialog).getByRole('button', { name: 'Review and add (2)' })).toBeInTheDocument();
  });

  test('Given a full add, then the dialog closes, the heading has focus, the banner is announced, the rows say "New", and Undo removes exactly those', async () => {
    storedItems = [EARLIER_ITEM];
    const chosen = PAGE1.items.slice(1, 3);
    const created = chosen.map(itemFor);
    browserApi.__control.resolveNext('addProjectItems', {
      items: created,
      added: chosen.map(hit => hit.documentId),
      alreadyMember: [],
      skipped: []
    });
    renderPage();
    fireEvent.click(await screen.findByRole('button', { name: 'Add documents' }));
    const dialog = await screen.findByRole('dialog');
    // "Add documents" opens on the first tab; the iFinder tab is one of them.
    fireEvent.click(within(dialog).getByRole('tab', { name: 'iFinder' }));
    await searchAndSelect(dialog, 2);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Review and add (2)' }));
    // The server holds the new items once the add has answered.
    storedItems = [EARLIER_ITEM, ...created];
    fireEvent.click(await within(dialog).findByRole('button', { name: 'Add 2 documents' }));

    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    const heading = screen.getByRole('heading', { name: 'Documents' });
    await waitFor(() => expect(heading).toHaveFocus());
    expect(mockAnnounce).toHaveBeenCalledWith('2 documents added from iFinder');
    const banner = screen.getByTestId('ifinder-added-banner');
    expect(banner).toHaveTextContent('2 documents added from iFinder');
    // Not a live region: the announcer said it once (K15).
    expect(banner).not.toHaveAttribute('role');
    expect(banner).not.toHaveAttribute('aria-live');

    await screen.findByText(chosen[0].title);
    const badges = screen.getAllByText('New');
    expect(badges).toHaveLength(2);
    badges.forEach(badge =>
      expect(created.map(item => item.id)).toContain(
        badge.closest('[data-item-id]').getAttribute('data-item-id')
      )
    );
    expect(screen.getByText('Supplier portal').closest('[data-item-id]')).not.toHaveTextContent(
      'New'
    );

    // No timeout: the banner is still there much later.
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 50));
    });
    expect(screen.getByTestId('ifinder-added-banner')).toBeInTheDocument();

    fireEvent.click(within(banner).getByRole('button', { name: 'Undo' }));
    await waitFor(() => expect(mockApi.deleteProjectItem).toHaveBeenCalledTimes(2));
    expect(mockApi.deleteProjectItem.mock.calls).toEqual([
      [PROJECT_ID, 'itm_new0'],
      [PROJECT_ID, 'itm_new1']
    ]);
    await waitFor(() => expect(screen.queryByTestId('ifinder-added-banner')).toBeNull());
    expect(mockAnnounce).toHaveBeenCalledWith('2 documents removed again.');
    expect(await screen.findByText('Supplier portal')).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByText(chosen[0].title)).toBeNull());
    expect(heading).toHaveFocus();
  });

  test('Given Undo that could not remove one item, then the banner says so and keeps Undo for it', async () => {
    const chosen = PAGE1.items.slice(1, 3);
    const created = chosen.map(itemFor);
    browserApi.__control.resolveNext('addProjectItems', {
      items: created,
      added: chosen.map(hit => hit.documentId),
      alreadyMember: [],
      skipped: []
    });
    renderPage();
    fireEvent.click(await screen.findByRole('button', { name: 'Search iFinder' }));
    const dialog = await screen.findByRole('dialog');
    await searchAndSelect(dialog, 2);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Review and add (2)' }));
    storedItems = [...created];
    fireEvent.click(await within(dialog).findByRole('button', { name: 'Add 2 documents' }));
    const banner = await screen.findByTestId('ifinder-added-banner');
    mockApi.deleteProjectItem.mockImplementation((projectId, itemId) => {
      if (itemId === 'itm_new1') return Promise.reject(new Error('nope'));
      storedItems = storedItems.filter(item => item.id !== itemId);
      return Promise.resolve();
    });
    fireEvent.click(within(banner).getByRole('button', { name: 'Undo' }));
    await waitFor(() =>
      expect(screen.getByTestId('ifinder-added-banner')).toHaveTextContent(
        '1 document could not be removed.'
      )
    );
    expect(mockAnnounce).toHaveBeenCalledWith('1 document removed again.');
    mockApi.deleteProjectItem.mockClear();
    mockApi.deleteProjectItem.mockResolvedValue(undefined);
    fireEvent.click(
      within(screen.getByTestId('ifinder-added-banner')).getByRole('button', { name: 'Undo' })
    );
    await waitFor(() => expect(mockApi.deleteProjectItem).toHaveBeenCalledTimes(1));
    expect(mockApi.deleteProjectItem).toHaveBeenCalledWith(PROJECT_ID, 'itm_new1');
  });

  test('Given the banner, when it is dismissed, then it goes and the heading has focus', async () => {
    const chosen = PAGE1.items.slice(1, 2);
    const created = chosen.map(itemFor);
    browserApi.__control.resolveNext('addProjectItems', {
      items: created,
      added: chosen.map(hit => hit.documentId),
      alreadyMember: [],
      skipped: []
    });
    renderPage();
    fireEvent.click(await screen.findByRole('button', { name: 'Search iFinder' }));
    const dialog = await screen.findByRole('dialog');
    await searchAndSelect(dialog, 1);
    storedItems = [...created];
    fireEvent.click(within(dialog).getByRole('button', { name: 'Add now' }));
    const banner = await screen.findByTestId('ifinder-added-banner');
    expect(banner).toHaveTextContent('1 document added from iFinder');
    fireEvent.click(within(banner).getByRole('button', { name: 'Dismiss' }));
    expect(screen.queryByTestId('ifinder-added-banner')).toBeNull();
    expect(screen.getByRole('heading', { name: 'Documents' })).toHaveFocus();
    expect(screen.queryByText('New')).toBeNull();
  });
});
