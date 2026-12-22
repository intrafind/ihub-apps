// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The sources of a scheduled task: the project "Add item" dialog in the task
 * editor (`TaskFilesSection`, `TaskSourceDialog`), what its requests become for
 * the task's file endpoint (`utils/taskSources`), and whole projects.
 */
import '@testing-library/jest-dom';
import { useState } from 'react';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';

const mockT = (key, defaultValue, options) => {
  const values = typeof defaultValue === 'object' ? defaultValue : options;
  const template =
    typeof defaultValue === 'string'
      ? defaultValue
      : (values?.[values?.count === 1 ? 'defaultValue_one' : 'defaultValue_other'] ??
        values?.defaultValue ??
        key);
  return String(template).replace(/\{\{(\w+)\}\}/g, (_, name) => String(values?.[name] ?? ''));
};
const mockTranslation = { t: mockT, i18n: { language: 'en' } };
jest.mock('react-i18next', () => ({ useTranslation: () => mockTranslation }));

const mockFiles = { list: jest.fn(), upload: jest.fn(), remove: jest.fn() };
const mockApi = {
  checkPickerUrl: jest.fn(),
  fetchPickerPages: jest.fn(),
  fetchProject: jest.fn(),
  fetchProjects: jest.fn(),
  fetchProjectCatalog: jest.fn()
};
jest.mock('../../../client/src/api', () => ({
  __esModule: true,
  checkPickerUrl: (...args) => mockApi.checkPickerUrl(...args),
  fetchPickerPages: (...args) => mockApi.fetchPickerPages(...args),
  fetchProject: (...args) => mockApi.fetchProject(...args),
  fetchProjects: (...args) => mockApi.fetchProjects(...args),
  fetchProjectCatalog: (...args) => mockApi.fetchProjectCatalog(...args),
  scheduledTaskFilesApi: {
    list: (...args) => mockFiles.list(...args),
    upload: (...args) => mockFiles.upload(...args),
    remove: (...args) => mockFiles.remove(...args)
  }
}));

const KINDS = [
  { id: 'upload', name: { en: 'File' } },
  { id: 'url', name: { en: 'Website' } },
  { id: 'page', name: { en: 'iHub page' } },
  { id: 'project-item', name: { en: 'From another project' } }
];
let mockUploads;
let mockProjectsOn;
let mockProjectsConfig;
jest.mock('../../../client/src/shared/contexts/PlatformConfigContext', () => ({
  __esModule: true,
  usePlatformConfig: () => ({ platformConfig: { uploads: mockUploads } })
}));
jest.mock('../../../client/src/features/projects/hooks/useProjects', () => ({
  __esModule: true,
  useProjectsAvailability: () => ({ projectsEnabled: mockProjectsOn }),
  useProjectsConfig: () => ({ config: mockProjectsConfig, loading: false })
}));
jest.mock('../../../client/src/utils/runtimeBasePath', () => ({
  __esModule: true,
  buildPath: path => path,
  buildAssetUrl: path => path
}));
jest.mock('../../../client/src/shared/components/Icon', () => ({
  __esModule: true,
  default: ({ name }) => <span data-testid={`icon-${name}`} />
}));

const TaskFilesSection =
  require('../../../client/src/features/tasks/components/TaskFilesSection').default;
const { taskFileErrorText } = require('../../../client/src/features/tasks/utils/taskSourceErrors');
const {
  buildTaskDestination,
  canUseProjectDocument,
  hasProjectDocument,
  projectDocumentRequest,
  requestEntry
} = require('../../../client/src/features/tasks/utils/taskSources');

const PROJECT = {
  id: 'prj_1',
  name: 'Tender',
  ownership: 'user',
  permissions: { isOwner: true, canUse: true },
  items: [
    { id: 'pi_1', name: 'offer.pdf', kind: 'upload', status: 'ready' },
    { id: 'pi_2', name: 'secret.pdf', kind: 'upload', status: 'ready', excludedFromAi: true }
  ]
};

