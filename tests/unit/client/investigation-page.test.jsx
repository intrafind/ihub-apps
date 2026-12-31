// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { cleanup, act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import '@testing-library/jest-dom';
import i18next from 'i18next';
import en from '../../../shared/i18n/en.json';
import InvestigationPage from '../../../client/src/features/investigation/pages/InvestigationPage';
import InvestigationsPage from '../../../client/src/features/investigation/pages/InvestigationsPage';
import * as api from '../../../client/src/features/investigation/api';

const mockI18n = i18next.createInstance();
const mockTranslation = { i18n: mockI18n };
jest.mock('react-i18next', () => ({ useTranslation: () => mockTranslation }));
jest.mock('../../../client/src/api/endpoints/models', () => ({
  fetchModels: () => Promise.resolve([{ id: 'local', name: { en: 'Local model' } }])
}));
jest.mock('../../../client/src/features/ifinder-browser/hooks/useIFinderProfiles', () => ({
  useIFinderProfiles: () => ({ listing: { items: [{ id: 'all', name: 'All' }] } }),
  initialProfileOf: () => 'all'
}));
// What the screen says of a run or a save must not depend on the confirmation dialog.
jest.mock('../../../client/src/shared/hooks/useAiAcknowledgement', () => ({
  useAiAcknowledgement: () => null
}));
jest.mock('../../../client/src/features/investigation/api', () => ({
  errorCodeOf: error => error?.response?.data?.code,
  fetchInvestigations: jest.fn(),
  createInvestigation: jest.fn(),
  fetchInvestigation: jest.fn(),
  deleteInvestigation: jest.fn(),
  fetchCaseDocuments: jest.fn(),
  fetchCaseDocumentList: jest.fn(),
  uploadCaseFile: jest.fn(),
  importFromIFinder: jest.fn(),
  removeCaseDocument: jest.fn(),
  runInvestigation: jest.fn(),
  stopInvestigation: jest.fn(),
  fetchResult: jest.fn(),
  fetchReview: jest.fn(),
  saveReview: jest.fn(),
  downloadReport: jest.fn()
}));

const failure = (status, code) =>
  Object.assign(new Error(code), { response: { status, data: { code, detail: code } } });
const record = {
  id: 'c1',
  title: 'Night at the depot',
  reference: 'A-1',
  language: 'en',
  status: 'new',
  documentCount: 1,
  hasResult: false,
  isResultOutdated: false,
  modelId: null,
  updatedAt: '2026-01-02T00:00:00Z',
  expiresAt: '2026-07-01T00:00:00Z'
};
const documents = [
  {
    id: 'D01',
    title: 'Interview',
    pageCount: 1,
    pagesKnown: true,
    source: 'upload',
    pages: [{ page: 1, text: 'The van left at 21:40.' }]
  }
];
const result = {
  documents: [],
  events: [],
  contradictions: [],
  entities: [],
  links: [],
  protectedPassages: [],
  report: {
    sections: [
      {
        id: 'facts',
        title: 'Facts',
        sentences: [
          {
            id: 'S1',
            text: 'The van left.',
            sources: [{ docId: 'D01', page: 1, quote: 'The van left at 21:40.' }]
          }
        ]
      }
    ]
  }
};
const stored = {
  revision: 4,
  review: { sentences: {}, added: [], conflicts: {}, conclusion: { text: '' } }
};

const open = path =>
  render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path="/investigations" element={<InvestigationsPage />} />
        <Route path="/investigations/:id" element={<InvestigationPage />} />
      </Routes>
    </MemoryRouter>
  );
const openReport = async () => {
  open('/investigations/c1');
  fireEvent.click(await screen.findByRole('tab', { name: 'Report' }));
};
const keep = () => fireEvent.click(screen.getByRole('button', { name: /^Keep/ }));

beforeAll(async () => {
  global.CSS ||= {};
  global.CSS.escape ||= String;
  await mockI18n.init({ lng: 'en', resources: { en: { translation: en } } });
  mockTranslation.t = mockI18n.t.bind(mockI18n);
});
beforeEach(() => {
  jest.resetAllMocks();
  api.fetchCaseDocuments.mockResolvedValue(documents);
  api.fetchCaseDocumentList.mockResolvedValue(
    documents.map(({ pages: _pages, ...facts }) => facts)
  );
  api.fetchInvestigation.mockResolvedValue(record);
  api.fetchResult.mockResolvedValue(result);
  api.fetchReview.mockResolvedValue(stored);
});
afterEach(() => jest.useRealTimers());

