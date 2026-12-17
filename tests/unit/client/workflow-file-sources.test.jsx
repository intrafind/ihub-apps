// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Where a workflow's file input takes files from: "Add files" offers upload, a
 * connected storage, a project and iFinder to a signed-in user. Project files
 * and iFinder documents are sent as references; a search input takes a picked
 * iFinder search, with its filters.
 */
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom';

const mockPost = jest.fn();
jest.mock('../../../client/src/api/client', () => ({
  apiClient: { post: (...args) => mockPost(...args) }
}));
jest.mock('../../../client/src/api/endpoints/models', () => ({
  fetchModels: jest.fn().mockResolvedValue([])
}));
const mockProbe = jest.fn();
jest.mock('../../../client/src/api/endpoints/integrationFiles', () => ({
  fetchIntegrationFilesProbe: (...args) => mockProbe(...args)
}));
jest.mock('../../../client/src/api/endpoints/projects', () => ({
  fetchProject: jest.fn().mockResolvedValue({
    id: 'p1',
    items: [
      { id: 'i1', name: 'Lease.pdf', status: 'ready' },
      { id: 'i2', name: 'Draft.docx', status: 'failed' },
      { id: 'i3', name: 'Notes.txt', status: 'stale' }
    ]
  })
}));
let mockPicked;
jest.mock('../../../client/src/features/upload/components/UnifiedUploader', () => ({
  __esModule: true,
  default: ({ children, openDialogRef, onFileSelect }) => {
    if (openDialogRef) openDialogRef.current = () => onFileSelect(mockPicked);
    return children;
  }
}));
// The iFinder browser stand-in: one button adds a document, one hands over a search.
jest.mock('../../../client/src/features/chat/ifinder/IFinderChatAttachDialog', () => ({
  __esModule: true,
  default: ({ destination, onClose, title }) => (
    <div data-testid="ifinder-browser" aria-label={title}>
      {destination.add && (
        <button
          type="button"
          onClick={() =>
            destination.add([{ documentId: 'doc-7', title: 'Contract 7', profile: 'law' }])
          }
        >
          add document
        </button>
      )}
      {destination.saveSearch && (
        <button
          type="button"
          onClick={() =>
            destination.saveSearch({
              ref: {
                query: 'lease',
                searchProfile: 'law',
                filters: [{ field: 'year', values: ['2025'] }]
              },
              name: 'Leases 2025'
            })
          }
        >
          use search
        </button>
      )}
      <button type="button" onClick={onClose}>
        close browser
      </button>
    </div>
  )
}));
jest.mock('../../../client/src/features/upload/components/CloudStoragePicker', () => ({
  __esModule: true,
  default: ({ onFileSelect }) => (
    <button
      type="button"
      onClick={() => onFileSelect([{ fileName: 'cloud.txt', fileType: 'text/plain' }])}
    >
      pick from storage
    </button>
  )
}));
jest.mock('../../../client/src/shared/components/Icon', () => ({
  __esModule: true,
  default: () => null
}));
jest.mock('../../../client/src/shared/components/LoadingSpinner', () => ({
  __esModule: true,
  default: () => null
}));
jest.mock('../../../client/src/utils/runtimeBasePath', () => ({
  buildApiUrl: p => `/api/${p}`,
  buildPath: p => p,
  buildAssetUrl: p => p
}));
jest.mock('../../../client/src/shared/contexts/authContextValue', () => ({
  useOptionalAuth: () => ({ user: { id: 'dana', groups: ['users'] } })
}));
jest.mock('../../../client/src/shared/contexts/PlatformConfigContext', () => ({
  usePlatformConfig: () => ({
    platformConfig: {
      cloudStorage: {
        providers: [{ id: 'nc', type: 'nextcloud', displayName: 'Nextcloud', enabled: true }]
      }
    }
  })
}));
jest.mock('../../../client/src/features/projects/hooks/useProjects', () => ({
  useUsableProjects: () => ({
    available: true,
    loading: false,
    error: null,
    projects: [{ id: 'p1', name: { en: 'Tenancy' }, owner: 'dana', ownerId: 'dana' }]
  })
}));
jest.mock('react-i18next', () => {
  const en = require('../../../shared/i18n/en.json');
  const lookup = key => key.split('.').reduce((node, part) => node?.[part], en);
  const translate = (key, fallbackOrOptions, maybeOptions) => {
    const options = typeof fallbackOrOptions === 'object' ? fallbackOrOptions : maybeOptions || {};
    const fallback = typeof fallbackOrOptions === 'string' ? fallbackOrOptions : key;
    let text = lookup(key);
    if (typeof text !== 'string' && options.count !== undefined) {
      text = lookup(`${key}_${options.count === 1 ? 'one' : 'other'}`);
    }
    if (typeof text !== 'string') text = fallback;
    return Object.entries(options).reduce(
      (out, [name, value]) => out.replaceAll(`{{${name}}}`, String(value)),
      text
    );
  };
  const translation = { t: translate, i18n: { language: 'en' } };
  return { useTranslation: () => translation };
});

