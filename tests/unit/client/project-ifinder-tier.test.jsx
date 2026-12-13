// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The iFinder tier of projects (#3024): a smart collection is listed and opened
 * as a project.
 *
 * Read-only (iteration 1, and still the state wherever the caller is not the
 * owner or `_config.ifinder.writable` is off): the page shows the tier badge, the
 * documents and a way to chat with them, and none of the controls that change a
 * project. A list that could not include the collections says so.
 *
 * Managed (iteration 2): the owner, where writes are on, renames the collection
 * and adds and removes documents. The controls follow `permissions.canEdit` and
 * the capability, not a blanket: instructions, pins, members, catalog, delete,
 * share and the token estimate stay hidden.
 */
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import '@testing-library/jest-dom';
import { MemoryRouter, Route, Routes } from 'react-router-dom';

const mockApi = {
  fetchProject: jest.fn(),
  fetchProjects: jest.fn(),
  fetchProjectWarnings: jest.fn(),
  fetchProjectsConfig: jest.fn(),
  fetchProjectCatalog: jest.fn(),
  fetchProjectItemText: jest.fn()
};
// The add dialog's iFinder browser (S6c) talks to E1–E5 through these; the
// shared mock answers from the fixtures of tests/fixtures/ifinder-browser.
jest.mock('../../../client/src/api/endpoints/ifinderBrowser', () =>
  require('./helpers/ifinderBrowserApiMock').sharedIFinderBrowserApiMock()
);
jest.mock('../../../client/src/api', () => ({
  fetchProject: (...args) => mockApi.fetchProject(...args),
  fetchProjects: (...args) => mockApi.fetchProjects(...args),
  fetchProjectList: async (...args) => ({
    items: await mockApi.fetchProjects(...args),
    warnings: mockApi.fetchProjectWarnings() || []
  }),
  fetchProjectsConfig: (...args) => mockApi.fetchProjectsConfig(...args),
  fetchProjectCatalog: (...args) => mockApi.fetchProjectCatalog(...args),
  fetchProjectItemText: (...args) => mockApi.fetchProjectItemText(...args),
  fetchProjectChats: () => Promise.resolve({ items: [], nextCursor: null, total: 0 }),
  fetchPickerPages: () => Promise.resolve([]),
  addProjectItems: (...args) =>
    require('./helpers/ifinderBrowserApiMock')
      .sharedIFinderBrowserApiMock()
      .addProjectItems(...args),
  fetchIFinderProfiles: (...args) =>
    require('./helpers/ifinderBrowserApiMock')
      .sharedIFinderBrowserApiMock()
      .fetchIFinderProfiles(...args),
  checkPickerUrl: () => Promise.resolve({}),
  previewPickerUrl: () => Promise.resolve({}),
  crawlPickerUrl: () => Promise.resolve({}),
  fetchPickerCloudProviders: () => Promise.resolve([]),
  estimateProjectTokens: jest.fn(),
  addProjectItem: jest.fn(),
  uploadProjectItem: jest.fn(),
  updateProject: jest.fn(),
  deleteProject: jest.fn(),
  deleteProjectItem: jest.fn(),
  createProject: jest.fn()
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

const mockT = (key, defaultOrOptions, maybeOptions) => {
  const options = typeof defaultOrOptions === 'object' ? defaultOrOptions : maybeOptions || {};
  const text = typeof defaultOrOptions === 'string' ? defaultOrOptions : key;
  return Object.entries(options).reduce(
    (out, [name, value]) => out.replaceAll(`{{${name}}}`, value),
    text
  );
};
const mockI18n = { t: mockT, i18n: { language: 'en' } };
jest.mock('react-i18next', () =>
  require('./helpers/i18nMock').resolvingRefs({ useTranslation: () => mockI18n })
);

const ProjectPage = require('../../../client/src/features/projects/pages/ProjectPage').default;
const ProjectsPage = require('../../../client/src/features/projects/pages/ProjectsPage').default;
const ProjectTierBadge =
  require('../../../client/src/features/projects/components/ProjectTierBadge').default;
const {
  invalidateProjectsConfig,
  invalidateProjectsList
} = require('../../../client/src/features/projects/hooks/useProjects');
const { isIFinderProject } = require('../../../client/src/features/projects/utils/projectView');
const AnswerBasis = require('../../../client/src/features/chat/components/AnswerBasis').default;

const COLLECTION_ID = 'ifc_00000000-0000-4000-8000-000000000001';

const CONFIG = {
  enabled: true,
  userProjects: { enabled: true, canCreate: true, canShare: true, maxProjects: 20, used: 1 },
  limits: { maxFiles: 25, maxFileBytes: 20971520, maxProjectBytes: 209715200 },
  sharing: { allowUsers: true, allowGroups: true, allowEveryone: false, allowCatalog: true },
  kinds: [{ id: 'url', name: { en: 'Web page (URL)' }, picker: { type: 'url' } }],
  upload: { available: true, accept: ['.pdf'], summary: 'PDF' },
  ifinder: { available: true, writable: false, maxDocuments: 200 }
};

const READ_ONLY_PERMISSIONS = {
  canUse: true,
  canEdit: false,
  canShare: false,
  canDelete: false,
  canTransfer: false,
  readsAllChats: false,
  canHoldChats: false,
  isOwner: true,
  readOnly: true
};

const COLLECTION = {
  id: COLLECTION_ID,
  ownership: 'user',
  tier: 'ifinder',
  readOnly: true,
  source: { type: 'smart-collection', collectionId: COLLECTION_ID.slice(4) },
  name: 'Contracts',
  description: 'Lease and NDA',
  instructions: '',
  owner: { id: 'u_42', name: 'Ann', active: true },
  memberCount: 0,
  usage: { items: 2, bytes: 0 },
  role: 'owner',
  permissions: READ_ONLY_PERMISSIONS,
  items: [
    {
      id: 'itm_a',
      kind: 'ifinder-document',
      name: 'Lease 2026',
      ref: { documentId: 'doc-a' },
      status: 'ready',
      pinned: false,
      provenance: { origin: 'linked', source: { site: 'iFinder' } }
    },
    {
      id: 'itm_b',
      kind: 'ifinder-document',
      name: 'doc-b',
      ref: { documentId: 'doc-b' },
      status: 'ready',
      pinned: false,
      provenance: { origin: 'linked', source: { site: 'iFinder' } }
    }
  ]
};

const LOCAL = {
  id: 'prj_mine',
  ownership: 'user',
  tier: 'ihub',
  name: 'Case 2026-114',
  usage: { items: 3, bytes: 1000 },
  memberCount: 2,
  members: [{ type: 'user', id: 'u_1', role: 'user' }],
  role: 'owner',
  permissions: { canUse: true, canEdit: true, canDelete: true, isOwner: true }
};

function renderPage() {
  return render(
    <MemoryRouter initialEntries={[`/projects/${COLLECTION_ID}`]}>
      <Routes>
        <Route path="/projects/:projectId" element={<ProjectPage />} />
      </Routes>
    </MemoryRouter>
  );
}

function renderList() {
  return render(
    <MemoryRouter initialEntries={['/projects']}>
      <Routes>
        <Route path="/projects" element={<ProjectsPage />} />
        <Route path="/projects/:projectId" element={<div>project page</div>} />
      </Routes>
    </MemoryRouter>
  );
}

beforeEach(() => {
  Object.values(mockApi).forEach(fn => fn.mockReset());
  const api = require('../../../client/src/api');
  for (const name of ['addProjectItem', 'updateProject', 'deleteProjectItem', 'createProject']) {
    api[name].mockReset();
  }
  mockApi.fetchProjectsConfig.mockResolvedValue(CONFIG);
  mockApi.fetchProjects.mockResolvedValue([]);
  mockApi.fetchProjectWarnings.mockReturnValue([]);
  mockApi.fetchProjectCatalog.mockResolvedValue({ enabled: false, items: [] });
  mockApi.fetchProject.mockResolvedValue(COLLECTION);
  invalidateProjectsList();
  invalidateProjectsConfig();
});

describe('isIFinderProject', () => {
  it('is decided by the namespaced id together with the tier', () => {
    expect(isIFinderProject(COLLECTION)).toBe(true);
    expect(isIFinderProject(LOCAL)).toBe(false);
    // A stored project cannot opt in by its tier, nor can an id alone.
    expect(isIFinderProject({ id: 'prj_x', tier: 'ifinder' })).toBe(false);
    expect(isIFinderProject({ id: COLLECTION_ID, tier: 'ihub' })).toBe(false);
    expect(isIFinderProject(null)).toBe(false);
    expect(isIFinderProject({})).toBe(false);
  });

  it('shows a badge for the iFinder tier only', () => {
    const { container, rerender } = render(<ProjectTierBadge project={LOCAL} />);
    expect(container).toBeEmptyDOMElement();
    rerender(<ProjectTierBadge project={COLLECTION} />);
    expect(screen.getByTestId('project-tier-badge')).toHaveTextContent('iFinder');
    expect(screen.getByTestId('project-tier-badge')).toHaveTextContent('read-only');
  });
});

describe('the project list', () => {
  it('marks a smart collection with the tier badge and a local project with its role', async () => {
    mockApi.fetchProjects.mockResolvedValue([COLLECTION, LOCAL]);
    renderList();
    const collection = (await screen.findByRole('link', { name: 'Contracts' })).closest('li');
    expect(within(collection).getByTestId('project-tier-badge')).toBeInTheDocument();
    expect(within(collection).queryByText('Owner')).not.toBeInTheDocument();
    expect(within(collection).queryByText(/members/)).not.toBeInTheDocument();
    expect(within(collection).getByText('2 items')).toBeInTheDocument();
    const local = screen.getByRole('link', { name: 'Case 2026-114' }).closest('li');
    expect(within(local).queryByTestId('project-tier-badge')).not.toBeInTheDocument();
    expect(within(local).getByText('Owner')).toBeInTheDocument();
    expect(screen.queryByTestId('projects-ifinder-warning')).not.toBeInTheDocument();
  });

  it('counts a collection under "Mine"', async () => {
    mockApi.fetchProjects.mockResolvedValue([COLLECTION, LOCAL]);
    renderList();
    await screen.findByRole('link', { name: 'Contracts' });
    expect(screen.getByRole('tab', { name: /Mine/ })).toHaveTextContent('(2)');
    fireEvent.click(screen.getByRole('tab', { name: /Mine/ }));
    expect(screen.getByRole('link', { name: 'Contracts' })).toBeInTheDocument();
  });

  it('says so when iFinder could not be asked, and still lists the local projects', async () => {
    mockApi.fetchProjects.mockResolvedValue([LOCAL]);
    mockApi.fetchProjectWarnings.mockReturnValue([
      { code: 'IFINDER_UNAVAILABLE', tier: 'ifinder' }
    ]);
    renderList();
    expect(await screen.findByRole('link', { name: 'Case 2026-114' })).toBeInTheDocument();
    const warning = screen.getByTestId('projects-ifinder-warning');
    expect(warning).toHaveTextContent(/iFinder smart collections could not be loaded/);
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });
});

describe('a smart collection opened as a project', () => {
  it('shows the tier, the read-only note, its documents and a way to chat with them', async () => {
    renderPage();
    expect(await screen.findByRole('heading', { name: 'Contracts' })).toBeInTheDocument();
    expect(screen.getByTestId('project-tier-badge')).toBeInTheDocument();
    expect(screen.getByTestId('project-ifinder-banner')).toHaveTextContent(
      /smart collection from iFinder/
    );
    // The documents, read-only: the name shown is the title (or the id when the user has none).
    expect(screen.getByText('Lease 2026')).toBeInTheDocument();
    expect(screen.getByText('doc-b')).toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: 'Preview text' })).toHaveLength(2);
    // Its side panel says where it lives; the chat starts outside it, with it attached.
    expect(screen.getByTestId('project-ifinder-source')).toHaveTextContent(/stay in iFinder/);
    expect(screen.getByRole('textbox', { name: 'Message chat' })).toBeInTheDocument();
  });

  it('offers no control that changes the project where writes are off', async () => {
    renderPage();
    await screen.findByRole('heading', { name: 'Contracts' });
    for (const name of [
      /delete/i,
      /add documents/i,
      /edit/i,
      /rename/i,
      /share/i,
      /publish/i,
      /transfer/i,
      /remove/i,
      /refresh/i,
      /retry/i,
      /estimate/i,
      /upload/i,
      /leave/i,
      /catalog/i
    ]) {
      expect(screen.queryByRole('button', { name })).not.toBeInTheDocument();
    }
    // No pins, no selection, no instructions, no members, no usage against local limits.
    expect(screen.queryByRole('checkbox')).not.toBeInTheDocument();
    expect(screen.queryByText('Pinned')).not.toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: /instructions/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: /members/i })).not.toBeInTheDocument();
    expect(screen.queryByText(/chats in this project/i)).not.toBeInTheDocument();
    expect(screen.queryByTestId('project-read-only')).not.toBeInTheDocument();
  });

  it('sends no request that changes anything', async () => {
    renderPage();
    await screen.findByRole('heading', { name: 'Contracts' });
    const {
      estimateProjectTokens,
      addProjectItem,
      uploadProjectItem,
      updateProject,
      deleteProject
    } = require('../../../client/src/api');
    for (const call of [
      estimateProjectTokens,
      addProjectItem,
      uploadProjectItem,
      updateProject,
      deleteProject
    ]) {
      expect(call).not.toHaveBeenCalled();
    }
  });

  it('reads a document through the preview', async () => {
    mockApi.fetchProjectItemText.mockResolvedValue({ text: 'The deposit is returned.' });
    renderPage();
    await screen.findByRole('heading', { name: 'Contracts' });
    fireEvent.click(screen.getAllByRole('button', { name: 'Preview text' })[0]);
    await waitFor(() =>
      expect(mockApi.fetchProjectItemText).toHaveBeenCalledWith(
        COLLECTION_ID,
        'itm_a',
        expect.anything()
      )
    );
    // No edit is offered in the preview of a read-only project.
    expect(screen.queryByRole('button', { name: /save/i })).not.toBeInTheDocument();
  });
});