test('lists the cases and opens a new one', async () => {
  api.fetchInvestigations.mockResolvedValue({ items: [record], nextCursor: null });
  api.createInvestigation.mockResolvedValue({ ...record, id: 'c2' });
  open('/investigations');
  expect(await screen.findByRole('link', { name: record.title })).toBeInTheDocument();
  expect(screen.getByText('New')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'New case' }));
  fireEvent.click(screen.getByRole('button', { name: 'Create case' }));
  expect(screen.getByText('Enter a title.')).toBeInTheDocument();
  fireEvent.change(screen.getByLabelText('Title'), { target: { value: 'Second' } });
  fireEvent.click(screen.getByRole('button', { name: 'Create case' }));
  // Closing now would open the case behind the person's back.
  expect(screen.getByRole('button', { name: 'Cancel' })).toBeDisabled();
  await waitFor(() => expect(api.fetchInvestigation).toHaveBeenCalledWith('c2'));
  expect(api.createInvestigation).toHaveBeenCalledWith({
    title: 'Second',
    reference: '',
    language: 'en'
  });
});

test('adds files one by one and names what was not added', async () => {
  api.uploadCaseFile
    .mockRejectedValueOnce(failure(400, 'INVESTIGATION_FILE_UNREADABLE'))
    .mockResolvedValueOnce({ items: [documents[0]], skipped: [] });
  const { container } = open('/investigations/c1');
  await screen.findByText('Interview');
  expect(screen.queryByRole('button', { name: 'Add from iFinder' })).not.toBeInTheDocument();
  const files = [new File(['x'], 'broken.pdf'), new File(['y'], 'good.pdf')];
  fireEvent.change(container.querySelector('input[type=file]'), { target: { files } });
  await waitFor(() => expect(api.uploadCaseFile).toHaveBeenCalledTimes(2));
  expect((await screen.findByText('broken.pdf')).closest('li')).toHaveTextContent(
    en.apiErrors.INVESTIGATION_FILE_UNREADABLE
  );
});

test.each([
  [false, 2],
  [true, 1]
])('after a file that does not fit, tries the next: full=%s', async (isFull, uploads) => {
  const tooMany = failure(409, 'INVESTIGATION_LIMIT_REACHED');
  tooMany.response.data.details = { max: 10_000, isFull };
  api.uploadCaseFile.mockRejectedValue(tooMany);
  const { container } = open('/investigations/c1');
  await screen.findByText('Interview');
  const files = [new File(['x'], 'large.pdf'), new File(['y'], 'small.pdf')];
  fireEvent.change(container.querySelector('input[type=file]'), { target: { files } });
  await waitFor(() => expect(api.fetchCaseDocumentList).toHaveBeenCalledTimes(2));
  expect(api.uploadCaseFile).toHaveBeenCalledTimes(uploads);
});

test('lists the documents without loading their texts', async () => {
  open('/investigations/c1');
  await screen.findByText('Interview');
  expect(api.fetchCaseDocumentList).toHaveBeenCalledWith('c1');
  expect(api.fetchCaseDocuments).not.toHaveBeenCalled();
});

test('does not start while documents come from iFinder', async () => {
  api.fetchInvestigation.mockResolvedValue({ ...record, canImportFromIFinder: true });
  let arrive;
  api.importFromIFinder.mockReturnValue(new Promise(resolve => (arrive = resolve)));
  open('/investigations/c1');
  const start = await screen.findByRole('button', { name: 'Start' });
  await waitFor(() => expect(start).toBeEnabled());
  fireEvent.click(screen.getByRole('button', { name: 'Add from iFinder' }));
  fireEvent.change(screen.getByLabelText('Search in iFinder'), { target: { value: 'van' } });
  fireEvent.click(screen.getByRole('button', { name: 'Add the first hits' }));
  await waitFor(() => expect(start).toBeDisabled());
  await act(async () => arrive({ items: [], skipped: [] }));
  await waitFor(() => expect(start).toBeEnabled());
});