beforeEach(() => {
  [...Object.values(mockApi), ...Object.values(mockFiles)].forEach(fn => fn.mockReset());
  mockUploads = { enabled: true, storageMode: 'original_and_text' };
  mockProjectsOn = true;
  mockProjectsConfig = { kinds: KINDS, upload: { available: true } };
  mockFiles.list.mockResolvedValue({ items: [] });
  mockFiles.upload.mockResolvedValue({ file: { id: 'file_1', name: 'stored' } });
  mockApi.fetchProjects.mockResolvedValue([PROJECT]);
  mockApi.fetchProjectCatalog.mockResolvedValue({ items: [] });
  mockApi.fetchProject.mockResolvedValue(PROJECT);
  mockApi.fetchPickerPages.mockResolvedValue([]);
});

/** The section with the state its page holds. */
function Editor({ onChange, ...props }) {
  const [staged, setStaged] = useState([]);
  const [projectIds, setProjectIds] = useState(props.projectIds || []);
  onChange?.({ staged, projectIds });
  return (
    <TaskFilesSection
      {...props}
      staged={staged}
      onStagedChange={setStaged}
      projectIds={projectIds}
      onProjectIdsChange={ids => setProjectIds(ids)}
    />
  );
}

const openDialog = async () => {
  fireEvent.click(await screen.findByTestId('task-sources-add'));
  return screen.findByRole('dialog');
};
const submit = dialog =>
  fireEvent.submit(within(dialog).getByRole('button', { name: 'Add' }).closest('form'));