describe('the chat chip for a collection iFinder could not deliver', () => {
  const renderBasis = (projects, props = {}) =>
    render(
      <MemoryRouter>
        <AnswerBasis answerBasis={[{ kind: 'model' }]} knowledgeScope={{ projects }} {...props} />
      </MemoryRouter>
    );

  it('says in amber that a project was not available, and which one and why', () => {
    renderBasis(
      [
        { id: COLLECTION_ID, name: 'Contracts', mode: 'unavailable', reason: 'IFINDER_UNAVAILABLE' }
      ],
      { newest: true }
    );
    const notice = screen.getByTestId('knowledge-scope-missing');
    expect(notice).toHaveTextContent('chatMessage.answerBasis.unavailable');
    expect(notice).toHaveAttribute('role', 'status');
    expect(notice).toHaveTextContent(/Contracts\. iFinder could not be reached/);
    // Nothing is claimed as used: the chip says what the model did on its own.
    expect(screen.getByTestId('answer-basis-chip')).not.toHaveTextContent('Project');
    expect(screen.queryByRole('link')).not.toBeInTheDocument();
  });

  it('keeps the reached project on the chip and adds the notice beside it', () => {
    renderBasis(
      [
        { id: 'prj_case', name: 'Case 2026-114', mode: 'loaded', contributed: true },
        { id: COLLECTION_ID, name: 'Contracts', mode: 'unavailable', reason: 'IFINDER_UNAVAILABLE' }
      ],
      { answerBasis: [{ kind: 'project' }] }
    );
    expect(screen.getByTestId('answer-basis-chip')).toHaveTextContent('Project');
    expect(screen.getByTestId('knowledge-scope-missing')).toHaveTextContent('Contracts');
  });

  it('names an unnamed iFinder collection generically', () => {
    renderBasis([
      { id: COLLECTION_ID, name: '', mode: 'unavailable', reason: 'IFINDER_UNAVAILABLE' }
    ]);
    expect(screen.getByTestId('knowledge-scope-missing')).toHaveTextContent('iFinder collection');
  });

  it('shows no notice when every project was reached', () => {
    renderBasis([{ id: 'faq', name: 'FAQ', mode: 'searched' }]);
    expect(screen.queryByTestId('knowledge-scope-missing')).not.toBeInTheDocument();
  });
});