// The dialog scrolls the first missing field into view.
Element.prototype.scrollIntoView = jest.fn();

const StartWorkflowModal =
  require('../../../client/src/features/workflows/components/StartWorkflowModal').default;
const {
  resetWorkflowFileSourceProbesForTests
} = require('../../../client/src/features/workflows/components/WorkflowFileSources');

const workflowWith = inputs => ({
  id: 'review',
  name: { en: 'Review' },
  schemaVersion: 2,
  steps: [
    { id: 'start', kind: 'start', inputs },
    { id: 'report', kind: 'write-result', name: 'r.md', template: 'x' }
  ]
});

const FILES_WORKFLOW = workflowWith({
  documents: { type: 'files', label: { en: 'Statements' } }
});

async function startAndRead() {
  fireEvent.click(screen.getByRole('button', { name: 'Start Workflow' }));
  await waitFor(() => expect(mockPost).toHaveBeenCalled());
  return mockPost.mock.calls[0][1].initialData;
}

async function openAddFiles(label = 'Statements') {
  // The input's label names the button; it reads "Add files".
  const button = await screen.findByRole('button', { name: label });
  expect(button).toHaveTextContent('Add files');
  fireEvent.click(button);
  return screen.getByRole('menu');
}

describe('where a workflow file input takes files from', () => {
  beforeEach(() => {
    resetWorkflowFileSourceProbesForTests();
    mockPost.mockReset();
    mockPost.mockResolvedValue({ data: { executionId: 'wf-1' } });
    mockProbe.mockReset();
    mockProbe.mockResolvedValue({ integration: 'ifinder' });
    mockPicked = [{ fileName: 'local.txt', fileType: 'text/plain', content: 'L' }];
  });

  it('offers upload, the storage, a project and iFinder, and keeps what each adds', async () => {
    render(
      <StartWorkflowModal
        workflow={FILES_WORKFLOW}
        isOpen
        onClose={() => {}}
        onStarted={() => {}}
      />
    );
    await waitFor(() => expect(mockProbe).toHaveBeenCalled());
    const menu = await openAddFiles();
    await waitFor(() =>
      expect(screen.getByRole('menuitem', { name: 'From iFinder…' })).toBeInTheDocument()
    );
    expect(
      [...menu.querySelectorAll('[role="menuitem"]')].map(item => item.textContent.trim())
    ).toEqual(['Upload from this device', 'From Nextcloud', 'From a project…', 'From iFinder…']);

    // Upload
    fireEvent.click(screen.getByRole('menuitem', { name: 'Upload from this device' }));
    expect(screen.getByText('local.txt')).toBeInTheDocument();

    // A connected storage
    await openAddFiles();
    fireEvent.click(screen.getByRole('menuitem', { name: 'From Nextcloud' }));
    fireEvent.click(await screen.findByRole('button', { name: 'pick from storage' }));
    expect(screen.getByText('cloud.txt')).toBeInTheDocument();

    // iFinder: one document, as a reference
    await openAddFiles();
    fireEvent.click(screen.getByRole('menuitem', { name: 'From iFinder…' }));
    const browser = await screen.findByTestId('ifinder-browser');
    // A file input takes documents, not a search
    expect(screen.queryByRole('button', { name: 'use search' })).not.toBeInTheDocument();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'add document' }));
    });
    fireEvent.click(screen.getByRole('button', { name: 'close browser' }));
    expect(browser).not.toBeInTheDocument();
    expect(screen.getByText('Contract 7')).toBeInTheDocument();

    const data = await startAndRead();
    expect(data.documents).toEqual([
      mockPicked[0],
      { fileName: 'cloud.txt', fileType: 'text/plain' },
      {
        source: { kind: 'ifinder-document', ref: { documentId: 'doc-7', searchProfile: 'law' } },
        name: 'Contract 7'
      }
    ]);
  });

  it('adds a whole project, or some of its readable documents', async () => {
    render(
      <StartWorkflowModal
        workflow={FILES_WORKFLOW}
        isOpen
        onClose={() => {}}
        onStarted={() => {}}
      />
    );
    await openAddFiles();
    fireEvent.click(screen.getByRole('menuitem', { name: 'From a project…' }));
    fireEvent.change(screen.getByTestId('project-files-project'), { target: { value: 'p1' } });
    await waitFor(() => expect(screen.getByTestId('project-files-some')).toBeInTheDocument());
    fireEvent.click(screen.getByTestId('project-files-some'));
    const items = await screen.findAllByTestId('project-files-item');
    // A document that failed to read is not offered
    expect(items).toHaveLength(2);
    fireEvent.click(items[0]);
    fireEvent.click(screen.getByTestId('project-files-add'));
    expect(screen.getByText('Lease.pdf')).toBeInTheDocument();

    await openAddFiles();
    fireEvent.click(screen.getByRole('menuitem', { name: 'From a project…' }));
    fireEvent.change(screen.getByTestId('project-files-project'), { target: { value: 'p1' } });
    await waitFor(() => expect(screen.getByTestId('project-files-whole')).toBeInTheDocument());
    fireEvent.click(screen.getByTestId('project-files-add'));

    const data = await startAndRead();
    expect(data.documents).toEqual([
      {
        source: { kind: 'project-item', ref: { projectId: 'p1', itemId: 'i1' } },
        name: 'Lease.pdf'
      },
      { source: { kind: 'project', ref: { projectId: 'p1' } }, name: 'Tenancy' }
    ]);
  });

  it('keeps every upload, although uploads say where they come from', async () => {
    render(
      <StartWorkflowModal
        workflow={FILES_WORKFLOW}
        isOpen
        onClose={() => {}}
        onStarted={() => {}}
      />
    );
    mockPicked = [{ fileName: 'a.pdf', fileSize: 10, source: 'local', content: 'A' }];
    await openAddFiles();
    fireEvent.click(screen.getByRole('menuitem', { name: 'Upload from this device' }));
    mockPicked = [{ fileName: 'b.pdf', fileSize: 20, source: 'local', content: 'B' }];
    await openAddFiles();
    fireEvent.click(screen.getByRole('menuitem', { name: 'Upload from this device' }));
    expect(screen.getByText('a.pdf')).toBeInTheDocument();
    expect(screen.getByText('b.pdf')).toBeInTheDocument();
  });

  it('offers a workflow of the older kind files only, no project or iFinder references', async () => {
    render(
      <StartWorkflowModal
        workflow={{
          id: 'old',
          name: { en: 'Old' },
          nodes: [
            {
              id: 'start',
              type: 'start',
              config: {
                inputVariables: [{ name: 'documents', type: 'file', label: { en: 'Statements' } }]
              }
            }
          ]
        }}
        isOpen
        onClose={() => {}}
        onStarted={() => {}}
      />
    );
    const menu = await openAddFiles();
    expect(
      [...menu.querySelectorAll('[role="menuitem"]')].map(item => item.textContent.trim())
    ).toEqual(['Upload from this device', 'From Nextcloud']);
  });

  it('closes the storage picker on Escape, and keeps the start dialog open', async () => {
    render(
      <StartWorkflowModal
        workflow={FILES_WORKFLOW}
        isOpen
        onClose={() => {}}
        onStarted={() => {}}
      />
    );
    await openAddFiles();
    fireEvent.click(screen.getByRole('menuitem', { name: 'From Nextcloud' }));
    await screen.findByRole('button', { name: 'pick from storage' });
    fireEvent.keyDown(window, { key: 'Escape' });
    await waitFor(() =>
      expect(screen.queryByRole('button', { name: 'pick from storage' })).not.toBeInTheDocument()
    );
    expect(screen.getByRole('button', { name: 'Start Workflow' })).toBeInTheDocument();
  });

  it('leaves iFinder out of the menu when it does not hand documents to the user', async () => {
    mockProbe.mockRejectedValue(new Error('not available'));
    render(
      <StartWorkflowModal
        workflow={workflowWith({ photo: { type: 'files', label: { en: 'Photo' } } })}
        isOpen
        onClose={() => {}}
        onStarted={() => {}}
      />
    );
    await waitFor(() => expect(mockProbe).toHaveBeenCalled());
    await openAddFiles('Photo');
    expect(screen.getByRole('menuitem', { name: 'From a project…' })).toBeInTheDocument();
    expect(screen.queryByRole('menuitem', { name: 'From iFinder…' })).not.toBeInTheDocument();
  });
});