test('an old answer does not hide a run that has started', async () => {
  let arrive;
  api.removeCaseDocument.mockResolvedValue();
  api.runInvestigation.mockResolvedValue({ ...record, status: 'queued' });
  api.uploadCaseFile.mockResolvedValue({ items: [], skipped: [] });
  const { container } = open('/investigations/c1');
  await screen.findByText('Interview');
  api.fetchInvestigation.mockReturnValue(new Promise(resolve => (arrive = resolve)));
  const files = [new File(['x'], 'a.pdf')];
  fireEvent.change(container.querySelector('input[type=file]'), { target: { files } });
  await waitFor(() => expect(api.fetchInvestigation).toHaveBeenCalledTimes(2));
  const start = screen.getByRole('button', { name: 'Start' });
  await waitFor(() => expect(start).toBeEnabled());
  fireEvent.click(start);
  expect(await screen.findByText('Waiting for its turn')).toBeInTheDocument();
  await act(async () => arrive(record));
  expect(screen.getByRole('button', { name: 'Stop' })).toBeInTheDocument();
});

test('runs a case, follows it every five seconds and opens the result', async () => {
  const running = { ...record, status: 'running', step: 'pages', progress: { done: 3, total: 9 } };
  api.runInvestigation.mockResolvedValue(running);
  open('/investigations/c1');
  const start = await screen.findByRole('button', { name: 'Start' });
  await waitFor(() => expect(start).toBeEnabled());
  jest.useFakeTimers();
  await act(async () => fireEvent.click(start));
  expect(api.runInvestigation).toHaveBeenCalledWith('c1', 'local');
  expect(screen.getByText('Reading the pages').parentElement).toHaveTextContent(
    'Reading the pages (3 of 9)'
  );
  expect(screen.getByRole('button', { name: 'Stop' })).toBeInTheDocument();
  api.fetchInvestigation.mockResolvedValue({
    ...record,
    status: 'done',
    hasResult: true,
    finishedAt: '2026-01-02T00:00:00Z'
  });
  await act(async () => jest.advanceTimersByTimeAsync(5000));
  expect(screen.getByRole('tab', { name: 'Report' })).toBeInTheDocument();
});

test('says why a run failed', async () => {
  api.fetchInvestigation.mockResolvedValue({
    ...record,
    status: 'failed',
    error: { code: 'INVESTIGATION_TIMED_OUT' }
  });
  open('/investigations/c1');
  expect(await screen.findByText(en.apiErrors.INVESTIGATION_TIMED_OUT)).toBeInTheDocument();
});