describe('the sources of a saved task', () => {
  it('lists files with their origin, storage state and refresh', async () => {
    mockFiles.list.mockResolvedValue({
      items: [
        {
          id: 'file_1',
          name: 'style-guide.docx',
          mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
          bytes: 2048,
          hasOriginal: true,
          canUseAsTemplate: true
        },
        {
          id: 'file_2',
          name: 'Prices',
          mimeType: 'text/html',
          bytes: 10,
          source: { kind: 'url', ref: { url: 'https://example.com/prices' }, refreshOnRun: true }
        }
      ]
    });
    render(<Editor taskId="task_1" />);
    const section = await screen.findByTestId('task-files-section');
    expect(await within(section).findByText('style-guide.docx')).toBeInTheDocument();
    expect(section).toHaveTextContent('DOCX');
    expect(section).toHaveTextContent('Original saved');
    expect(section).toHaveTextContent('usable as a template');
    expect(section).toHaveTextContent('https://example.com/prices · read again before every run');
  });

  it('uploads picked files one by one and says what the server refused', async () => {
    mockFiles.upload
      .mockResolvedValueOnce({ id: 'file_1', name: 'a.txt' })
      .mockRejectedValueOnce({ response: { data: { code: 'QUOTA_CHAT_FILES' } } });
    render(<Editor taskId="task_1" />);
    const dialog = await openDialog();
    const first = new File(['a'], 'a.txt', { type: 'text/plain' });
    const second = new File(['b'], 'b.txt', { type: 'text/plain' });
    fireEvent.change(within(dialog).getByLabelText('File'), {
      target: { files: [first, second] }
    });
    submit(dialog);
    expect(await within(dialog).findByRole('alert')).toHaveTextContent(
      'b.txt: This task has reached its limit for attached files.'
    );
    expect(mockFiles.upload.mock.calls).toEqual([
      ['task_1', first],
      ['task_1', second]
    ]);
    expect(mockFiles.list).toHaveBeenCalledTimes(2);
  });

  it('adds a website that is read again before every run, and does not submit the editor', async () => {
    const onSubmit = jest.fn(event => event.preventDefault());
    render(
      <form onSubmit={onSubmit}>
        <Editor taskId="task_1" />
      </form>
    );
    const dialog = await openDialog();
    fireEvent.click(within(dialog).getByRole('tab', { name: 'Website' }));
    expect(within(dialog).getByLabelText('Read again before every run')).toBeChecked();
    expect(within(dialog).queryByText(/Pinned/)).not.toBeInTheDocument();
    fireEvent.change(within(dialog).getByRole('textbox', { name: /URL|address/i }), {
      target: { value: 'https://example.com/prices' }
    });
    submit(dialog);
    await waitFor(() =>
      expect(mockFiles.upload).toHaveBeenCalledWith('task_1', {
        source: { kind: 'url', ref: { url: 'https://example.com/prices' }, refreshOnRun: true }
      })
    );
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it('removes a file from the task', async () => {
    mockFiles.list.mockResolvedValue({
      items: [{ id: 'file_1', name: 'a.txt', mimeType: 'text/plain', bytes: 1 }]
    });
    mockFiles.remove.mockResolvedValue(undefined);
    render(<Editor taskId="task_1" />);
    fireEvent.click(await screen.findByRole('button', { name: 'Remove a.txt' }));
    await waitFor(() => expect(mockFiles.remove).toHaveBeenCalledWith('task_1', 'file_1'));
  });
});

describe('projects of a task', () => {
  it('adds a whole project to the task, not to its files', async () => {
    let state;
    render(<Editor taskId="task_1" onChange={next => (state = next)} />);
    const dialog = await openDialog();
    fireEvent.click(within(dialog).getByRole('tab', { name: 'Project' }));
    fireEvent.click(await within(dialog).findByRole('option', { name: /Tender/ }));
    expect(within(dialog).getByLabelText('The whole project')).toBeChecked();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Add project' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(state.projectIds).toEqual(['prj_1']);
    expect(screen.getByText('Tender')).toBeInTheDocument();
    expect(
      screen.getByText('Save the task to keep the changes to its projects.')
    ).toBeInTheDocument();
    expect(mockFiles.upload).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Remove Tender' }));
    expect(state.projectIds).toEqual([]);
  });

  it('adds single documents, without the ones the AI may not read', async () => {
    render(<Editor taskId="task_1" />);
    const dialog = await openDialog();
    fireEvent.click(within(dialog).getByRole('tab', { name: 'Project' }));
    fireEvent.click(await within(dialog).findByRole('option', { name: /Tender/ }));
    fireEvent.click(within(dialog).getByLabelText('Single documents'));
    fireEvent.click(await within(dialog).findByRole('checkbox', { name: /offer\.pdf/ }));
    expect(within(dialog).queryByText('secret.pdf')).not.toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Add 1 document' }));
    await waitFor(() =>
      expect(mockFiles.upload).toHaveBeenCalledWith('task_1', {
        name: 'offer.pdf',
        source: {
          kind: 'project-item',
          ref: { projectId: 'prj_1', itemId: 'pi_1' },
          refreshOnRun: true
        }
      })
    );
  });

  it('marks a linked document the task has already, and holds the dialog while it adds', async () => {
    mockApi.fetchProject.mockResolvedValue({
      ...PROJECT,
      items: [
        ...PROJECT.items,
        { id: 'pi_3', name: 'FAQ', kind: 'page', ref: { pageId: 'faq' }, status: 'ready' }
      ]
    });
    mockFiles.list.mockResolvedValue({
      items: [{ id: 'file_1', name: 'FAQ.md', source: { kind: 'page', ref: { pageId: 'faq' } } }]
    });
    let finish;
    mockFiles.upload.mockReturnValue(new Promise(resolve => (finish = resolve)));
    render(<Editor taskId="task_1" />);
    await screen.findByText('FAQ.md');
    const dialog = await openDialog();
    fireEvent.click(within(dialog).getByRole('tab', { name: 'Project' }));
    fireEvent.click(await within(dialog).findByRole('option', { name: /Tender/ }));
    fireEvent.click(within(dialog).getByLabelText('Single documents'));
    expect(await within(dialog).findByRole('checkbox', { name: /FAQ/ })).toBeDisabled();
    fireEvent.click(within(dialog).getByRole('checkbox', { name: /offer\.pdf/ }));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Add 1 document' }));
    fireEvent.click(within(dialog).getByRole('tab', { name: 'Text' }));
    expect(within(dialog).getByRole('tab', { name: 'Project' })).toHaveAttribute(
      'aria-selected',
      'true'
    );
    finish({ id: 'file_2', name: 'offer.pdf' });
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });

  it('names its projects in the language of the page', async () => {
    mockApi.fetchProject.mockResolvedValue({ ...PROJECT, name: { en: 'Tender', de: 'Angebot' } });
    const { rerender } = render(<Editor taskId="task_1" projectIds={['prj_1']} />);
    expect(await screen.findByText('Tender')).toBeInTheDocument();
    mockTranslation.i18n = { language: 'de' };
    rerender(<Editor taskId="task_1" projectIds={['prj_1']} />);
    expect(await screen.findByText('Angebot')).toBeInTheDocument();
    mockTranslation.i18n = { language: 'en' };
  });

  it('offers only the documents where the app takes no personal project', async () => {
    render(<Editor taskId="task_1" app={{ id: 'a', features: { userProjects: false } }} />);
    const dialog = await openDialog();
    fireEvent.click(within(dialog).getByRole('tab', { name: 'Project' }));
    fireEvent.click(await within(dialog).findByRole('option', { name: /Tender/ }));
    expect(within(dialog).getByLabelText('The whole project')).toBeDisabled();
    expect(within(dialog).getByLabelText('Single documents')).toBeChecked();
    expect(dialog).toHaveTextContent("The task's app does not work with this project.");
  });

  it('names a project the viewer cannot open', async () => {
    mockApi.fetchProject.mockRejectedValue(new Error('gone'));
    render(<Editor taskId="task_1" projectIds={['prj_9']} />);
    expect(await screen.findByText('A project you cannot open')).toBeInTheDocument();
  });
});

describe('a task that does not exist yet', () => {
  it('holds its sources until it is saved', async () => {
    let state;
    render(<Editor taskId={null} onChange={next => (state = next)} />);
    const dialog = await openDialog();
    fireEvent.click(within(dialog).getByRole('tab', { name: 'Text' }));
    fireEvent.change(within(dialog).getAllByRole('textbox')[0], {
      target: { value: '\nTone of voice\nShort sentences.' }
    });
    submit(dialog);
    expect(await screen.findByText('Tone of voice')).toBeInTheDocument();
    expect(state.staged[0].payload).toEqual({
      name: 'Tone of voice',
      mimeType: 'text/plain',
      text: '\nTone of voice\nShort sentences.'
    });
    expect(mockFiles.list).not.toHaveBeenCalled();
    expect(mockFiles.upload).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Remove Tone of voice' }));
    expect(state.staged).toEqual([]);
  });
});

describe('the dialog while its editor renders again', () => {
  it('keeps what it loaded', async () => {
    const { rerender } = render(<Editor taskId={null} />);
    const dialog = await openDialog();
    fireEvent.click(within(dialog).getByRole('tab', { name: 'Project' }));
    await within(dialog).findByRole('option', { name: /Tender/ });
    rerender(<Editor taskId={null} />);
    await within(dialog).findByRole('option', { name: /Tender/ });
    expect(mockApi.fetchProjects).toHaveBeenCalledTimes(1);
  });
});

describe('what the installation offers', () => {
  const tabNames = dialog =>
    within(dialog)
      .queryAllByRole('tab')
      .map(tab => tab.textContent);

  it('offers uploads and texts only where projects are off', async () => {
    mockProjectsOn = false;
    render(<Editor taskId="task_1" />);
    expect(tabNames(await openDialog())).toEqual(['Upload', 'Text']);
  });

  it('offers whole projects only where uploads are off, and nothing without projects', async () => {
    mockUploads = { enabled: false };
    const { unmount } = render(<Editor taskId="task_1" />);
    const dialog = await openDialog();
    fireEvent.click(await within(dialog).findByRole('option', { name: /Tender/ }));
    expect(within(dialog).queryByLabelText('Single documents')).not.toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'Add project' })).toBeEnabled();
    expect(mockFiles.list).not.toHaveBeenCalled();
    unmount();
    mockProjectsOn = false;
    const off = render(<Editor taskId="task_1" />);
    expect(off.container).toBeEmptyDOMElement();
  });

  it('takes no uploads where only text is kept', async () => {
    mockUploads = { enabled: true, storageMode: 'client_text_only' };
    render(<Editor taskId="task_1" />);
    expect(tabNames(await openDialog())).toEqual(['Text', 'Website', 'iHub page', 'Project']);
  });

  it('gives a task set up for users no source of one person’s account', async () => {
    mockProjectsConfig = {
      ...mockProjectsConfig,
      kinds: [
        ...KINDS,
        { id: 'ifinder-document', name: 'iFinder' },
        { id: 'nextcloud', name: 'NC' }
      ]
    };
    render(<Editor taskId="sa-1" assigned help="Every user's copy gets the sources." />);
    expect(screen.getByText("Every user's copy gets the sources.")).toBeInTheDocument();
    expect(tabNames(await openDialog())).toEqual([
      'Upload',
      'Text',
      'Website',
      'iHub page',
      'Project'
    ]);
  });
});