// --- iteration 2: manage the membership -----------------------------------------

const OWNER_PERMISSIONS = {
  ...READ_ONLY_PERMISSIONS,
  canEdit: true,
  readOnly: false
};
const MANAGED = { ...COLLECTION, readOnly: false, permissions: OWNER_PERMISSIONS };
const WRITABLE_CONFIG = {
  ...CONFIG,
  kinds: [
    ...CONFIG.kinds,
    {
      id: 'ifinder-document',
      name: { en: 'iFinder document' },
      picker: { type: 'ifinder', mode: 'document' }
    },
    { id: 'ifinder-query', name: { en: 'iFinder search' }, picker: { type: 'ifinder' } }
  ],
  ifinder: { available: true, writable: true, maxDocuments: 200 }
};

describe('a smart collection its owner manages', () => {
  const NOT_OFFERED = [/delete/i, /share/i, /publish/i, /transfer/i, /estimate/i, /upload/i];

  beforeEach(() => {
    mockApi.fetchProjectsConfig.mockResolvedValue(WRITABLE_CONFIG);
    mockApi.fetchProject.mockResolvedValue(MANAGED);
  });

  it('offers rename, add and remove, and still hides what does not apply', async () => {
    renderPage();
    await screen.findByRole('heading', { name: 'Contracts' });
    expect(screen.getByTestId('rename-collection-button')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /add documents/i })).toBeEnabled();
    expect(screen.getAllByRole('button', { name: /remove item/i })).toHaveLength(2);
    expect(screen.getByTestId('project-ifinder-banner')).toHaveTextContent(/never the document/);
    expect(screen.getByTestId('project-tier-badge')).not.toHaveTextContent('read-only');
    for (const name of NOT_OFFERED) {
      expect(screen.queryByRole('button', { name })).not.toBeInTheDocument();
    }
    // Nothing of a stored project: no pins, no refresh or rename of a document, no
    // instructions, members or catalog.
    expect(screen.queryByRole('button', { name: /refresh|retry/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Rename item' })).not.toBeInTheDocument();
    // The only checkboxes select documents for a removal; none pins one.
    expect(screen.queryByLabelText(/^Use of .* by the AI$/)).not.toBeInTheDocument();
    expect(screen.getByLabelText('Select Lease 2026')).toBeInTheDocument();
    expect(screen.queryByText('Pinned')).not.toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: /instructions/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: /members/i })).not.toBeInTheDocument();
    expect(screen.queryByText(/chats in this project/i)).not.toBeInTheDocument();
    // The documents count against iFinder's cap, and there is no storage bar.
    const usage = screen.getByTestId('project-usage');
    expect(usage).toHaveTextContent('2 of 200');
    expect(usage).not.toHaveTextContent(/storage/i);
    expect(screen.getByTestId('project-ifinder-source')).toHaveTextContent('2 of 200 documents');
  });

  it.each([
    [
      'writes are off on this installation',
      { ...WRITABLE_CONFIG, ifinder: { available: true, writable: false, maxDocuments: 200 } },
      MANAGED
    ],
    ['the caller is not the owner', WRITABLE_CONFIG, COLLECTION],
    [
      'the permission block says read-only',
      WRITABLE_CONFIG,
      { ...MANAGED, permissions: { ...OWNER_PERMISSIONS, readOnly: true } }
    ]
  ])('stays read-only when %s', async (_label, config, project) => {
    mockApi.fetchProjectsConfig.mockResolvedValue(config);
    mockApi.fetchProject.mockResolvedValue(project);
    renderPage();
    await screen.findByRole('heading', { name: 'Contracts' });
    expect(screen.queryByTestId('rename-collection-button')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /add documents/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /remove item/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('checkbox')).not.toBeInTheDocument();
    expect(screen.getByTestId('project-tier-badge')).toHaveTextContent('read-only');
    expect(screen.getByTestId('project-ifinder-banner')).toHaveTextContent(/add, remove or rename/);
  });

  /** Open "Add documents", search in the browser and tick the first selectable hit. */
  async function openBrowserAndSelectOne() {
    const browserApi = require('./helpers/ifinderBrowserApiMock').sharedIFinderBrowserApiMock();
    browserApi.__control.reset();
    renderPage();
    await screen.findByRole('heading', { name: 'Contracts' });
    fireEvent.click(screen.getByRole('button', { name: /add documents/i }));
    const dialog = await screen.findByRole('dialog');
    const query = await within(dialog).findByRole('searchbox', {
      name: 'ifinderBrowser.query.label'
    });
    fireEvent.change(query, { target: { value: 'rahmenvertrag' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'ifinderBrowser.query.submit' }));
    // The result list is the multi-select listbox (the profile list is another).
    const results = await within(dialog).findAllByRole('option');
    const option = results.find(
      candidate =>
        candidate.closest('[aria-multiselectable]') &&
        candidate.getAttribute('aria-disabled') !== 'true'
    );
    fireEvent.click(option);
    return { dialog, browserApi };
  }

  it('adds documents through the iFinder browser only, with the normal profile choice, sends the ids without a profile, and reloads (S6c)', async () => {
    const { dialog, browserApi } = await openBrowserAndSelectOne();
    // One kind: the iFinder browser. No upload, text, web page, cloud, search or project link;
    // a single kind is nothing to choose, so the dialog shows no tab list at all.
    expect(within(dialog).queryByRole('tablist')).toBeNull();
    expect(within(dialog).queryAllByRole('tab')).toEqual([]);
    expect(within(dialog).getByTestId('ifinder-item-tab')).toBeInTheDocument();
    expect(within(dialog).queryByLabelText(/pinned/i)).not.toBeInTheDocument();
    // The normal profile picker: a smart collection is no longer held to the default (D-8).
    expect(within(dialog).getByText('ifinderBrowser.scope.label')).toBeInTheDocument();
    expect(within(dialog).getByTestId('project-usage')).toHaveTextContent('2 + 1 of 200');

    fireEvent.click(
      within(dialog).getByRole('button', { name: /ifinderBrowser.selection.review/ })
    );
    // The collection review offers one way only: "Add to this collection".
    expect(await within(dialog).findByText('ifinderBrowser.review.collectionTitle')).toBeVisible();
    expect(within(dialog).queryByText('ifinderBrowser.review.documentsHint')).toBeNull();
    mockApi.fetchProject.mockClear();
    fireEvent.click(
      within(dialog).getByRole('button', { name: 'ifinderBrowser.review.submitCollection' })
    );
    await waitFor(() => expect(browserApi.addProjectItems).toHaveBeenCalledTimes(1));
    const [projectId, items] = browserApi.addProjectItems.mock.calls[0];
    expect(projectId).toBe(COLLECTION_ID);
    expect(items).toHaveLength(1);
    expect(items[0]).toEqual({
      kind: 'ifinder-document',
      ref: { documentId: expect.any(String) }
    });
    await waitFor(() => expect(mockApi.fetchProject).toHaveBeenCalled());
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(screen.getByTestId('ifinder-added-banner')).toBeInTheDocument();
  });

  it('shows why an add was refused, in the dialog, and keeps the selection', async () => {
    const { dialog, browserApi } = await openBrowserAndSelectOne();
    browserApi.__control.rejectNext('addProjectItems', 'quota-files');
    fireEvent.click(
      within(dialog).getByRole('button', { name: /ifinderBrowser.selection.review/ })
    );
    fireEvent.click(
      await within(dialog).findByRole('button', { name: 'ifinderBrowser.review.submitCollection' })
    );
    expect(await within(dialog).findByText('ifinderBrowser.results.noRoom')).toBeInTheDocument();
    expect(screen.getByRole('dialog')).toBe(dialog);
    expect(
      within(dialog).getByRole('button', { name: 'ifinderBrowser.review.submitCollection' })
    ).toBeInTheDocument();
  });

  it('removes only the membership, and says the document stays', async () => {
    const { deleteProjectItem } = require('../../../client/src/api');
    deleteProjectItem.mockResolvedValue(undefined);
    renderPage();
    await screen.findByRole('heading', { name: 'Contracts' });
    fireEvent.click(screen.getAllByRole('button', { name: /remove item/i })[0]);
    const confirm = await screen.findByRole('alertdialog');
    expect(confirm).toHaveTextContent(/The document stays in iFinder/);
    fireEvent.click(within(confirm).getByRole('button', { name: /remove item/i }));
    await waitFor(() => expect(deleteProjectItem).toHaveBeenCalledWith(COLLECTION_ID, 'itm_a'));
    // The project is read again afterwards.
    await waitFor(() => expect(mockApi.fetchProject.mock.calls.length).toBeGreaterThan(1));
  });

  it('removes the ticked documents from the collection, and says they stay in iFinder', async () => {
    const { deleteProjectItem } = require('../../../client/src/api');
    deleteProjectItem.mockResolvedValue(undefined);
    renderPage();
    await screen.findByRole('heading', { name: 'Contracts' });
    fireEvent.click(screen.getByLabelText('Select all items'));
    const bar = screen.getByTestId('project-item-selection-bar');
    expect(bar).toHaveTextContent('2 documents selected');
    expect(within(bar).queryByRole('button', { name: /delete/i })).not.toBeInTheDocument();
    fireEvent.click(within(bar).getByRole('button', { name: 'Remove' }));
    const confirm = await screen.findByRole('alertdialog');
    expect(confirm).toHaveTextContent(
      'Remove 2 documents from the collection? The documents stay in iFinder.'
    );
    fireEvent.click(within(confirm).getByRole('button', { name: 'Remove documents' }));
    await waitFor(() => expect(deleteProjectItem).toHaveBeenCalledTimes(2));
    expect(deleteProjectItem).toHaveBeenCalledWith(COLLECTION_ID, 'itm_a');
    expect(deleteProjectItem).toHaveBeenCalledWith(COLLECTION_ID, 'itm_b');
  });

  it('shows the error of a failed remove, with the document still listed', async () => {
    const { deleteProjectItem } = require('../../../client/src/api');
    const error = Object.assign(new Error('iFinder reported an error'), {
      originalError: {
        response: {
          status: 502,
          data: {
            error: 'iFinder reported an error and nothing was changed',
            details: { code: 'IFINDER_WRITE_FAILED', outcome: 'none', not: ['doc-a'] }
          }
        }
      }
    });
    deleteProjectItem.mockRejectedValue(error);
    renderPage();
    await screen.findByRole('heading', { name: 'Contracts' });
    fireEvent.click(screen.getAllByRole('button', { name: /remove item/i })[0]);
    const confirm = await screen.findByRole('alertdialog');
    fireEvent.click(within(confirm).getByRole('button', { name: /remove item/i }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/nothing was changed/);
    expect(screen.getByText('Lease 2026')).toBeInTheDocument();
  });

  it('renames with only the fields that changed', async () => {
    const { updateProject } = require('../../../client/src/api');
    updateProject.mockResolvedValue({ ...MANAGED, name: 'Contracts 2027' });
    renderPage();
    await screen.findByRole('heading', { name: 'Contracts' });
    fireEvent.click(screen.getByTestId('rename-collection-button'));
    const dialog = await screen.findByRole('dialog');
    const save = within(dialog).getByRole('button', { name: 'Save' });
    expect(save).toBeDisabled();
    fireEvent.change(within(dialog).getByLabelText('Name'), {
      target: { value: ' Contracts 2027 ' }
    });
    fireEvent.click(save);
    await waitFor(() =>
      expect(updateProject).toHaveBeenCalledWith(COLLECTION_ID, { name: 'Contracts 2027' })
    );
    expect(updateProject.mock.calls[0][1]).not.toHaveProperty('description');
    expect(updateProject.mock.calls[0][1]).not.toHaveProperty('instructions');
    await waitFor(() =>
      expect(screen.getByRole('heading', { name: 'Contracts 2027' })).toBeInTheDocument()
    );
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('refuses an empty name without sending it', async () => {
    const { updateProject } = require('../../../client/src/api');
    renderPage();
    await screen.findByRole('heading', { name: 'Contracts' });
    fireEvent.click(screen.getByTestId('rename-collection-button'));
    const dialog = await screen.findByRole('dialog');
    fireEvent.change(within(dialog).getByLabelText('Name'), { target: { value: '   ' } });
    expect(within(dialog).getByRole('alert')).toHaveTextContent(/name is required/i);
    expect(within(dialog).getByRole('button', { name: 'Save' })).toBeDisabled();
    expect(updateProject).not.toHaveBeenCalled();
  });

  it('keeps the add button off when the collection is full', async () => {
    mockApi.fetchProject.mockResolvedValue({ ...MANAGED, usage: { items: 200, bytes: 0 } });
    renderPage();
    await screen.findByRole('heading', { name: 'Contracts' });
    expect(screen.getByRole('button', { name: /add documents/i })).toBeDisabled();
    expect(screen.getByTestId('project-usage')).toHaveTextContent('200 of 200');
  });

  it('keeps the add button off when the iFinder document kind is switched off', async () => {
    mockApi.fetchProjectsConfig.mockResolvedValue({
      ...WRITABLE_CONFIG,
      kinds: CONFIG.kinds
    });
    renderPage();
    await screen.findByRole('heading', { name: 'Contracts' });
    expect(screen.queryByRole('button', { name: /add documents/i })).not.toBeInTheDocument();
    expect(screen.getByTestId('rename-collection-button')).toBeInTheDocument();
  });
});

describe('creating a collection', () => {
  const openDialog = async config => {
    mockApi.fetchProjectsConfig.mockResolvedValue(config);
    mockApi.fetchProjects.mockResolvedValue([]);
    renderList();
    fireEvent.click(await screen.findByRole('button', { name: /new project/i }));
    return screen.findByRole('dialog');
  };

  it('offers the tier only where collections can be changed', async () => {
    const dialog = await openDialog(CONFIG);
    expect(within(dialog).queryByTestId('create-project-tier')).not.toBeInTheDocument();
    expect(within(dialog).getByLabelText('Instructions')).toBeInTheDocument();
  });

  it('creates a smart collection with a name and a description, and its project with instructions', async () => {
    const { createProject } = require('../../../client/src/api');
    createProject.mockResolvedValue({ ...MANAGED, id: COLLECTION_ID });
    const dialog = await openDialog(WRITABLE_CONFIG);
    expect(within(dialog).getByLabelText(/^In iHub/)).toBeChecked();
    fireEvent.click(within(dialog).getByLabelText(/^As an iFinder smart collection/));
    fireEvent.change(within(dialog).getByLabelText('Name'), { target: { value: ' Contracts ' } });
    fireEvent.change(within(dialog).getByLabelText('Description'), {
      target: { value: 'Lease and NDA' }
    });
    fireEvent.change(within(dialog).getByLabelText('Instructions'), {
      target: { value: 'Cite the clause' }
    });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Create collection' }));
    await waitFor(() =>
      expect(createProject).toHaveBeenCalledWith({
        name: 'Contracts',
        description: 'Lease and NDA',
        instructions: 'Cite the clause',
        tier: 'ifinder'
      })
    );
    expect(await screen.findByText('project page')).toBeInTheDocument();
  });

  it('creates a local project as before, whatever was typed under the other tier', async () => {
    const { createProject } = require('../../../client/src/api');
    createProject.mockResolvedValue({ ...LOCAL });
    const dialog = await openDialog(WRITABLE_CONFIG);
    fireEvent.change(within(dialog).getByLabelText('Name'), { target: { value: 'Local' } });
    fireEvent.change(within(dialog).getByLabelText('Instructions'), {
      target: { value: 'Be brief' }
    });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Create project' }));
    await waitFor(() =>
      expect(createProject).toHaveBeenCalledWith({ name: 'Local', instructions: 'Be brief' })
    );
  });
});

describe('the project of a smart collection the user added', () => {
  const STUB_ID = 'prj_stub';
  const STUB = {
    ...MANAGED,
    id: STUB_ID,
    instructions: 'Cite the clause',
    defaultAppId: 'chat',
    collection: { id: COLLECTION_ID.slice(4), state: 'ok', name: 'Contracts' },
    permissions: {
      ...OWNER_PERMISSIONS,
      canDelete: true,
      canHoldChats: true,
      readsAllChats: true
    }
  };

  function renderStub() {
    return render(
      <MemoryRouter initialEntries={[`/projects/${STUB_ID}`]}>
        <Routes>
          <Route path="/projects/:projectId" element={<ProjectPage />} />
          <Route path="/projects" element={<div>project list</div>} />
        </Routes>
      </MemoryRouter>
    );
  }

  beforeEach(() => {
    mockApi.fetchProjectsConfig.mockResolvedValue(WRITABLE_CONFIG);
    mockApi.fetchProject.mockResolvedValue(STUB);
  });

  it('is a smart collection with its own instructions and default app, and holds chats', async () => {
    renderStub();
    await screen.findByRole('heading', { name: 'Contracts' });
    expect(isIFinderProject(STUB)).toBe(true);
    expect(screen.getByTestId('project-tier-badge')).toHaveTextContent('iFinder');
    expect(screen.getByText('Cite the clause')).toBeInTheDocument();
    expect(screen.getByTestId('project-ifinder-source')).toHaveTextContent('2 of 200 documents');
    // A chat runs inside it: its instructions apply, so the composer says so.
    expect(screen.getByTestId('project-chat-composer')).toHaveTextContent(
      'The app gets the project’s instructions and documents.'
    );
    // An iFinder document offers what a chat's source offers.
    expect(screen.getAllByRole('button', { name: 'Open in iFinder' })).toHaveLength(2);
    fireEvent.click(screen.getAllByRole('button', { name: 'More actions' })[0]);
    expect(await screen.findByRole('menuitem', { name: 'Details' })).toBeInTheDocument();
    expect(screen.getByRole('menuitem', { name: 'Download' })).toBeInTheDocument();
    expect(screen.getByRole('menuitem', { name: 'Preview (PDF)' })).toBeInTheDocument();
  });

  it('says when its collection was deleted in iFinder, and keeps the project', async () => {
    mockApi.fetchProject.mockResolvedValue({
      ...STUB,
      items: [],
      usage: { items: 0, bytes: 0 },
      collection: { id: COLLECTION_ID.slice(4), state: 'deleted' }
    });
    renderStub();
    await screen.findByRole('heading', { name: 'Contracts' });
    expect(screen.getByTestId('project-collection-deleted')).toBeInTheDocument();
    expect(screen.getByTestId('project-tier-badge')).toHaveTextContent('Deleted in iFinder');
    expect(screen.queryByRole('button', { name: /add documents/i })).not.toBeInTheDocument();
    expect(screen.queryByTestId('project-ifinder-banner')).not.toBeInTheDocument();
  });

  it('deletes the project, and the collection in iFinder only when asked', async () => {
    const { deleteProject } = require('../../../client/src/api');
    deleteProject.mockReset();
    deleteProject.mockResolvedValue();
    renderStub();
    await screen.findByRole('heading', { name: 'Contracts' });
    fireEvent.click(screen.getByRole('button', { name: 'Delete project' }));
    const dialog = await screen.findByRole('alertdialog');
    fireEvent.click(within(dialog).getByTestId('delete-collection-checkbox'));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Delete' }));
    await waitFor(() =>
      expect(deleteProject).toHaveBeenCalledWith(STUB_ID, { deleteCollection: true })
    );
  });
});