describe('the review', () => {
  beforeEach(() => {
    api.fetchInvestigation.mockResolvedValue({
      ...record,
      status: 'done',
      hasResult: true,
      modelId: 'local'
    });
  });

  test('is saved with its revision before the export', async () => {
    api.saveReview.mockResolvedValue({ revision: 5 });
    api.downloadReport.mockResolvedValue(true);
    await openReport();
    keep();
    expect(api.saveReview).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Export report' }));
    await waitFor(() => expect(api.downloadReport).toHaveBeenCalledWith('c1'));
    expect(api.saveReview).toHaveBeenCalledTimes(1);
    const [, sent] = api.saveReview.mock.calls[0];
    expect(sent.revision).toBe(4);
    expect(sent.review.sentences).toEqual({ S1: { state: 'kept' } });
    expect(await screen.findByText('Saved')).toBeInTheDocument();
  });

  test('is loaded again after a conflict, and the person is told', async () => {
    api.saveReview.mockRejectedValue(failure(409, 'INVESTIGATION_REVIEW_CONFLICT'));
    await openReport();
    keep();
    expect(
      await screen.findByText(en.investigation.review.conflict, {}, { timeout: 3000 })
    ).toBeInTheDocument();
    expect(api.fetchReview).toHaveBeenCalledTimes(2);
  });

  test('says so when the page was left before the conflict was known', async () => {
    let refuse;
    api.saveReview.mockImplementation(() => new Promise((_, reject) => (refuse = reject)));
    await openReport();
    keep();
    cleanup();
    await waitFor(() => expect(api.saveReview).toHaveBeenCalledTimes(1));
    open('/investigations/c1');
    refuse(failure(409, 'INVESTIGATION_REVIEW_CONFLICT'));
    expect(await screen.findByText(en.investigation.review.conflict)).toBeInTheDocument();
  });

  test('says so when the review moved on after a change that could not be saved', async () => {
    api.saveReview.mockRejectedValue(failure(503, 'STORAGE_UNAVAILABLE'));
    await openReport();
    keep();
    cleanup();
    await waitFor(() => expect(api.saveReview).toHaveBeenCalledTimes(1));
    const stored = await api.fetchReview.mock.results[0].value;
    api.fetchReview.mockResolvedValue({ ...stored, revision: stored.revision + 1 });
    open('/investigations/c1');
    expect(await screen.findByText(en.investigation.review.conflict)).toBeInTheDocument();
    expect(api.saveReview).toHaveBeenCalledTimes(1);
  });

  test('keeps the news of lost changes for a visit that can show it', async () => {
    let refuse;
    api.saveReview.mockImplementation(() => new Promise((_, reject) => (refuse = reject)));
    await openReport();
    keep();
    cleanup();
    await waitFor(() => expect(api.saveReview).toHaveBeenCalledTimes(1));
    open('/investigations/c1');
    await act(async () => {});
    cleanup();
    await act(async () => refuse(failure(409, 'INVESTIGATION_REVIEW_CONFLICT')));
    open('/investigations/c1');
    expect(await screen.findByText(en.investigation.review.conflict)).toBeInTheDocument();
  });

  test('stays on the screen when it could not be saved', async () => {
    api.saveReview.mockRejectedValueOnce(failure(503, 'STORAGE_UNAVAILABLE'));
    await openReport();
    keep();
    const again = await screen.findByRole('button', { name: 'Save again' }, { timeout: 3000 });
    api.saveReview.mockResolvedValue({ revision: 5 });
    fireEvent.click(again);
    expect(await screen.findByText('Saved')).toBeInTheDocument();
    expect(api.saveReview).toHaveBeenCalledTimes(2);
    const [[, refused], [, repeated]] = api.saveReview.mock.calls;
    expect(repeated.review).toEqual(refused.review);
  });

  test('is not lost when the page is left before it could be saved', async () => {
    api.saveReview.mockRejectedValue(failure(503, 'STORAGE_UNAVAILABLE'));
    await openReport();
    keep();
    fireEvent.click(screen.getByRole('button', { name: 'Documents and model' }));
    expect(await screen.findByRole('button', { name: 'Save again' })).toBeInTheDocument();
    const written = api.saveReview.mock.calls[0][1];
    cleanup();
    await waitFor(() => expect(api.saveReview).toHaveBeenCalledTimes(2));
    api.saveReview.mockResolvedValue({ revision: 5 });
    await openReport();
    await waitFor(() => expect(api.saveReview).toHaveBeenCalledTimes(3));
    expect(api.saveReview.mock.calls[2]).toEqual(['c1', written]);
    expect(await screen.findByText('Saved')).toBeInTheDocument();
  });

  test('waits for a save of the visit before, instead of saving twice', async () => {
    let store;
    api.saveReview.mockReturnValue(new Promise(resolve => (store = resolve)));
    await openReport();
    keep();
    cleanup();
    await waitFor(() => expect(api.saveReview).toHaveBeenCalledTimes(1));
    const reads = api.fetchReview.mock.calls.length;
    const reopened = openReport();
    await waitFor(() => expect(api.fetchInvestigation).toHaveBeenCalledTimes(2));
    expect(api.fetchReview).toHaveBeenCalledTimes(reads);
    await act(async () => store({ revision: 5 }));
    await reopened;
    expect(api.fetchReview).toHaveBeenCalledTimes(reads + 1);
    expect(api.saveReview).toHaveBeenCalledTimes(1);
  });

  test('says when the browser could not save the report', async () => {
    api.downloadReport.mockResolvedValue(false);
    await openReport();
    fireEvent.click(screen.getByRole('button', { name: 'Export report' }));
    expect(await screen.findByText(en.investigation.report.downloadFailed)).toBeInTheDocument();
  });

  test('offers a new run when the documents changed', async () => {
    api.fetchInvestigation.mockResolvedValue({
      ...record,
      status: 'done',
      hasResult: true,
      isResultOutdated: true,
      modelId: 'local'
    });
    api.runInvestigation.mockResolvedValue({ ...record, status: 'queued' });
    open('/investigations/c1');
    fireEvent.click(await screen.findByRole('button', { name: 'Read the case again' }));
    await waitFor(() => expect(api.runInvestigation).toHaveBeenCalledWith('c1', 'local'));
    expect(await screen.findByText('Waiting for its turn')).toBeInTheDocument();
  });
});