describe('taskSources', () => {
  it('gives an iHub page the language of the user, and a source its own option', () => {
    const page = requestEntry(
      { kind: 'page', ref: { pageId: 'faq' }, pinned: false },
      { language: 'de', displayName: 'Fragen' }
    );
    expect(page.name).toBe('Fragen');
    expect(page.payload).toEqual({
      source: { kind: 'page', ref: { pageId: 'faq', language: 'de' }, refreshOnRun: false }
    });
    const crawled = requestEntry({
      kind: 'url',
      ref: { url: 'https://example.com/' },
      name: 'Home',
      pinned: true,
      crawlId: 'c1'
    });
    expect(crawled.payload).toEqual({
      name: 'Home',
      source: { kind: 'url', ref: { url: 'https://example.com/' }, refreshOnRun: true }
    });
  });

  it('adds a link of a project as what it points to', () => {
    const link = { id: 'i', name: 'Doc', kind: 'ifinder-document', ref: { documentId: 'd1' } };
    expect(projectDocumentRequest('prj_1', link, { pinned: true })).toMatchObject({
      kind: 'ifinder-document',
      ref: { documentId: 'd1' }
    });
    expect(
      projectDocumentRequest(
        'prj_1',
        { id: 'i', name: 'Site', kind: 'url', ref: { url: 'https://example.com' } },
        { pinned: true }
      )
    ).toMatchObject({ kind: 'project-item', ref: { projectId: 'prj_1', itemId: 'i' } });
    expect(hasProjectDocument('prj_1', link, [{ kind: 'ifinder-document', ref: link.ref }])).toBe(
      true
    );
    expect(hasProjectDocument('prj_1', link, [{ kind: 'page', ref: { pageId: 'd1' } }])).toBe(
      false
    );
    expect(canUseProjectDocument({ status: 'ready', kind: 'ifinder-query' })).toBe(false);
    expect(canUseProjectDocument({ status: 'failed', kind: 'upload' })).toBe(false);
  });

  it('answers the iFinder browser like a batch add', async () => {
    const addItem = jest
      .fn()
      .mockResolvedValueOnce({ id: 'file_1' })
      .mockRejectedValueOnce({ code: 'SOURCE_FORBIDDEN' });
    const destination = buildTaskDestination({
      taskId: 'task_1',
      existingDocumentIds: ['old'],
      addItem,
      errorCode: error => error.code
    });
    const entries = [
      { documentId: 'old' },
      { documentId: 'new', profile: 'contracts', title: 'New' },
      { documentId: 'no' }
    ];
    expect(await destination.add(entries)).toEqual({
      items: [{ id: 'file_1' }],
      added: ['new'],
      alreadyMember: ['old'],
      skipped: [{ documentId: 'no', code: 'FORBIDDEN' }]
    });
    expect(addItem).toHaveBeenNthCalledWith(1, {
      kind: 'ifinder-document',
      ref: { documentId: 'new', searchProfile: 'contracts' },
      name: 'New',
      pinned: true
    });
    // A retry leaves out what is there now.
    addItem.mockResolvedValueOnce({ id: 'file_2' });
    expect((await destination.add(entries)).added).toEqual(['no']);
  });

  it('words the codes the server answers with', () => {
    expect(taskFileErrorText('QUOTA_FILE_BYTES', mockT)).toMatch(/too large/);
    expect(taskFileErrorText('QUOTA_USER_BYTES', mockT)).toMatch(/storage is full/);
    expect(taskFileErrorText('SCAN_REJECTED', mockT)).toMatch(/security scan/);
    expect(taskFileErrorText('SOURCE_FORBIDDEN', mockT)).toMatch(/no access/);
    expect(taskFileErrorText('SOMETHING_ELSE', mockT)).toMatch(/could not be attached/);
  });
});
