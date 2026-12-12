// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Admin → Projects → new / one project (#1036): the create form validates the id
 * before anything is sent, the items table shows each status, the page
 * polls while an item is extracted, the "Add item" dialog uploads a file as
 * multipart (through `uploadAdminProjectItem`) and sends text as JSON, and
 * an unscanned upload setup is flagged.
 */
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import '@testing-library/jest-dom';
import { MemoryRouter, Route, Routes, useLocation, useNavigate } from 'react-router-dom';

const mockApi = {
  fetchAdminProject: jest.fn(),
  fetchAdminProjects: jest.fn(),
  fetchAdminProjectKinds: jest.fn(),
  fetchAdminProjectConfig: jest.fn(),
  createAdminProject: jest.fn(),
  updateAdminProject: jest.fn(),
  updateAdminProjectItem: jest.fn(),
  deleteAdminProjectItem: jest.fn(),
  refreshAdminProjectItem: jest.fn(),
  testAdminProject: jest.fn(),
  addAdminProjectItem: jest.fn(),
  uploadAdminProjectItem: jest.fn(),
  fetchAdminProjectItemText: jest.fn(),
  updateAdminProjectItemText: jest.fn(),
  fetchAdminProjectDependencies: jest.fn(),
  estimateAdminProject: jest.fn(),
  fetchProjectPickerPages: jest.fn(),
  searchProjectPickerIFinder: jest.fn(),
  checkProjectPickerUrl: jest.fn()
};

