// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * `/projects/:projectId` (#1036, slice 5): the owner edits the settings
 * (only what changed is sent), sees each item's status with the spec's
 * messages and the provenance of picked items, uploads several files (one
 * request each), pins, and deletes with confirmation; a *user* member sees
 * everything read-only; an editor listed by name may leave; a project whose
 * owner is gone shows the read-only banner; the chat list filters to "mine".
 */
import { act, render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import '@testing-library/jest-dom';
import { MemoryRouter, Route, Routes, useLocation, useNavigate } from 'react-router-dom';

const mockApi = {
  fetchProject: jest.fn(),
  fetchProjects: jest.fn(),
  fetchProjectsConfig: jest.fn(),
  fetchProjectChats: jest.fn(),
  updateProject: jest.fn(),
  deleteProject: jest.fn(),
  updateProjectItem: jest.fn(),
  refreshProjectItem: jest.fn(),
  deleteProjectItem: jest.fn(),
  addProjectItem: jest.fn(),
  uploadProjectItem: jest.fn(),
  fetchProjectItemText: jest.fn(),
  fetchPickerPages: jest.fn(),
  addProjectItems: jest.fn(),
  checkPickerUrl: jest.fn(),
  fetchPickerCloudProviders: jest.fn(),
  updateProjectMembers: jest.fn(),
  fetchProjectShareTargets: jest.fn(),
  transferProject: jest.fn(),
  publishProject: jest.fn(),
  addCatalogProject: jest.fn(),
  removeCatalogProject: jest.fn(),
  fetchProjectCatalog: jest.fn()
};
jest.mock('../../../client/src/api', () =>
  Object.assign(
    {
      // The list store reads `fetchProjectList`; these tests drive it through `fetchProjects`.
      fetchProjectList: (...args) =>
        Promise.resolve(mockApi.fetchProjects(...args)).then(items => ({ items, warnings: [] }))
    },
    Object.fromEntries(
      [
        'fetchProject',
        'fetchProjects',
        'fetchProjectCatalog',
        'fetchProjectsConfig',
        'fetchProjectChats',
        'updateProject',
        'deleteProject',
        'updateProjectItem',
        'refreshProjectItem',
        'deleteProjectItem',
        'addProjectItem',
        'uploadProjectItem',
        'fetchProjectItemText',
        'fetchPickerPages',
        'addProjectItems',
        'checkPickerUrl',
        'fetchPickerCloudProviders',
        'updateProjectMembers',
        'fetchProjectShareTargets',
        'transferProject',
        'publishProject',
        'addCatalogProject',
        'removeCatalogProject'
      ].map(name => [name, (...args) => mockApi[name](...args)])
    )
  )
);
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

const mockT = (key, defaultOrOptions, maybeOptions) => {
  const options = typeof defaultOrOptions === 'object' ? defaultOrOptions : maybeOptions || {};
  const text = typeof defaultOrOptions === 'string' ? defaultOrOptions : key;
  return Object.entries(options).reduce(
    (out, [name, value]) => out.replaceAll(`{{${name}}}`, value),
    text
  );
};
const mockI18n = { t: mockT, i18n: { language: 'en-GB' } };
jest.mock('react-i18next', () => ({ useTranslation: () => mockI18n }));
// The start page's chat input (covered in app-chat-starter.test.jsx) needs
// the whole chat stack; a field stands in for it here.
jest.mock('../../../client/src/features/chat/components/AppChatStarter', () => ({
  __esModule: true,
  default: ({ app }) => <textarea aria-label={`Message ${app?.id}`} />
}));

const ProjectPage = require('../../../client/src/features/projects/pages/ProjectPage').default;
const ProjectSettingsCard =
  require('../../../client/src/features/projects/components/ProjectSettingsCard').default;
const {
  invalidateProjectsConfig,
  invalidateProjectsList,
  useMyProjects
} = require('../../../client/src/features/projects/hooks/useProjects');

const CONFIG = {
  enabled: true,
  userProjects: { enabled: true, canCreate: true, canShare: true, maxProjects: 20, used: 1 },
  limits: { maxFiles: 25, maxFileBytes: 20971520, maxProjectBytes: 209715200 },
  sharing: { allowUsers: true, allowGroups: true, allowEveryone: false },
  kinds: [
    { id: 'upload', name: { en: 'Upload' }, picker: { type: 'upload' } },
    { id: 'url', name: { en: 'Web page (URL)' }, picker: { type: 'url' } }
  ],
  upload: { available: true, accept: ['.pdf'], summary: 'PDF' }
};

const ITEMS = [
  {
    id: 'itm_ready',
    kind: 'office365',
    name: 'Lease.pdf',
    status: 'ready',
    pinned: false,
    text: { tokens: 1200 },
    provenance: { origin: 'picked', source: { site: 'OneDrive / SharePoint' } },
    snapshotAt: '2026-10-12T08:00:00Z'
  },
  {
    id: 'itm_failed',
    kind: 'upload',
    name: 'scan.pdf',
    status: 'failed',
    error: { code: 'NO_TEXT', message: 'no text' },
    provenance: { origin: 'uploaded' }
  }
];

const OWNER_PERMISSIONS = {
  canUse: true,
  canEdit: true,
  canShare: true,
  canDelete: true,
  canTransfer: true,
  isOwner: true,
  readOnly: false
};

function makeProject(overrides = {}) {
  return {
    id: 'prj_a',
    ownership: 'user',
    name: 'Case 2026-114',
    description: 'Tenancy dispute',
    instructions: 'Answer briefly.',
    owner: { id: 'u_17', name: 'Dana', active: true },
    members: [],
    usage: { items: 2, weight: 2, bytes: 1000 },
    items: ITEMS,
    role: 'owner',
    permissions: OWNER_PERMISSIONS,
    ...overrides
  };
}

function LocationProbe() {
  const location = useLocation();
  return (
    <>
      <div data-testid="location">{location.pathname}</div>
      <div data-testid="location-notice">{location.state?.notice || ''}</div>
    </>
  );
}

// In-app navigation the way Back/Forward moves the router: the page stays
// mounted, only `:projectId` changes.
const mockRouter = { navigate: null };
function NavigationProbe() {
  mockRouter.navigate = useNavigate();
  return null;
}

// A consumer of the shared project list, as the list page and the chat's
// project labels are.
function ListProbe() {
  const { projects } = useMyProjects();
  return <div data-testid="list-probe">{projects.map(project => project.name).join('|')}</div>;
}

function renderPage({ withList = false } = {}) {
  return render(
    <MemoryRouter initialEntries={['/projects/prj_a']}>
      <Routes>
        <Route path="/projects/:projectId" element={<ProjectPage />} />
        <Route path="*" element={<LocationProbe />} />
      </Routes>
      <NavigationProbe />
      {withList && <ListProbe />}
    </MemoryRouter>
  );
}

/** Open the settings dialog from the side panel's Instructions row. */
async function openSettings() {
  fireEvent.click(await screen.findByRole('button', { name: 'Edit instructions' }));
  return screen.getByRole('dialog', { name: 'Settings' });
}

/** A field of the open settings dialog. */
const field = label => within(screen.getByRole('dialog')).getByLabelText(label);

/** A promise the test settles. */
function deferred() {
  let resolve;
  const promise = new Promise(settle => {
    resolve = settle;
  });
  return { promise, resolve };
}

beforeEach(() => {
  Object.values(mockApi).forEach(fn => fn.mockReset());
  mockApi.fetchProjectsConfig.mockResolvedValue(CONFIG);
  mockApi.fetchProjects.mockResolvedValue([]);
  mockApi.fetchProjectCatalog.mockResolvedValue({ enabled: false, items: [] });
  mockApi.fetchProjectChats.mockResolvedValue({
    items: [
      {
        id: 'chat-1',
        title: 'Notice period',
        appId: 'chat',
        lastMessageAt: '2026-10-20T10:00:00Z',
        owner: { mine: true }
      }
    ],
    nextCursor: null,
    total: 1
  });
  invalidateProjectsList();
  invalidateProjectsConfig();
});

describe('ProjectPage – owner', () => {
  test('shows the items with status, provenance, usage and chats', async () => {
    mockApi.fetchProject.mockResolvedValue(makeProject());
    renderPage();

    expect(await screen.findByText('Lease.pdf')).toBeInTheDocument();
    expect(screen.getByText('Picked from OneDrive / SharePoint')).toBeInTheDocument();
    expect(screen.getByText('text taken 12 Oct 2026')).toBeInTheDocument();
    expect(screen.getByText(/Run it through OCR/)).toBeInTheDocument();
    // A failed upload has no source to read again: the file has to be added
    // anew, so no Retry (the server would refuse the refresh).
    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
    // A picked, ready document can be read again from its source.
    expect(screen.getByRole('button', { name: 'Refresh' })).toBeInTheDocument();
    // One meter for both limits (UI brief 16): the items carry their unit now.
    expect(await screen.findByText('2 of 25 items')).toBeInTheDocument();
    expect(await screen.findByText('Notice period')).toHaveAttribute('href', '/apps/chat/c/chat-1');
    expect(screen.queryByTestId('project-read-only')).not.toBeInTheDocument();
  });

  test('offers a chat field above the chats, and lists the chats above the documents', async () => {
    mockApi.fetchProject.mockResolvedValue(makeProject());
    renderPage();
    await screen.findByText('Lease.pdf');

    const composer = screen.getByTestId('project-chat-composer');
    expect(composer).toHaveAccessibleName('New chat in Case 2026-114');
    // The start page's chat input, for the project's app.
    expect(within(composer).getByRole('textbox', { name: 'Message chat' })).toBeInTheDocument();
    // Starting a chat is not in the header any more.
    expect(screen.getAllByRole('button', { name: 'New chat' })).toHaveLength(1);
    expect(composer).toContainElement(screen.getByRole('button', { name: 'New chat' }));
    // Chats come first, so many documents cannot push them down.
    const chats = screen.getByRole('heading', { name: 'Chats' });
    const documents = screen.getByRole('heading', { name: 'Documents' });
    expect(composer.compareDocumentPosition(chats) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(
      chats.compareDocumentPosition(documents) & Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
  });

  test('pages a long chat list instead of growing the page', async () => {
    const chat = index => ({
      id: `chat-${index}`,
      title: `Chat ${index}`,
      appId: 'chat',
      lastMessageAt: '2026-10-20T10:00:00Z',
      owner: { mine: true }
    });
    mockApi.fetchProject.mockResolvedValue(makeProject());
    mockApi.fetchProjectChats.mockImplementation(async (_id, { cursor }) =>
      cursor === '10'
        ? { items: [chat(11), chat(12)], nextCursor: null, total: 12 }
        : { items: Array.from({ length: 10 }, (_, i) => chat(i + 1)), nextCursor: '10', total: 12 }
    );
    renderPage();

    expect(await screen.findByText('Chat 1')).toBeInTheDocument();
    expect(screen.queryByText('Chat 11')).not.toBeInTheDocument();
    expect(screen.getByText('Chats 1–10 of 12')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Next page' }));

    expect(await screen.findByText('Chat 11')).toBeInTheDocument();
    expect(screen.queryByText('Chat 1')).not.toBeInTheDocument();
    expect(screen.getByText('Chats 11–12 of 12')).toBeInTheDocument();
    expect(mockApi.fetchProjectChats).toHaveBeenLastCalledWith('prj_a', {
      filter: 'all',
      limit: 10,
      cursor: '10'
    });

    // Another filter starts again at the first page.
    fireEvent.click(screen.getByRole('button', { name: 'My chats' }));
    await waitFor(() =>
      expect(mockApi.fetchProjectChats).toHaveBeenLastCalledWith('prj_a', {
        filter: 'mine',
        limit: 10,
        cursor: null
      })
    );
  });

  test('shows no pager while the chats fit one page', async () => {
    mockApi.fetchProject.mockResolvedValue(makeProject());
    renderPage();
    await screen.findByText('Notice period');
    expect(screen.queryByRole('button', { name: 'Next page' })).not.toBeInTheDocument();
  });

  test('a long document list scrolls inside its card', async () => {
    const many = Array.from({ length: 8 }, (_, index) => ({
      id: `itm_${index}`,
      kind: 'upload',
      name: `file-${index}.md`,
      status: 'ready',
      pinned: false,
      text: { tokens: 10 },
      provenance: { origin: 'uploaded' }
    }));
    mockApi.fetchProject.mockResolvedValue({ ...makeProject(), items: many });
    renderPage();
    await screen.findByText('file-0.md');
    expect(screen.getByTestId('project-items-scroll')).toHaveClass('overflow-y-auto');
  });

  test('saves only the changed settings', async () => {
    mockApi.fetchProject.mockResolvedValue(makeProject());
    mockApi.updateProject.mockResolvedValue(makeProject({ instructions: 'Answer in German.' }));
    renderPage();

    // The side panel shows the instructions; they are edited in a dialog.
    const panel = await screen.findByTestId('project-side-panel');
    expect(within(panel).getByText('Answer briefly.')).toBeInTheDocument();
    await openSettings();
    const instructions = field('Instructions');
    fireEvent.change(instructions, { target: { value: 'Answer in German.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() =>
      expect(mockApi.updateProject).toHaveBeenCalledWith('prj_a', {
        instructions: 'Answer in German.'
      })
    );
    expect(await screen.findByText('Saved.')).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  test('sets and clears the default app of the project', async () => {
    mockApi.fetchProject.mockResolvedValue(makeProject({ defaultAppId: 'chat' }));
    mockApi.updateProject.mockResolvedValue(makeProject());
    renderPage();

    fireEvent.click(await screen.findByRole('button', { name: 'Change default app' }));
    const select = field('Default app');
    // The dialog opens on the field the row is about.
    expect(select).toHaveFocus();
    expect(select).toHaveValue('chat');
    fireEvent.change(select, { target: { value: '' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    // "No default" is how the server is told to clear it.
    await waitFor(() =>
      expect(mockApi.updateProject).toHaveBeenCalledWith('prj_a', { defaultAppId: null })
    );
  });

  test('a save still out for the previous project never replaces the one on screen', async () => {
    const projectB = makeProject({ id: 'prj_b', name: 'Team wiki', instructions: 'Be terse.' });
    mockApi.fetchProject.mockImplementation(id =>
      Promise.resolve(id === 'prj_b' ? projectB : makeProject())
    );
    const save = deferred();
    mockApi.updateProject.mockReturnValue(save.promise);
    renderPage();

    await openSettings();
    fireEvent.change(field('Instructions'), {
      target: { value: 'Answer in German.' }
    });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(mockApi.updateProject).toHaveBeenCalledWith('prj_a', expect.any(Object));

    // Back/Forward to project B while A's save is out.
    await act(async () => {
      mockRouter.navigate('/projects/prj_b');
    });
    expect(await screen.findByRole('heading', { name: 'Team wiki' })).toBeInTheDocument();

    await act(async () => {
      save.resolve(makeProject({ instructions: 'Answer in German.' }));
    });
    expect(screen.getByRole('heading', { name: 'Team wiki' })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Case 2026-114' })).toBeNull();
    await openSettings();
    expect(field('Instructions')).toHaveValue('Be terse.');
  });

  test('a saved rename reaches the shared project list', async () => {
    mockApi.fetchProject.mockResolvedValue(makeProject());
    mockApi.fetchProjects
      .mockResolvedValueOnce([makeProject()])
      .mockResolvedValue([makeProject({ name: 'Case 2026-115' })]);
    mockApi.updateProject.mockResolvedValue(makeProject({ name: 'Case 2026-115' }));
    renderPage({ withList: true });
    await waitFor(() =>
      expect(screen.getByTestId('list-probe')).toHaveTextContent('Case 2026-114')
    );

    // Renaming has a row of its own, and its dialog opens on the name.
    fireEvent.click(await screen.findByRole('button', { name: 'Edit name and description' }));
    expect(field('Name')).toHaveFocus();
    fireEvent.change(field('Name'), {
      target: { value: 'Case 2026-115' }
    });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() =>
      expect(screen.getByTestId('list-probe')).toHaveTextContent('Case 2026-115')
    );
    expect(mockApi.fetchProjects).toHaveBeenCalledTimes(2);
  });

  test('follows a refresh until the new snapshot is stored', async () => {
    // A refresh keeps the item `ready` (its old snapshot stays readable) and
    // marks it with `refreshingAt` until the queued job has stored the new one.
    const refreshing = { ...ITEMS[0], refreshingAt: '2026-10-22T09:00:00Z' };
    const refreshed = { ...ITEMS[0], snapshotAt: '2026-10-22T09:00:05Z' };
    mockApi.fetchProject
      .mockResolvedValueOnce(makeProject())
      .mockResolvedValueOnce(makeProject({ items: [refreshing, ITEMS[1]] }))
      .mockResolvedValue(makeProject({ items: [refreshed, ITEMS[1]] }));
    mockApi.refreshProjectItem.mockResolvedValue(refreshing);
    renderPage();

    fireEvent.click(await screen.findByRole('button', { name: 'Refresh' }));
    await waitFor(() =>
      expect(mockApi.refreshProjectItem).toHaveBeenCalledWith('prj_a', 'itm_ready')
    );
    expect(screen.getByText('text taken 12 Oct 2026')).toBeInTheDocument();

    // The page keeps polling while the item is being refreshed.
    expect(
      await screen.findByText('text taken 22 Oct 2026', {}, { timeout: 4000 })
    ).toBeInTheDocument();
    expect(mockApi.fetchProject).toHaveBeenCalledTimes(3);
  });

  test('pins an item in its edit dialog and deletes the project after confirmation', async () => {
    mockApi.fetchProject.mockResolvedValue(makeProject());
    mockApi.updateProjectItem.mockResolvedValue({ ...ITEMS[0], pinned: true });
    mockApi.deleteProject.mockResolvedValue();
    renderPage();

    const row = (await screen.findByText('Lease.pdf')).closest('tr');
    fireEvent.click(within(row).getByRole('button', { name: 'Edit' }));
    fireEvent.change(await screen.findByLabelText('For the AI'), { target: { value: 'pinned' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(mockApi.updateProjectItem).toHaveBeenCalledWith('prj_a', 'itm_ready', {
        pinned: true,
        excludedFromAi: false
      })
    );

    fireEvent.click(screen.getByRole('button', { name: 'Delete project' }));
    const dialog = await screen.findByRole('alertdialog');
    expect(mockApi.deleteProject).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Delete' }));
    await waitFor(() =>
      expect(mockApi.deleteProject).toHaveBeenCalledWith('prj_a', { deleteCollection: false })
    );
    await waitFor(() => expect(screen.getByTestId('location')).toHaveTextContent('/projects'));
  });

  test('deletes the ticked documents after confirmation', async () => {
    let items = [
      ...ITEMS,
      { id: 'itm_keep', kind: 'upload', name: 'keep.pdf', status: 'ready', pinned: false }
    ];
    mockApi.fetchProject.mockImplementation(async () => makeProject({ items }));
    mockApi.deleteProjectItem.mockImplementation(async (_projectId, itemId) => {
      items = items.filter(item => item.id !== itemId);
    });
    renderPage();

    fireEvent.click(await screen.findByLabelText('Select Lease.pdf'));
    fireEvent.click(screen.getByLabelText('Select scan.pdf'));
    const bar = screen.getByTestId('project-item-selection-bar');
    expect(bar).toHaveTextContent('2 documents selected');

    // Nothing goes before the owner confirms; cancelling keeps everything.
    fireEvent.click(within(bar).getByRole('button', { name: 'Delete' }));
    let dialog = await screen.findByRole('alertdialog');
    expect(dialog).toHaveTextContent('Delete 2 documents from the project? This cannot be undone.');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    expect(mockApi.deleteProjectItem).not.toHaveBeenCalled();

    fireEvent.click(within(bar).getByRole('button', { name: 'Delete' }));
    dialog = await screen.findByRole('alertdialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Delete documents' }));

    await waitFor(() => expect(mockApi.deleteProjectItem).toHaveBeenCalledTimes(2));
    expect(mockApi.deleteProjectItem).toHaveBeenNthCalledWith(1, 'prj_a', 'itm_ready');
    expect(mockApi.deleteProjectItem).toHaveBeenNthCalledWith(2, 'prj_a', 'itm_failed');
    await waitFor(() => expect(screen.queryByText('Lease.pdf')).toBeNull());
    expect(screen.queryByText('scan.pdf')).toBeNull();
    expect(screen.getByText('keep.pdf')).toBeInTheDocument();
    expect(screen.queryByTestId('project-item-selection-bar')).toBeNull();
  });

  test('keeps a document that could not be deleted ticked and says why', async () => {
    const gone = { id: 'itm_gone', kind: 'upload', name: 'gone.pdf', status: 'ready' };
    let items = [...ITEMS, gone];
    mockApi.fetchProject.mockImplementation(async () => makeProject({ items }));
    const problem = (status, code, detail) =>
      Object.assign(new Error(detail), {
        status,
        code,
        originalError: { response: { status, data: { code, detail } } }
      });
    mockApi.deleteProjectItem.mockImplementation(async (_projectId, itemId) => {
      if (itemId === 'itm_failed') throw problem(403, 'PERMISSION_DENIED', 'Forbidden');
      // Someone else deleted it meanwhile: it is gone, which is what was asked.
      if (itemId === 'itm_gone') {
        items = items.filter(item => item.id !== itemId);
        throw problem(404, 'ITEM_NOT_FOUND', 'Item not found');
      }
      items = items.filter(item => item.id !== itemId);
    });
    renderPage();

    fireEvent.click(await screen.findByLabelText('Select all items'));
    fireEvent.click(
      within(screen.getByTestId('project-item-selection-bar')).getByRole('button', {
        name: 'Delete'
      })
    );
    const dialog = await screen.findByRole('alertdialog');
    expect(dialog).toHaveTextContent('Delete 3 documents from the project?');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Delete documents' }));

    expect(
      await screen.findByText('1 documents could not be removed: You are not allowed to do this.')
    ).toBeInTheDocument();
    expect(mockApi.deleteProjectItem).toHaveBeenCalledTimes(3);
    await waitFor(() => expect(screen.queryByText('Lease.pdf')).toBeNull());
    expect(screen.queryByText('gone.pdf')).toBeNull();
    expect(screen.getByText('scan.pdf')).toBeInTheDocument();
    expect(screen.getByTestId('project-item-selection-bar')).toHaveTextContent(
      '1 documents selected'
    );
    expect(screen.getByLabelText('Select scan.pdf')).toBeChecked();
  });

  test('uploads several files one by one and shows a quota refusal', async () => {
    mockApi.fetchProject.mockResolvedValue(makeProject());
    mockApi.uploadProjectItem
      .mockResolvedValueOnce({ id: 'itm_new', status: 'pending' })
      .mockRejectedValueOnce(
        Object.assign(new Error('quota'), {
          originalError: {
            response: { status: 413, data: { details: { code: 'QUOTA_FILES', limit: 25 } } }
          }
        })
      );
    renderPage();

    fireEvent.click(await screen.findByRole('button', { name: 'Add documents' }));
    const dialog = await screen.findByRole('dialog');
    // Kinds the installation does not offer are hidden for users.
    expect(within(dialog).queryByRole('tab', { name: 'iFinder document' })).not.toBeInTheDocument();
    const a = new File(['%PDF'], 'a.pdf', { type: 'application/pdf' });
    const b = new File(['%PDF'], 'b.pdf', { type: 'application/pdf' });
    fireEvent.change(within(dialog).getByLabelText('File'), { target: { files: [a, b] } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Add' }));

    await waitFor(() => expect(mockApi.uploadProjectItem).toHaveBeenCalledTimes(2));
    expect(mockApi.uploadProjectItem).toHaveBeenNthCalledWith(1, 'prj_a', {
      file: a,
      name: undefined,
      pinned: false
    });
    expect(
      await within(dialog).findByText(
        'b.pdf: This project already holds 25 items, the most it may hold.'
      )
    ).toBeInTheDocument();

    // Add again: only the file that failed goes out — no second copy of a.pdf.
    mockApi.uploadProjectItem.mockResolvedValueOnce({ id: 'itm_b', status: 'pending' });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Add' }));
    await waitFor(() => expect(mockApi.uploadProjectItem).toHaveBeenCalledTimes(3));
    expect(mockApi.uploadProjectItem.mock.calls[2][1].file).toBe(b);
  });
});

describe('ProjectPage – documents linked from other projects', () => {
  const SOURCE = makeProject({
    id: 'prj_docs',
    name: 'Delivery docs',
    items: [
      { id: 'itm_install', kind: 'upload', name: 'Install.md', status: 'ready' },
      { id: 'itm_ops', kind: 'upload', name: 'Operations.md', status: 'ready' }
    ]
  });

  test('links the ticked documents of another project', async () => {
    const config = {
      ...CONFIG,
      kinds: [
        ...CONFIG.kinds,
        { id: 'project-item', name: { en: 'From another project' }, picker: { type: 'project' } }
      ]
    };
    mockApi.fetchProjectsConfig.mockResolvedValue(config);
    mockApi.fetchProject.mockImplementation(async id =>
      id === 'prj_docs'
        ? SOURCE
        : makeProject({
            items: [
              {
                id: 'itm_link',
                kind: 'project-item',
                name: 'Install.md',
                status: 'ready',
                ref: { projectId: 'prj_docs', itemId: 'itm_install' },
                provenance: { origin: 'linked', source: { site: 'Delivery docs' } },
                link: { state: 'forbidden' }
              }
            ]
          })
    );
    mockApi.fetchProjects.mockResolvedValue([
      makeProject({ items: undefined }),
      { ...SOURCE, items: undefined, role: 'user' }
    ]);
    mockApi.addProjectItem.mockResolvedValue({ id: 'itm_new', kind: 'project-item' });
    renderPage();

    // A link the viewer may not read says so.
    expect(await screen.findByText('No access')).toBeInTheDocument();
    expect(screen.getByText('Linked from Delivery docs')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Add documents' }));
    fireEvent.click(await screen.findByRole('tab', { name: 'From another project' }));
    // Only the other project is offered, in a list with a search.
    const list = await screen.findByRole('listbox', { name: 'Choose a project…' });
    expect(
      within(list)
        .getAllByRole('option')
        .map(option => option.textContent)
    ).toEqual(['Delivery docs']);
    const search = screen.getByRole('combobox', { name: 'Choose a project…' });
    fireEvent.change(search, { target: { value: 'nothing like it' } });
    expect(within(list).queryByRole('option')).toBeNull();
    fireEvent.change(search, { target: { value: 'delivery' } });
    fireEvent.click(within(list).getByRole('option', { name: 'Delivery docs' }));

    // The picked project replaces the list, with a way back to it.
    const dialog = screen.getByRole('dialog');
    expect(within(dialog).queryByRole('listbox')).toBeNull();
    // The focus follows: the search it was in is gone.
    expect(within(dialog).getByRole('button', { name: 'Change' })).toHaveFocus();
    // The document linked already cannot be ticked again, and says so in its
    // name (a text badge, not a dimmed row; S6b PR 1).
    const linked = await within(dialog).findByRole('checkbox', { name: /Install\.md/ });
    expect(linked).toBeDisabled();
    expect(linked).toBeChecked();
    expect(linked).toHaveAccessibleName('Install.md Already linked');
    expect(within(dialog).getByRole('checkbox', { name: /Operations\.md/ })).toHaveAccessibleName(
      expect.not.stringMatching(/Already linked/)
    );
    expect(dialog.querySelector('.opacity-60')).toBeNull();
    fireEvent.click(within(dialog).getByRole('checkbox', { name: /Operations\.md/ }));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Link 1 documents' }));

    await waitFor(() =>
      expect(mockApi.addProjectItem).toHaveBeenCalledWith('prj_a', {
        kind: 'project-item',
        ref: { projectId: 'prj_docs', itemId: 'itm_ops' },
        pinned: false
      })
    );
  });
});

// S6b PR 1: the add dialog moves focus to the Documents heading once it has
// closed after an add (frontend concept 1.9); the heading takes focus from
// script and stays out of the Tab order.
describe('ProjectPage – the Documents heading as a focus target', () => {
  test('Given the project page, then #project-items-title can be focused from script and is not in the Tab order', async () => {
    mockApi.fetchProject.mockResolvedValue(makeProject());
    const user = userEvent.setup();
    renderPage();
    const heading = await screen.findByRole('heading', { level: 2, name: 'Documents' });
    expect(heading).toHaveAttribute('id', 'project-items-title');
    expect(heading).toHaveAttribute('tabindex', '-1');
    // The section is still named by it.
    expect(document.querySelector('[aria-labelledby="project-items-title"]')).not.toBeNull();

    act(() => heading.focus());
    expect(heading).toHaveFocus();
    // A visible ring for keyboard users, in both themes.
    expect(heading).toHaveClass('focus-visible:ring-2', 'focus-visible:ring-offset-surface');

    // Tabbing through the whole page never lands on it.
    act(() => document.body.focus());
    const stops = new Set();
    for (let step = 0; step < 80; step += 1) {
      await user.tab();
      stops.add(document.activeElement);
    }
    // The walk did reach the page's controls around it.
    expect(stops.size).toBeGreaterThan(3);
    expect(stops.has(heading)).toBe(false);
  });
});

describe('ProjectPage – the catalog', () => {
  test('an owner publishes after confirming, while the catalog is on', async () => {
    mockApi.fetchProjectsConfig.mockResolvedValue({ ...CONFIG, sharing: { allowCatalog: true } });
    mockApi.fetchProject.mockResolvedValue(makeProject());
    mockApi.publishProject.mockResolvedValue(makeProject());
    renderPage();

    fireEvent.click(await screen.findByRole('button', { name: 'Publish to the catalog' }));
    const dialog = await screen.findByRole('alertdialog');
    expect(within(dialog).getByText(/do not see the members’ chats/)).toBeInTheDocument();
    expect(mockApi.publishProject).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Publish to the catalog' }));
    await waitFor(() => expect(mockApi.publishProject).toHaveBeenCalledWith('prj_a', true));
  });

  test('offers publishing only with the sharing permission', async () => {
    mockApi.fetchProjectsConfig.mockResolvedValue({
      ...CONFIG,
      userProjects: { ...CONFIG.userProjects, canShare: false },
      sharing: { allowCatalog: true }
    });
    mockApi.fetchProject.mockResolvedValue(makeProject());
    renderPage();
    await screen.findByText('Lease.pdf');
    expect(screen.queryByRole('button', { name: 'Publish to the catalog' })).toBeNull();
  });

  test('says a published project is hidden while the catalog is off, and an admin takes it out', async () => {
    mockApi.fetchProject.mockResolvedValue(
      makeProject({
        role: 'admin',
        catalog: { publishedAt: '2026-10-20T10:00:00Z' },
        permissions: { ...OWNER_PERMISSIONS, canEdit: false, canShare: false, isOwner: false }
      })
    );
    mockApi.publishProject.mockResolvedValue(makeProject());
    renderPage();
    expect(await screen.findByText(/the catalog is switched off/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Take out of the catalog' }));
    await waitFor(() => expect(mockApi.publishProject).toHaveBeenCalledWith('prj_a', false));
  });

  test('offers no catalog while it is off', async () => {
    mockApi.fetchProject.mockResolvedValue(makeProject());
    renderPage();
    await screen.findByText('Lease.pdf');
    expect(screen.queryByRole('button', { name: 'Publish to the catalog' })).toBeNull();
  });

  test('someone from the catalog adds it and sees only their own chats', async () => {
    mockApi.fetchProjectsConfig.mockResolvedValue({ ...CONFIG, sharing: { allowCatalog: true } });
    mockApi.fetchProject.mockResolvedValue(
      makeProject({
        role: 'catalog',
        subscribed: false,
        audience: { everyone: false, catalog: true },
        catalog: { publishedAt: '2026-10-20T10:00:00Z' },
        members: undefined,
        memberCount: 2,
        permissions: {
          canUse: true,
          canEdit: false,
          canShare: false,
          canDelete: false,
          canTransfer: false,
          readsAllChats: false,
          canHoldChats: true,
          isOwner: false,
          readOnly: false
        }
      })
    );
    mockApi.addCatalogProject.mockResolvedValue({});
    renderPage();

    expect(await screen.findByText('From the catalog')).toBeInTheDocument();
    expect(screen.getByText('Published')).toBeInTheDocument();
    // Chats run inside it for them, privately: the composer starts one in the project, and the
    // card lists their own chats only, without the all/mine switch.
    const composer = screen.getByTestId('project-chat-composer');
    expect(within(composer).getByText(/Only you can read this chat/)).toBeInTheDocument();
    expect(await screen.findByRole('heading', { name: 'Chats' })).toBeInTheDocument();
    expect(await screen.findByText('Notice period')).toBeInTheDocument();
    expect(screen.getByText(/Only you can read them/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'All chats' })).toBeNull();
    expect(screen.queryByText(/by you/)).toBeNull();
    expect(mockApi.fetchProjectChats).toHaveBeenCalledWith(
      'prj_a',
      expect.objectContaining({ filter: 'all' })
    );
    expect(screen.queryByRole('button', { name: 'Publish to the catalog' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Add to my projects' }));
    await waitFor(() => expect(mockApi.addCatalogProject).toHaveBeenCalledWith('prj_a'));
  });

  test('an admin project available to everyone is added and chatted with attached', async () => {
    mockApi.fetchProjectsConfig.mockResolvedValue({ ...CONFIG, sharing: { allowCatalog: true } });
    const adminProject = makeProject({
      id: 'policies',
      ownership: 'admin',
      name: { en: 'Company policies' },
      owner: undefined,
      members: undefined,
      role: 'catalog',
      published: true,
      subscribed: true,
      permissions: {
        canUse: true,
        canEdit: false,
        canShare: false,
        canDelete: false,
        canTransfer: false,
        readsAllChats: false,
        canHoldChats: false,
        isOwner: false,
        readOnly: true
      }
    });
    mockApi.fetchProject.mockResolvedValue(adminProject);
    mockApi.removeCatalogProject.mockResolvedValue({});
    renderPage();

    expect(await screen.findByText(/the administrators keep it up to date/)).toBeInTheDocument();
    // A chat with it attached starts here; none runs inside it, and the chats that use it are listed.
    expect(screen.getByTestId('project-chat-composer')).toBeInTheDocument();
    expect(await screen.findByRole('heading', { name: 'Chats' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Remove from my projects' }));
    await waitFor(() => expect(mockApi.removeCatalogProject).toHaveBeenCalledWith('policies'));
  });
});

describe('ProjectPage – transfer ownership', () => {
  async function pickNewOwner() {
    fireEvent.click(await screen.findByRole('button', { name: 'Transfer ownership' }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.change(within(dialog).getByRole('searchbox'), { target: { value: 'ben' } });
    fireEvent.click(await within(dialog).findByRole('button', { name: /Ben Baker/ }));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Transfer to Ben Baker' }));
    return dialog;
  }

  beforeEach(() => {
    mockApi.fetchProject.mockResolvedValue(makeProject());
    mockApi.fetchProjectShareTargets.mockResolvedValue({
      users: [{ id: 'u_ben', name: 'Ben Baker', email: 'ben@example.com' }],
      groups: []
    });
  });

  test('asks again and explains the transfer before anything is sent', async () => {
    renderPage();
    const dialog = await pickNewOwner();

    expect(
      within(dialog).getByRole('heading', { name: 'Transfer “Case 2026-114” to Ben Baker?' })
    ).toBeInTheDocument();
    expect(within(dialog).getByText(/Ben Baker becomes the owner/)).toBeInTheDocument();
    expect(within(dialog).getByText(/You are no longer the owner/)).toBeInTheDocument();
    expect(mockApi.transferProject).not.toHaveBeenCalled();

    // Back returns to the choice, still without a request.
    fireEvent.click(within(dialog).getByRole('button', { name: 'Back' }));
    expect(within(dialog).getByRole('button', { name: 'Transfer to Ben Baker' })).toBeEnabled();
    expect(mockApi.transferProject).not.toHaveBeenCalled();
  });

  test('an administrator who handed the project over goes back to the list', async () => {
    // The server still shows the project to a full admin, for compliance.
    mockApi.transferProject.mockResolvedValue(
      makeProject({
        owner: { name: 'Ben Baker', active: true },
        role: 'admin',
        permissions: { ...OWNER_PERMISSIONS, canEdit: false, isOwner: false }
      })
    );
    renderPage();
    const dialog = await pickNewOwner();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Yes, transfer ownership' }));

    await waitFor(() => expect(mockApi.transferProject).toHaveBeenCalledWith('prj_a', 'u_ben'));
    await waitFor(() => expect(screen.getByTestId('location')).toHaveTextContent('/projects'));
    expect(screen.getByTestId('location-notice')).toHaveTextContent(
      /^“Case 2026-114” now belongs to Ben Baker\.$/
    );
  });

  test('names the catalog among what still reaches the former owner', async () => {
    mockApi.fetchProject.mockResolvedValue(
      makeProject({ audience: { everyone: false, catalog: true } })
    );
    renderPage();
    const dialog = await pickNewOwner();
    expect(
      within(dialog).getByText(
        'It stays shared with the project catalog. If you belong to one of them, you keep that access.'
      )
    ).toBeInTheDocument();
    // Back returns the focus to the search, inside the dialog.
    fireEvent.click(within(dialog).getByRole('button', { name: 'Back' }));
    expect(within(dialog).getByRole('searchbox')).toHaveFocus();
  });

  test('warns about group shares and says why the project is still listed', async () => {
    mockApi.fetchProject.mockResolvedValue(
      makeProject({
        members: [
          { type: 'group', id: 'sales', name: 'Sales', role: 'editor' },
          { type: 'everyone', id: null, role: 'user' }
        ]
      })
    );
    mockApi.transferProject.mockResolvedValue(
      makeProject({
        owner: { name: 'Ben Baker', active: true },
        role: 'editor',
        permissions: { ...OWNER_PERMISSIONS, canDelete: false, isOwner: false }
      })
    );
    renderPage();
    const dialog = await pickNewOwner();
    expect(
      within(dialog).getByText(
        'It stays shared with Sales, everyone signed in. If you belong to one of them, you keep that access.'
      )
    ).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Yes, transfer ownership' }));

    await waitFor(() => expect(screen.getByTestId('location')).toHaveTextContent('/projects'));
    expect(screen.getByTestId('location-notice')).toHaveTextContent(
      'You still see it under “Shared with me”, because a share reaches you.'
    );
  });
});

describe('ProjectPage – members and read-only', () => {
  test('a user member sees the project read-only and can filter the chats', async () => {
    mockApi.fetchProject.mockResolvedValue(
      makeProject({
        role: 'user',
        members: undefined,
        memberCount: 3,
        permissions: { canUse: true, isOwner: false }
      })
    );
    renderPage();

    expect(await screen.findByText('Lease.pdf')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Add documents' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Remove item' })).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Select Lease.pdf')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Delete project' })).not.toBeInTheDocument();
    expect(screen.queryByRole('textbox', { name: 'Instructions' })).not.toBeInTheDocument();
    expect(screen.getByText('Answer briefly.')).toBeInTheDocument();
    expect(screen.getByText('3 members')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Share' })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'My chats' }));
    await waitFor(() =>
      expect(mockApi.fetchProjectChats).toHaveBeenLastCalledWith('prj_a', {
        filter: 'mine',
        limit: 10,
        cursor: null
      })
    );
  });

  test('an editor listed by name may leave the project', async () => {
    mockApi.fetchProject.mockResolvedValue(
      makeProject({
        role: 'editor',
        members: [
          { type: 'user', id: 'u_42', name: 'Ann', role: 'editor' },
          { type: 'group', id: 'legal', role: 'user' }
        ],
        permissions: { canUse: true, canEdit: true, canShare: true, isOwner: false }
      })
    );
    mockApi.updateProjectMembers.mockResolvedValue({});
    renderPage();

    fireEvent.click(await screen.findByRole('button', { name: 'Leave project' }));
    const dialog = await screen.findByRole('alertdialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Leave project' }));
    await waitFor(() =>
      expect(mockApi.updateProjectMembers).toHaveBeenCalledWith('prj_a', [
        { type: 'group', id: 'legal', role: 'user' }
      ])
    );
    await waitFor(() => expect(screen.getByTestId('location')).toHaveTextContent('/projects'));
  });

  test('shows the read-only banner when the owner is gone', async () => {
    mockApi.fetchProject.mockResolvedValue(
      makeProject({
        role: 'editor',
        owner: { name: 'Dana', active: false },
        permissions: {
          canUse: true,
          canEdit: false,
          canShare: false,
          isOwner: false,
          readOnly: true
        }
      })
    );
    renderPage();
    expect(await screen.findByTestId('project-read-only')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Add documents' })).not.toBeInTheDocument();
    expect(screen.queryByTestId('project-chat-composer')).not.toBeInTheDocument();
  });

  test('says so when the project is gone or not shared with the viewer', async () => {
    mockApi.fetchProject.mockRejectedValue(
      Object.assign(new Error('not found'), {
        originalError: {
          response: { status: 404, data: { details: { code: 'PROJECT_NOT_FOUND' } } }
        }
      })
    );
    renderPage();
    expect(
      await screen.findByText('This project does not exist or you no longer have access to it.')
    ).toBeInTheDocument();
  });
});

describe('ProjectSettingsCard – a newer copy arrives while editing', () => {
  test('takes another editor’s instructions and sends only the local edit', async () => {
    const onSaved = jest.fn();
    const first = makeProject();
    const { rerender } = render(<ProjectSettingsCard project={first} editable onSaved={onSaved} />);
    await openSettings();
    // A poll (an item is still extracting) brings another editor's update.
    rerender(
      <ProjectSettingsCard
        project={makeProject({ instructions: 'Answer in German.' })}
        editable
        onSaved={onSaved}
      />
    );
    expect(field('Instructions')).toHaveValue('Answer in German.');
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();

    // An unsaved local edit survives the next poll.
    fireEvent.change(field('Name'), { target: { value: 'Case 2026-115' } });
    rerender(
      <ProjectSettingsCard
        project={makeProject({ instructions: 'Answer in German.', usage: { items: 3, weight: 3 } })}
        editable
        onSaved={onSaved}
      />
    );
    expect(field('Name')).toHaveValue('Case 2026-115');

    mockApi.updateProject.mockResolvedValue(
      makeProject({ name: 'Case 2026-115', instructions: 'Answer in German.' })
    );
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(mockApi.updateProject).toHaveBeenCalledWith('prj_a', { name: 'Case 2026-115' })
    );
    expect(await screen.findByText('Saved.')).toBeInTheDocument();
    // The dialog closed; opened again it holds nothing left to save.
    await openSettings();
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
  });
});

describe('ProjectSettingsCard – while a save is out', () => {
  test('the fields are read-only, so no edit is lost when the answer arrives', async () => {
    const save = deferred();
    mockApi.updateProject.mockReturnValue(save.promise);
    render(<ProjectSettingsCard project={makeProject()} editable onSaved={jest.fn()} />);
    await openSettings();

    fireEvent.change(field('Name'), { target: { value: 'Case 2026-115' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    for (const label of ['Name', 'Description', 'Instructions']) {
      expect(field(label)).toBeDisabled();
    }
    await act(async () => {
      save.resolve(makeProject({ name: 'Case 2026-115' }));
    });
    await openSettings();
    expect(field('Instructions')).toBeEnabled();
    expect(field('Name')).toHaveValue('Case 2026-115');
  });
});
