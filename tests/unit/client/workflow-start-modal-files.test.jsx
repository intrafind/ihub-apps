// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * A file input of the start dialog: a button opens the file dialog, the
 * chosen files are listed, each can be removed, and the files are sent with
 * the start data.
 */
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom';

const mockPost = jest.fn();
jest.mock('../../../client/src/api/client', () => ({
  apiClient: { post: (...args) => mockPost(...args) }
}));
jest.mock('../../../client/src/api/endpoints/models', () => ({
  fetchModels: jest.fn().mockResolvedValue([])
}));
// The uploader stand-in hands out the dialog opener and selects a file when it is opened.
let mockPicked;
jest.mock('../../../client/src/features/upload/components/UnifiedUploader', () => ({
  __esModule: true,
  default: ({ children, openDialogRef, onFileSelect }) => {
    if (openDialogRef) openDialogRef.current = () => onFileSelect(mockPicked);
    return children;
  }
}));
jest.mock('../../../client/src/shared/components/Icon', () => ({
  __esModule: true,
  default: () => null
}));
jest.mock('../../../client/src/shared/components/LoadingSpinner', () => ({
  __esModule: true,
  default: () => null
}));

// StartWorkflowModal -> useAiAcknowledgement -> UIConfigContext imports runtimeBasePath, which
// uses `import.meta` and cannot load under jest.
jest.mock('../../../client/src/utils/runtimeBasePath', () => ({
  buildApiUrl: p => `/api/${p}`,
  buildPath: p => p,
  buildAssetUrl: p => p
}));

jest.mock('../../../client/src/features/projects/hooks/useProjects', () => ({
  useUsableProjects: () => ({ projects: [], loading: false, error: null })
}));

jest.mock('react-i18next', () => {
  const en = require('../../../shared/i18n/en.json');
  const lookup = key => key.split('.').reduce((node, part) => node?.[part], en);
  const translate = (key, fallbackOrOptions, maybeOptions) => {
    const options = typeof fallbackOrOptions === 'object' ? fallbackOrOptions : maybeOptions || {};
    const fallback = typeof fallbackOrOptions === 'string' ? fallbackOrOptions : key;
    const text = typeof lookup(key) === 'string' ? lookup(key) : fallback;
    return Object.entries(options).reduce(
      (out, [name, value]) => out.replaceAll(`{{${name}}}`, String(value)),
      text
    );
  };
  const translation = { t: translate, i18n: { language: 'en' } };
  return { useTranslation: () => translation };
});

const StartWorkflowModal =
  require('../../../client/src/features/workflows/components/StartWorkflowModal').default;

const WORKFLOW = {
  id: 'review',
  name: { en: 'Review' },
  schemaVersion: 2,
  steps: [
    {
      id: 'start',
      kind: 'start',
      inputs: {
        documents: { type: 'files', label: { en: 'Statements' }, accept: ['pdf', 'txt'] }
      }
    },
    { id: 'report', kind: 'write-result', name: 'r.md', template: 'x' }
  ]
};

const FILES = [
  { fileName: 'a.txt', fileType: 'text/plain', content: 'A' },
  { fileName: 'b.pdf', fileType: 'application/pdf', content: 'B' }
];

describe('a file input of the start dialog', () => {
  beforeEach(() => {
    mockPost.mockReset();
    mockPost.mockResolvedValue({ data: { executionId: 'wf-1' } });
    mockPicked = FILES;
  });

  it('offers a button that opens the file dialog, lists the files and sends them', async () => {
    const onStarted = jest.fn();
    render(
      <StartWorkflowModal workflow={WORKFLOW} isOpen onClose={() => {}} onStarted={onStarted} />
    );
    const choose = screen.getByRole('button', { name: 'Statements' });
    expect(choose).toHaveTextContent('Choose files');
    fireEvent.click(choose);
    expect(screen.getByText('a.txt')).toBeInTheDocument();
    expect(screen.getByText('b.pdf')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Remove a.txt' }));
    expect(screen.queryByText('a.txt')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Start Workflow' }));
    await waitFor(() => expect(mockPost).toHaveBeenCalled());
    expect(mockPost.mock.calls[0][1].initialData.documents).toEqual([FILES[1]]);
  });
  it('says in plain words why the workflow did not start', async () => {
    const error = Object.assign(new Error('Request failed with status code 502'), {
      isAxiosError: true,
      response: { status: 502, data: '<html>Bad Gateway</html>' }
    });
    mockPost.mockRejectedValue(error);
    jest.spyOn(console, 'error').mockImplementation(() => {});
    render(<StartWorkflowModal workflow={WORKFLOW} isOpen onClose={() => {}} />);
    fireEvent.click(screen.getByRole('button', { name: 'Start Workflow' }));
    expect(await screen.findByText(/The workflow could not be started/)).toBeInTheDocument();
    expect(screen.queryByText(/status code/)).not.toBeInTheDocument();
  });
});