describe('a search input of the start dialog', () => {
  const SEARCH_WORKFLOW = workflowWith({
    scope: { type: 'search', label: { en: 'Which documents' }, required: true }
  });

  beforeEach(() => {
    resetWorkflowFileSourceProbesForTests();
    mockPost.mockReset();
    mockPost.mockResolvedValue({ data: { executionId: 'wf-1' } });
    mockProbe.mockReset();
    mockProbe.mockResolvedValue({ integration: 'ifinder' });
  });

  it('takes a picked search with its filters, not documents, and sends it', async () => {
    render(
      <StartWorkflowModal
        workflow={SEARCH_WORKFLOW}
        isOpen
        onClose={() => {}}
        onStarted={() => {}}
      />
    );
    const pick = await screen.findByRole('button', { name: 'Which documents' });
    expect(pick).toHaveTextContent('Pick a search in iFinder');
    fireEvent.click(pick);
    await screen.findByTestId('ifinder-browser');
    expect(screen.queryByRole('button', { name: 'add document' })).not.toBeInTheDocument();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'use search' }));
    });
    fireEvent.click(screen.getByRole('button', { name: 'close browser' }));

    const field = screen.getByTestId('workflow-search-scope');
    expect(field).toHaveTextContent('Leases 2025');
    expect(field).toHaveTextContent('law · 1 filter');
    expect(screen.getByRole('button', { name: 'Which documents' })).toHaveTextContent(
      'Change the search'
    );

    const data = await startAndRead();
    expect(data.scope).toEqual({
      query: 'lease',
      searchProfile: 'law',
      filters: [{ field: 'year', values: ['2025'] }],
      name: 'Leases 2025'
    });
  });

  it('asks for the search when it is required and says when iFinder is not there', async () => {
    mockProbe.mockRejectedValue(new Error('not available'));
    render(
      <StartWorkflowModal
        workflow={SEARCH_WORKFLOW}
        isOpen
        onClose={() => {}}
        onStarted={() => {}}
      />
    );
    await waitFor(() => expect(mockProbe).toHaveBeenCalled());
    expect(
      screen.getByText('iFinder is not available to you, so no search can be picked.')
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Start Workflow' }));
    expect(await screen.findByText('This field is required')).toBeInTheDocument();
    expect(mockPost).not.toHaveBeenCalled();
  });
});