jest.mock('../../../client/src/api/adminApi', () => {
  const forward =
    name =>
    (...args) =>
      mockApi[name](...args);
  return {
    fetchAdminProject: forward('fetchAdminProject'),
    fetchAdminProjects: forward('fetchAdminProjects'),
    fetchAdminProjectKinds: forward('fetchAdminProjectKinds'),
    fetchAdminProjectConfig: forward('fetchAdminProjectConfig'),
    createAdminProject: forward('createAdminProject'),
    updateAdminProject: forward('updateAdminProject'),
    updateAdminProjectItem: forward('updateAdminProjectItem'),
    deleteAdminProjectItem: forward('deleteAdminProjectItem'),
    refreshAdminProjectItem: forward('refreshAdminProjectItem'),
    testAdminProject: forward('testAdminProject'),
    addAdminProjectItem: forward('addAdminProjectItem'),
    uploadAdminProjectItem: forward('uploadAdminProjectItem'),
    fetchAdminProjectItemText: forward('fetchAdminProjectItemText'),
    updateAdminProjectItemText: forward('updateAdminProjectItemText'),
    fetchAdminProjectDependencies: forward('fetchAdminProjectDependencies'),
    estimateAdminProject: forward('estimateAdminProject'),
    fetchProjectPickerPages: forward('fetchProjectPickerPages'),
    searchProjectPickerIFinder: forward('searchProjectPickerIFinder'),
    checkProjectPickerUrl: forward('checkProjectPickerUrl'),
    getAdminApiErrorMessage: err => err?.response?.data?.detail ?? err?.message ?? 'error'
  };
});
jest.mock('../../../client/src/features/projects/components/ProjectAppSelect', () => ({
  __esModule: true,
  default: () => null
}));
jest.mock('../../../client/src/shared/components/Icon', () => ({
  __esModule: true,
  default: () => null
}));
jest.mock('../../../client/src/features/admin/components/ChangeHistoryDrawer', () => () => null);
jest.mock('../../../client/src/shared/hooks/useFeatureFlags', () => ({
  __esModule: true,
  default: () => ({ isEnabled: () => true })
}));
// The chat is the app editor's; here it only shows what the page hands it.
jest.mock('../../../client/src/features/admin/components/ProjectTestPanel', () => ({
  __esModule: true,
  default: ({ projectId, project, onClose }) => (
    <aside data-testid="project-test-panel" data-project={projectId}>
      {project?.items?.length} items
      <button type="button" onClick={onClose}>
        close panel
      </button>
    </aside>
  )
}));
// A plain English input stands in for the multi-language editor.
jest.mock('../../../client/src/shared/components/DynamicLanguageEditor', () => ({
  __esModule: true,
  default: ({ value, onChange, placeholder, error }) => (
    <div>
      <input
        aria-label={placeholder}
        value={value?.en || ''}
        onChange={e => onChange({ ...value, en: e.target.value })}
      />
      {error && <p>{error}</p>}
    </div>
  )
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
jest.mock('react-i18next', () => ({ useTranslation: () => mockI18n }));

const AdminProjectEditPage =
  require('../../../client/src/features/admin/pages/AdminProjectEditPage').default;

const KINDS = [
  { id: 'upload', name: { en: 'Upload' }, enabled: true },
  { id: 'url', name: { en: 'Web page (URL)' }, enabled: true },
  { id: 'page', name: { en: 'iHub page' }, enabled: true },
  { id: 'ifinder-document', name: { en: 'iFinder document' }, enabled: false },
  { id: 'ifinder-query', name: { en: 'iFinder search' }, enabled: false },
  { id: 'office365', name: { en: 'OneDrive / SharePoint' }, enabled: true }
];
const CONFIG = {
  upload: { available: true, accept: ['.pdf', '.docx'], mimeTypes: [], summary: 'PDF, Word' },
  scan: { provider: 'none' },
  limits: { maxFileBytes: 10 * 1024 * 1024 }
};

function makeProject(items) {
  return {
    id: 'handbook',
    ownership: 'admin',
    name: { en: 'Employee handbook' },
    description: { en: 'Policies' },
    instructions: 'Answer briefly.',
    enabled: true,
    category: 'HR',
    tags: ['policy'],
    items
  };
}

const READY = {
  id: 'i1',
  kind: 'upload',
  name: 'policies.pdf',
  status: 'ready',
  pinned: false,
  text: { tokens: 1200, chars: 4800 },
  error: null
};

function LocationProbe() {
  const location = useLocation();
  return <div data-testid="location">{location.pathname}</div>;
}

function renderAt(path) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        {['/admin/projects/new', '/admin/projects/:id'].map(routePath => (
          <Route
            key={routePath}
            path={routePath}
            element={
              <>
                <AdminProjectEditPage />
                <LocationProbe />
              </>
            }
          />
        ))}
      </Routes>
    </MemoryRouter>
  );
}

beforeEach(() => {
  Object.values(mockApi).forEach(fn => fn.mockReset());
  mockApi.fetchAdminProjectKinds.mockResolvedValue(KINDS);
  mockApi.fetchAdminProjectConfig.mockResolvedValue(CONFIG);
  mockApi.fetchAdminProjectDependencies.mockResolvedValue([]);
});

describe('AdminProjectEditPage – create', () => {
  test('validates the id before sending anything', async () => {
    renderAt('/admin/projects/new');

    // The bar is there once something is typed (here a tag, so id and name stay empty).
    expect(screen.queryByRole('button', { name: 'Create and add items' })).toBeNull();
    fireEvent.change(screen.getByLabelText('Tags'), { target: { value: 'hr' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create and add items' }));
    expect(await screen.findByText('The project ID is required.')).toBeInTheDocument();
    expect(screen.getByText('A name is required.')).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText('Project ID *'), { target: { value: 'prj_mine' } });
    fireEvent.change(screen.getByLabelText('Project name'), { target: { value: 'Mine' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create and add items' }));
    expect(
      await screen.findByText(
        'IDs starting with "prj_" or "ifc_" are reserved for user projects and iFinder collections.'
      )
    ).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText('Project ID *'), { target: { value: 'has space' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create and add items' }));
    expect(
      await screen.findByText('Use only letters, numbers, dots, underscores and hyphens.')
    ).toBeInTheDocument();

    expect(mockApi.createAdminProject).not.toHaveBeenCalled();
  });

  test('creates the project and moves on to its page for the items', async () => {
    mockApi.createAdminProject.mockResolvedValue(makeProject([]));
    mockApi.fetchAdminProject.mockResolvedValue(makeProject([]));
    renderAt('/admin/projects/new');

    fireEvent.change(screen.getByLabelText('Project ID *'), { target: { value: 'handbook' } });
    fireEvent.change(screen.getByLabelText('Project name'), {
      target: { value: 'Employee handbook' }
    });
    fireEvent.change(screen.getByLabelText('Tags'), { target: { value: 'hr, policy' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create and add items' }));

    await waitFor(() => expect(mockApi.createAdminProject).toHaveBeenCalled());
    expect(mockApi.createAdminProject.mock.calls[0][0]).toEqual({
      id: 'handbook',
      name: { en: 'Employee handbook' },
      instructions: '',
      enabled: true,
      published: false,
      tags: ['hr', 'policy'],
      knowledgeMode: 'auto'
    });
    await waitFor(() =>
      expect(screen.getByTestId('location')).toHaveTextContent('/admin/projects/handbook')
    );
  });

  test('fills the id from the name until the admin types one, and lands on the add dialog', async () => {
    mockApi.createAdminProject.mockResolvedValue(makeProject([]));
    mockApi.fetchAdminProject.mockResolvedValue(makeProject([]));
    renderAt('/admin/projects/new');

    expect(screen.queryByText(/Create the project first/)).toBeNull();
    fireEvent.change(screen.getByLabelText('Project name'), {
      target: { value: 'Employee Handbook 2026' }
    });
    expect(screen.getByLabelText('Project ID *')).toHaveValue('employee-handbook-2026');

    fireEvent.change(screen.getByLabelText('Project ID *'), { target: { value: 'hr' } });
    fireEvent.change(screen.getByLabelText('Project name'), { target: { value: 'Other name' } });
    expect(screen.getByLabelText('Project ID *')).toHaveValue('hr');

    fireEvent.click(screen.getByRole('button', { name: 'Create and add items' }));
    expect(await screen.findByRole('dialog')).toBeInTheDocument();
    expect(screen.getByTestId('location')).toHaveTextContent('/admin/projects/handbook');
  });

  test('the bar shows once something is typed; Discard empties the form and the derived id', async () => {
    renderAt('/admin/projects/new');
    expect(screen.queryByRole('region', { name: 'Save changes' })).toBeNull();

    fireEvent.change(screen.getByLabelText('Project name'), { target: { value: 'Handbook' } });
    const bar = screen.getByRole('region', { name: 'Save changes' });
    expect(within(bar).getByRole('button', { name: 'Create and add items' })).toBeInTheDocument();
    expect(screen.getByLabelText('Project ID *')).toHaveValue('handbook');
    // An id typed by hand stops the name from filling it: Discard must end that too.
    fireEvent.change(screen.getByLabelText('Project ID *'), { target: { value: 'hr' } });

    fireEvent.click(within(bar).getByRole('button', { name: 'Discard' }));
    expect(screen.queryByRole('region', { name: 'Save changes' })).toBeNull();
    expect(screen.getByLabelText('Project name')).toHaveValue('');
    expect(screen.getByLabelText('Project ID *')).toHaveValue('');
    // The id follows the name again, as on a fresh page.
    fireEvent.change(screen.getByLabelText('Project name'), { target: { value: 'Other' } });
    expect(screen.getByLabelText('Project ID *')).toHaveValue('other');
  });

  test('text typed into Tags counts as a change even when it parses to no tag', () => {
    renderAt('/admin/projects/new');
    fireEvent.change(screen.getByLabelText('Tags'), { target: { value: ',' } });
    expect(screen.getByRole('region', { name: 'Save changes' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Discard' }));
    expect(screen.getByLabelText('Tags')).toHaveValue('');
  });

  test('Enter in a field creates the project, like the bar', async () => {
    mockApi.createAdminProject.mockResolvedValue(makeProject([]));
    mockApi.fetchAdminProject.mockResolvedValue(makeProject([]));
    renderAt('/admin/projects/new');
    fireEvent.change(screen.getByLabelText('Project name'), { target: { value: 'Handbook' } });
    fireEvent.click(screen.getByTestId('implicit-submit'));
    await waitFor(() => expect(mockApi.createAdminProject).toHaveBeenCalledTimes(1));
  });

  test('a failed create keeps the bar and shows the reason in it', async () => {
    mockApi.createAdminProject.mockRejectedValue(new Error('Disk full'));
    renderAt('/admin/projects/new');
    fireEvent.change(screen.getByLabelText('Project name'), { target: { value: 'Handbook' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create and add items' }));
    const bar = await screen.findByRole('region', { name: 'Save changes' });
    await waitFor(() => expect(within(bar).getByText('Disk full')).toBeInTheDocument());
  });

  test('shows the server message when the id is taken', async () => {
    mockApi.createAdminProject.mockRejectedValue(
      Object.assign(new Error('conflict'), {
        response: {
          status: 409,
          data: { detail: 'Project exists', details: { code: 'PROJECT_EXISTS' } }
        }
      })
    );
    renderAt('/admin/projects/new');

    fireEvent.change(screen.getByLabelText('Project ID *'), { target: { value: 'handbook' } });
    fireEvent.change(screen.getByLabelText('Project name'), { target: { value: 'Handbook' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create and add items' }));

    expect(await screen.findByText('A project with this ID already exists.')).toBeInTheDocument();
  });
});

describe('AdminProjectEditPage – routes', () => {
  test('starts the create form fresh after an existing project', async () => {
    mockApi.fetchAdminProject.mockResolvedValue(makeProject([]));
    function GoToNew() {
      const navigate = useNavigate();
      return (
        <button type="button" onClick={() => navigate('/admin/projects/new')}>
          go to new
        </button>
      );
    }
    render(
      <MemoryRouter initialEntries={['/admin/projects/handbook']}>
        <Routes>
          {['/admin/projects/new', '/admin/projects/:id'].map(routePath => (
            <Route key={routePath} path={routePath} element={<AdminProjectEditPage />} />
          ))}
        </Routes>
        <GoToNew />
      </MemoryRouter>
    );
    await screen.findByTestId('project-side-panel');

    fireEvent.click(screen.getByRole('button', { name: 'go to new' }));
    expect(await screen.findByLabelText('Project ID *')).toHaveValue('');
    expect(screen.getByLabelText('Project name')).toHaveValue('');
  });
});

describe('AdminProjectEditPage – items', () => {
  test('shows each item status and warns about unscanned uploads', async () => {
    mockApi.fetchAdminProject.mockResolvedValue(
      makeProject([
        READY,
        { id: 'i2', kind: 'url', name: 'Intranet', status: 'stale', ref: { url: 'https://intra' } },
        {
          id: 'i3',
          kind: 'upload',
          name: 'broken.pdf',
          status: 'failed',
          error: { code: 'EXTRACT_FAILED', message: 'The PDF is encrypted' }
        },
        {
          id: 'i4',
          kind: 'office365',
          name: 'Lease.docx',
          status: 'failed',
          ref: { providerId: 'o365', fileId: 'f1' },
          provenance: { origin: 'picked' },
          error: { code: 'FETCH_FAILED', message: 'The file could not be read' }
        }
      ])
    );
    renderAt('/admin/projects/handbook');

    expect(await screen.findByText('policies.pdf')).toBeInTheDocument();
    expect(screen.getByTestId('project-side-panel')).toHaveTextContent('Answer briefly.');
    expect(screen.getByText(/~1.2K tokens|~1,200 tokens|~1200 tokens/)).toBeInTheDocument();
    expect(screen.getByText('Outdated')).toBeInTheDocument();
    expect(screen.getByText('The PDF is encrypted')).toBeInTheDocument();
    // Retry reads the item again from its source: offered for the failed
    // cloud document, not for the failed upload, which has no source to read.
    expect(screen.getAllByRole('button', { name: 'Retry' })).toHaveLength(1);
    expect(
      within(screen.getByText('Lease.docx').closest('tr')).getByRole('button', { name: 'Retry' })
    ).toBeInTheDocument();
    expect(
      within(screen.getByText('broken.pdf').closest('tr')).queryByRole('button', { name: 'Retry' })
    ).toBeNull();
    expect(screen.getByRole('button', { name: 'Refresh' })).toBeInTheDocument();
    expect(screen.queryByTestId('project-scan-warning')).toBeNull();
  });

  test('edits the address of a web page item in the add dialog fields', async () => {
    const link = {
      id: 'i2',
      kind: 'url',
      name: 'https://intra/old',
      status: 'ready',
      pinned: false,
      ref: { url: 'https://intra/old' }
    };
    mockApi.fetchAdminProject.mockResolvedValue(makeProject([READY, link]));
    mockApi.updateAdminProjectItem.mockResolvedValue({
      ...link,
      name: 'https://intra/new',
      ref: { url: 'https://intra/new' }
    });
    renderAt('/admin/projects/handbook');

    await screen.findByText('policies.pdf');
    // An upload has no address to change, but it can be edited for its name and
    // its "For the AI" setting; there is no separate rename.
    const uploadRow = screen.getByText('policies.pdf').closest('tr');
    fireEvent.click(within(uploadRow).getByRole('button', { name: 'Edit' }));
    expect(await screen.findByLabelText('For the AI')).toBeInTheDocument();
    expect(screen.queryByLabelText('URL')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByLabelText('For the AI')).toBeNull());

    const row = screen
      .getByText('https://intra/old', { selector: 'div.font-medium' })
      .closest('tr');
    expect(within(row).queryByRole('button', { name: 'Rename' })).toBeNull();
    fireEvent.click(within(row).getByRole('button', { name: 'Edit' }));

    const url = await screen.findByLabelText('URL');
    expect(url).toHaveValue('https://intra/old');
    fireEvent.change(url, { target: { value: 'ftp://nope' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('Enter a valid http(s) URL.')).toBeInTheDocument();
    expect(mockApi.updateAdminProjectItem).not.toHaveBeenCalled();

    fireEvent.change(url, { target: { value: 'https://intra/new' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(mockApi.updateAdminProjectItem).toHaveBeenCalledWith('handbook', 'i2', {
        ref: { url: 'https://intra/new' }
      })
    );
    await waitFor(() => expect(screen.queryByLabelText('URL')).toBeNull());
  });

  test('shows why an edit was refused and keeps the dialog open', async () => {
    const link = {
      id: 'i2',
      kind: 'url',
      name: 'Intranet',
      status: 'ready',
      ref: { url: 'https://intra/old' }
    };
    mockApi.fetchAdminProject.mockResolvedValue(makeProject([link]));
    mockApi.updateAdminProjectItem.mockRejectedValue(new Error('Invalid reference for url'));
    renderAt('/admin/projects/handbook');

    fireEvent.click(await screen.findByRole('button', { name: 'Edit' }));
    fireEvent.change(await screen.findByLabelText('URL'), {
      target: { value: 'https://intra/new' }
    });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('Invalid reference for url')).toBeInTheDocument();
    expect(screen.getByLabelText('URL')).toBeInTheDocument();
  });

  test('polls the project while an item is being extracted', async () => {
    mockApi.fetchAdminProject
      .mockResolvedValueOnce(makeProject([{ ...READY, status: 'pending', text: null }]))
      .mockResolvedValue(makeProject([READY]));
    renderAt('/admin/projects/handbook');

    expect(await screen.findByText('Extracting')).toBeInTheDocument();
    expect(await screen.findByText('Ready', {}, { timeout: 4000 })).toBeInTheDocument();
    expect(mockApi.fetchAdminProject).toHaveBeenCalledTimes(2);
  });

  test('offers to move the ticked items and forgets one that is gone', async () => {
    const pending = { ...READY, id: 'i2', name: 'draft.pdf', status: 'pending', text: null };
    mockApi.fetchAdminProjects.mockResolvedValue([
      makeProject([]),
      { id: 'other', name: { en: 'Other' }, items: [] }
    ]);
    mockApi.fetchAdminProject
      .mockResolvedValueOnce(makeProject([READY, pending]))
      // The poll finds the first item gone (moved or removed by someone else).
      .mockResolvedValue(makeProject([{ ...pending, status: 'ready' }]));
    renderAt('/admin/projects/handbook');

    fireEvent.click(await screen.findByLabelText('Select policies.pdf'));
    const bar = screen.getByTestId('item-selection-bar');
    expect(bar).toHaveTextContent('1 items selected');
    fireEvent.click(within(bar).getByRole('button', { name: 'Move to…' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText('Move or copy items')).toBeInTheDocument();
    expect(dialog).toHaveTextContent('1 items of "Employee handbook"');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

    await waitFor(() => expect(screen.queryByTestId('item-selection-bar')).toBeNull(), {
      timeout: 4000
    });
  });

  test('deletes the ticked items after a confirmation', async () => {
    const second = { ...READY, id: 'i2', name: 'draft.pdf' };
    const third = { ...READY, id: 'i3', name: 'keep.pdf' };
    mockApi.fetchAdminProject
      .mockResolvedValueOnce(makeProject([READY, second, third]))
      .mockResolvedValue(makeProject([third]));
    mockApi.deleteAdminProjectItem.mockResolvedValue(undefined);
    renderAt('/admin/projects/handbook');

    fireEvent.click(await screen.findByLabelText('Select policies.pdf'));
    fireEvent.click(screen.getByLabelText('Select draft.pdf'));
    const bar = screen.getByTestId('item-selection-bar');
    expect(bar).toHaveTextContent('2 items selected');

    // Nothing goes before the admin confirms; denying keeps everything.
    fireEvent.click(within(bar).getByRole('button', { name: 'Delete' }));
    let dialog = await screen.findByRole('alertdialog');
    expect(dialog).toHaveTextContent('Delete 2 items from the project?');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    expect(mockApi.deleteAdminProjectItem).not.toHaveBeenCalled();

    fireEvent.click(within(bar).getByRole('button', { name: 'Delete' }));
    dialog = await screen.findByRole('alertdialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Delete items' }));

    await waitFor(() => expect(mockApi.deleteAdminProjectItem).toHaveBeenCalledTimes(2));
    expect(mockApi.deleteAdminProjectItem).toHaveBeenNthCalledWith(1, 'handbook', 'i1');
    expect(mockApi.deleteAdminProjectItem).toHaveBeenNthCalledWith(2, 'handbook', 'i2');
    await waitFor(() => expect(screen.queryByText('policies.pdf')).toBeNull());
    expect(screen.queryByText('draft.pdf')).toBeNull();
    expect(screen.getByText('keep.pdf')).toBeInTheDocument();
    expect(screen.queryByTestId('item-selection-bar')).toBeNull();
  });

  test('keeps an item that could not be deleted selected and says why', async () => {
    const second = { ...READY, id: 'i2', name: 'draft.pdf' };
    const third = { ...READY, id: 'i3', name: 'gone.pdf' };
    mockApi.fetchAdminProject
      .mockResolvedValueOnce(makeProject([READY, second, third]))
      .mockResolvedValue(makeProject([second]));
    mockApi.deleteAdminProjectItem.mockImplementation(async (_projectId, itemId) => {
      if (itemId === 'i2') throw new Error('The project is locked');
      // Someone else deleted it meanwhile: it is gone, which is what was asked.
      if (itemId === 'i3')
        throw Object.assign(new Error('Item not found'), {
          response: { status: 404, data: { code: 'ITEM_NOT_FOUND' } }
        });
    });
    renderAt('/admin/projects/handbook');

    fireEvent.click(await screen.findByLabelText('Select all items'));
    fireEvent.click(
      within(screen.getByTestId('item-selection-bar')).getByRole('button', { name: 'Delete' })
    );
    const dialog = await screen.findByRole('alertdialog');
    expect(dialog).toHaveTextContent('Delete 3 items from the project?');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Delete items' }));

    expect(
      await screen.findByText('1 items could not be deleted: The project is locked')
    ).toBeInTheDocument();
    expect(mockApi.deleteAdminProjectItem).toHaveBeenCalledTimes(3);
    expect(screen.queryByText('policies.pdf')).toBeNull();
    expect(screen.queryByText('gone.pdf')).toBeNull();
    expect(screen.getByTestId('item-selection-bar')).toHaveTextContent('1 items selected');
    expect(screen.getByLabelText('Select draft.pdf')).toBeChecked();
  });

  test('uploads a file through the multipart helper from the dialog', async () => {
    mockApi.fetchAdminProject.mockResolvedValue(makeProject([]));
    mockApi.uploadAdminProjectItem.mockResolvedValue({ id: 'i9', status: 'pending' });
    renderAt('/admin/projects/handbook');

    fireEvent.click(await screen.findByRole('button', { name: 'Add item' }));
    const dialog = await screen.findByRole('dialog');
    await waitFor(() =>
      expect(within(dialog).getByRole('tab', { name: 'Upload' })).toHaveAttribute(
        'aria-selected',
        'true'
      )
    );
    const input = within(dialog).getByLabelText('File');
    // A ZIP archive is taken too: the admin import route unpacks it.
    await waitFor(() => expect(input).toHaveAttribute('accept', '.pdf,.docx,.zip'));

    const file = new File(['%PDF'], 'guide.pdf', { type: 'application/pdf' });
    fireEvent.change(input, { target: { files: [file] } });
    fireEvent.change(within(dialog).getByLabelText('Name'), { target: { value: 'Guide' } });
    fireEvent.click(within(dialog).getByLabelText('Pinned (always in the prompt)'));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Add' }));

    await waitFor(() =>
      expect(mockApi.uploadAdminProjectItem).toHaveBeenCalledWith('handbook', {
        file,
        name: 'Guide',
        pinned: true
      })
    );
    expect(mockApi.addAdminProjectItem).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });

  test('sends pasted text as a JSON upload item and keeps cloud kinds disabled', async () => {
    mockApi.fetchAdminProject.mockResolvedValue(makeProject([]));
    mockApi.addAdminProjectItem.mockResolvedValue({ id: 'i9', status: 'pending' });
    renderAt('/admin/projects/handbook');

    fireEvent.click(await screen.findByRole('button', { name: 'Add item' }));
    const dialog = await screen.findByRole('dialog');

    fireEvent.click(within(dialog).getByRole('tab', { name: 'OneDrive / SharePoint' }));
    expect(within(dialog).getByText('Coming in a later release.')).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'Add' })).toBeDisabled();

    fireEvent.click(within(dialog).getByRole('tab', { name: 'Text' }));
    // The tab panel is labelled "Text" by its tab as well: ask for the field.
    fireEvent.change(within(dialog).getByRole('textbox', { name: 'Text' }), {
      target: { value: 'Vacation is 30 days.' }
    });
    fireEvent.change(within(dialog).getByLabelText('Name'), { target: { value: 'Vacation' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Add' }));

    await waitFor(() =>
      expect(mockApi.addAdminProjectItem).toHaveBeenCalledWith('handbook', {
        kind: 'upload',
        ref: {},
        name: 'Vacation',
        pinned: false,
        text: 'Vacation is 30 days.'
      })
    );
  });
});

describe('AdminProjectEditPage – settings', () => {
  test('shows the settings as rows and changes the instructions in a dialog that saves at once', async () => {
    mockApi.fetchAdminProject.mockResolvedValue(makeProject([]));
    mockApi.updateAdminProject.mockResolvedValue({
      ...makeProject([]),
      instructions: 'Cite the handbook.'
    });
    renderAt('/admin/projects/handbook');

    const panel = await screen.findByTestId('project-side-panel');
    expect(panel).toHaveTextContent('Answer briefly.');
    // No form beside the items: nothing to save at the bottom of the column.
    expect(screen.queryByRole('button', { name: 'Save' })).toBeNull();

    fireEvent.click(within(panel).getByRole('button', { name: 'Edit instructions' }));
    const dialog = await screen.findByRole('dialog');
    const save = within(dialog).getByRole('button', { name: 'Save' });
    expect(save).toBeDisabled();
    fireEvent.change(within(dialog).getByLabelText('Instructions'), {
      target: { value: 'Cite the handbook.' }
    });
    fireEvent.click(save);

    await waitFor(() =>
      expect(mockApi.updateAdminProject).toHaveBeenCalledWith(
        'handbook',
        expect.objectContaining({ instructions: 'Cite the handbook.', tags: ['policy'] })
      )
    );
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(panel).toHaveTextContent('Cite the handbook.');
    expect(panel).toHaveTextContent('Saved.');
  });

  test('a name is required', async () => {
    mockApi.fetchAdminProject.mockResolvedValue(makeProject([]));
    renderAt('/admin/projects/handbook');

    const panel = await screen.findByTestId('project-side-panel');
    fireEvent.click(within(panel).getByRole('button', { name: 'Edit name and description' }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.change(within(dialog).getByLabelText('Project name'), { target: { value: '' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
    expect(await within(dialog).findByText('A name is required.')).toBeInTheDocument();
    expect(mockApi.updateAdminProject).not.toHaveBeenCalled();
  });
});

describe('AdminProjectEditPage – availability', () => {
  async function openAvailability() {
    const panel = await screen.findByTestId('project-side-panel');
    fireEvent.click(within(panel).getByRole('button', { name: 'Change visibility' }));
    return screen.findByRole('dialog');
  }

  test('one choice replaces Enabled and Published; "everyone" says what it opens before saving', async () => {
    mockApi.fetchAdminProject.mockResolvedValue(makeProject([]));
    mockApi.updateAdminProject.mockResolvedValue({ ...makeProject([]), published: true });
    renderAt('/admin/projects/handbook');

    const dialog = await openAvailability();
    const apps = within(dialog).getByRole('radio', { name: /Linked apps only/ });
    const everyone = within(dialog).getByRole('radio', { name: /Everyone signed in/ });
    expect(within(dialog).queryByRole('checkbox', { name: 'Published' })).toBeNull();
    expect(apps).toBeChecked();
    // The consequence is on screen and tied to the choice, not hidden in a tooltip.
    expect(everyone).toHaveAccessibleDescription(/even without access to the apps/);
    expect(everyone).toHaveAccessibleDescription(/project catalog/);

    fireEvent.click(everyone);
    expect(everyone).toBeChecked();
    // No second dialog over this one: the warning sits beside the button.
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(dialog).toHaveTextContent('It is then listed in the project catalog.');

    fireEvent.click(within(dialog).getByRole('button', { name: 'Make available' }));
    await waitFor(() =>
      expect(mockApi.updateAdminProject).toHaveBeenCalledWith(
        'handbook',
        expect.objectContaining({ enabled: true, published: true })
      )
    );
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(screen.getByTestId('project-availability-badge')).toHaveTextContent(
      'Everyone signed in'
    );
  });

  test('"off" disables and unpublishes without a warning', async () => {
    mockApi.fetchAdminProject.mockResolvedValue({ ...makeProject([]), published: true });
    mockApi.updateAdminProject.mockResolvedValue(makeProject([]));
    renderAt('/admin/projects/handbook');

    const dialog = await openAvailability();
    expect(within(dialog).getByRole('radio', { name: /Everyone signed in/ })).toBeChecked();
    fireEvent.click(within(dialog).getByRole('radio', { name: /^Off/ }));
    expect(dialog).not.toHaveTextContent('It is then listed in the project catalog.');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(mockApi.updateAdminProject).toHaveBeenCalledWith(
        'handbook',
        expect.objectContaining({ enabled: false, published: false })
      )
    );
  });
});

describe('AdminProjectEditPage – create availability', () => {
  test('"everyone" asks first in a dialog above the page', async () => {
    renderAt('/admin/projects/new');

    const apps = screen.getByRole('radio', { name: /Linked apps only/ });
    const everyone = screen.getByRole('radio', { name: /Everyone signed in/ });
    fireEvent.click(everyone);
    const confirm = await screen.findByRole('alertdialog');
    // Rendered into the body, out of any sticky or scrolling column.
    expect(confirm.closest('form')).toBeNull();
    fireEvent.click(within(confirm).getByRole('button', { name: 'Cancel' }));
    expect(apps).toBeChecked();

    fireEvent.click(everyone);
    fireEvent.click(
      within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Make available' })
    );
    expect(everyone).toBeChecked();
  });
});

describe('AdminProjectEditPage – try in chat', () => {
  async function openPage() {
    mockApi.fetchAdminProject.mockResolvedValue(makeProject([READY]));
    renderAt('/admin/projects/handbook');
    return screen.findByRole('button', { name: 'Try in chat' });
  }

  test('opens the chat beside the page for this project and closes it again', async () => {
    const button = await openPage();
    expect(button).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByTestId('project-test-panel')).toBeNull();

    fireEvent.click(button);
    const panel = await screen.findByTestId('project-test-panel');
    expect(panel).toHaveAttribute('data-project', 'handbook');
    expect(panel).toHaveTextContent('1 items');
    expect(screen.getByRole('button', { name: 'Hide chat' })).toHaveAttribute(
      'aria-expanded',
      'true'
    );

    fireEvent.click(screen.getByRole('button', { name: 'close panel' }));
    await waitFor(() => expect(screen.queryByTestId('project-test-panel')).toBeNull());
    expect(screen.getByRole('button', { name: 'Try in chat' })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Try in chat' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Hide chat' }));
    await waitFor(() => expect(screen.queryByTestId('project-test-panel')).toBeNull());
  });

  test('keeps the item checks apart: Test still tests the items, not the chat', async () => {
    mockApi.testAdminProject.mockResolvedValue({ success: true, duration: 5, items: [] });
    await openPage();
    fireEvent.click(screen.getByRole('button', { name: 'Test' }));
    await waitFor(() => expect(mockApi.testAdminProject).toHaveBeenCalledWith('handbook'));
    expect(screen.queryByTestId('project-test-panel')).toBeNull();
  });

  test('offers no chat while the project does not exist yet', async () => {
    renderAt('/admin/projects/new');
    await screen.findByLabelText('Project name');
    expect(screen.queryByRole('button', { name: 'Try in chat' })).toBeNull();
  });
});

describe('AdminProjectEditPage – the one project page', () => {
  const ITEMS = [
    {
      id: 'itm_home',
      kind: 'url',
      name: 'https://www.intrafind.com',
      ref: { url: 'https://www.intrafind.com' },
      storage: 'link',
      status: 'ready',
      pinned: false
    },
    {
      id: 'itm_docs',
      kind: 'upload',
      name: 'handbook.md',
      storage: 'text',
      status: 'ready',
      pinned: false,
      provenance: { origin: 'uploaded' },
      text: { tokens: 1200 }
    }
  ];

  test('has no separate edit mode: add, remove and the AI mode are there at once', async () => {
    mockApi.fetchAdminProject.mockResolvedValue(makeProject(ITEMS));
    renderAt('/admin/projects/handbook');
    await screen.findByRole('heading', { level: 1, name: /Employee handbook/ });

    expect(screen.queryByRole('link', { name: 'Edit items' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Add item' })).toBeEnabled();
    expect(screen.getAllByRole('button', { name: 'Remove item' })).toHaveLength(2);
    // A document's mode ("Normal", "Pinned", "Not for AI") is set in its edit dialog,
    // not in the table.
    expect(screen.queryByLabelText(/^Use of .* by the AI$/)).not.toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: 'Edit' })).toHaveLength(2);
  });

  test('changes the AI mode of one document in its edit dialog', async () => {
    mockApi.fetchAdminProject.mockResolvedValue(makeProject(ITEMS));
    mockApi.updateAdminProjectItem.mockResolvedValue({ ...ITEMS[0], excludedFromAi: true });
    renderAt('/admin/projects/handbook');
    await screen.findByRole('heading', { level: 1, name: /Employee handbook/ });
    const row = screen
      .getByText('https://www.intrafind.com', { selector: 'div.font-medium' })
      .closest('tr');
    fireEvent.click(within(row).getByRole('button', { name: 'Edit' }));

    fireEvent.change(await screen.findByLabelText('For the AI'), {
      target: { value: 'excluded' }
    });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() =>
      expect(mockApi.updateAdminProjectItem).toHaveBeenCalledWith('handbook', 'itm_home', {
        pinned: false,
        excludedFromAi: true
      })
    );
  });

  test('lists what links the project', async () => {
    mockApi.fetchAdminProject.mockResolvedValue(makeProject(ITEMS));
    mockApi.fetchAdminProjectDependencies.mockResolvedValue([
      { type: 'app', id: 'handbook-bot', name: 'Handbook Bot' }
    ]);
    renderAt('/admin/projects/handbook');

    expect(await screen.findByRole('link', { name: 'Handbook Bot' })).toHaveAttribute(
      'href',
      '/admin/apps/handbook-bot'
    );
  });

  test('says so when the links could not be loaded', async () => {
    mockApi.fetchAdminProject.mockResolvedValue(makeProject(ITEMS));
    mockApi.fetchAdminProjectDependencies.mockRejectedValue(new Error('boom'));
    jest.spyOn(console, 'error').mockImplementation(() => {});
    renderAt('/admin/projects/handbook');

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'The apps, workflows and agents that link this project could not be loaded.'
    );
    console.error.mockRestore();
  });

  test('estimates the tokens per project and per item', async () => {
    mockApi.fetchAdminProject.mockResolvedValue(makeProject(ITEMS));
    mockApi.estimateAdminProject.mockResolvedValue({
      projectId: 'handbook',
      tokens: 31200,
      budgetTokens: 50000,
      share: 0.624,
      minContextWindow: 78000,
      unmeasured: 0,
      recommendation: 'prompt',
      reason: 'tight',
      items: [
        { id: 'itm_home', ok: true, tokens: 30000, recommendation: 'search', reason: 'large' },
        { id: 'itm_docs', ok: true, tokens: 1200, recommendation: 'prompt', reason: 'small' }
      ]
    });
    renderAt('/admin/projects/handbook');
    await screen.findByRole('heading', { level: 1 });

    fireEvent.click(screen.getByRole('button', { name: 'Estimate tokens' }));

    expect(await screen.findByTestId('project-estimate')).toHaveTextContent(
      '~31.2K tokens in total'
    );
    expect(screen.getByTestId('item-estimate-itm_home')).toHaveTextContent('Search');
    expect(screen.getByTestId('item-estimate-itm_docs')).toHaveTextContent('Prompt');
  });

  test('lets an admin edit the text of an uploaded document from its preview', async () => {
    mockApi.fetchAdminProject.mockResolvedValue(makeProject(ITEMS));
    mockApi.fetchAdminProjectItemText.mockResolvedValue({
      text: 'Old text',
      chars: 8,
      truncated: false
    });
    mockApi.updateAdminProjectItemText.mockResolvedValue({ ...ITEMS[1], text: { tokens: 3 } });
    renderAt('/admin/projects/handbook');
    await screen.findByRole('heading', { level: 1 });

    fireEvent.click(screen.getAllByRole('button', { name: 'Preview text' })[1]);
    fireEvent.click(await screen.findByRole('button', { name: 'Edit text' }));
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'New text' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() =>
      expect(mockApi.updateAdminProjectItemText).toHaveBeenCalledWith(
        'handbook',
        'itm_docs',
        'New text'
      )
    );
  });
});
