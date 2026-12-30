// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import '@testing-library/jest-dom';
import { MemoryRouter } from 'react-router-dom';

const mockApi = {
  createRepair: jest.fn(),
  fetchRepairs: jest.fn(),
  fetchRepair: jest.fn(),
  fetchRepairFiles: jest.fn(),
  resumeRepair: jest.fn(),
  cancelRepair: jest.fn(),
  deleteRepair: jest.fn(),
  fetchRepairedFile: jest.fn(),
  changeRepairedFile: jest.fn(),
  fetchReadingList: jest.fn(),
  fetchRepairPages: jest.fn(),
  downloadArchive: jest.fn(),
  downloadReport: jest.fn(),
  downloadRepairedFile: jest.fn()
};
jest.mock(
  '../../../client/src/api/endpoints/accessibilityRepairs',
  () =>
    new Proxy(
      {},
      {
        get: (_, name) => (name === '__esModule' ? true : (...args) => mockApi[name](...args))
      }
    )
);
// `usePages` takes its pages from there when nobody names another place.
jest.mock('../../../client/src/api/endpoints/documentTranslations', () => ({}));
/** A page turned by 90 degrees: 100 × 200 points, shown 200 × 100. */
const mockViewport = {
  width: 200,
  height: 100,
  convertToViewportPoint: (x, y) => [y, x]
};
jest.mock('../../../client/src/features/upload/utils/fileProcessing', () => ({
  loadPdfjs: async () => ({
    getDocument: () => ({
      promise: Promise.resolve({
        getPage: async () => ({
          getViewport: () => mockViewport,
          render: () => ({ promise: Promise.resolve(), cancel: () => {} })
        }),
        loadingTask: { destroy: () => {} }
      })
    })
  })
}));
jest.mock('react-i18next', () => {
  const t = (key, values) => {
    const said = Object.values(values || {});
    return said.length ? `${key}:${said.join('/')}` : key;
  };
  const i18n = { language: 'en' };
  return { useTranslation: () => ({ t, i18n }) };
});

import AccessibilityRepairApp from '../../../client/src/features/accessibility-repair/AccessibilityRepairApp';
import { placeInViewport } from '../../../client/src/features/accessibility-repair/utils/pageBox';

const APP = { id: 'repair-pdfs', name: { en: 'Repair PDFs' }, type: 'accessibility-repair' };
const COUNTS = {
  files: 2,
  waiting: 0,
  running: 0,
  done: 0,
  needsPerson: 1,
  refused: 1,
  failed: 0,
  skipped: 0,
  pages: 2,
  pagesToCheck: 1
};
const REPAIR = {
  id: 'ar_1',
  name: 'Office.zip',
  status: 'done',
  counts: COUNTS,
  current: [],
  expiresAt: '2027-01-05T10:00:00.000Z'
};
const FILE = {
  id: '000001',
  path: 'forms/Notice.pdf',
  status: 'needsPerson',
  reason: null,
  pages: 2,
  pagesToCheck: 1,
  check: 'passed',
  revision: 1
};
const DETAILS = {
  ...FILE,
  title: 'Notice',
  language: 'de',
  openPages: [{ page: 2, reasons: ['picture-text'] }],
  notedPages: [{ page: 2, reasons: ['picture-text'] }],
  checkedPages: [],
  checkRules: [],
  pictures: [
    {
      id: 7,
      page: 2,
      box: [10, 20, 30, 60],
      alt: 'A map?',
      isDecorative: false,
      by: 'model',
      isOpen: true
    }
  ]
};
const READING = [
  { id: 1, role: 'H2', page: 2, box: [10, 20, 30, 60], text: 'Where we are', depth: 0 },
  { id: 7, role: 'Figure', page: 2, box: [1, 2, 3, 4], text: 'N', depth: 0 },
  {
    id: 9,
    role: 'Table',
    page: 2,
    box: [1, 2, 3, 4],
    text: 'Day Hours',
    depth: 0,
    rows: [
      [
        { role: 'TH', text: 'Day', scope: 'Column' },
        { role: 'TD', text: '' }
      ]
    ]
  }
];

const open = (address = '/') =>
  render(
    <MemoryRouter initialEntries={[address]}>
      <AccessibilityRepairApp app={APP} />
    </MemoryRouter>
  );
const key = name => `accessibilityRepair.${name}`;
const pdf = name => new File(['%PDF'], name, { type: 'application/pdf' });

class Observer {
  constructor(callback) {
    this.callback = callback;
  }
  observe() {
    this.callback([{ isIntersecting: true, contentRect: { width: 400, height: 700 } }]);
  }
  disconnect() {}
}
globalThis.IntersectionObserver = Observer;
globalThis.ResizeObserver = Observer;

beforeEach(() => {
  jest.clearAllMocks();
  mockApi.fetchRepairs.mockResolvedValue([]);
  mockApi.fetchRepair.mockResolvedValue(REPAIR);
  mockApi.fetchRepairFiles.mockResolvedValue({
    files: [
      FILE,
      { id: '000002', path: 'Signed.pdf', status: 'refused', reason: 'signed', pages: 0 }
    ],
    hasMore: false
  });
  mockApi.fetchRepairedFile.mockResolvedValue(DETAILS);
  mockApi.fetchReadingList.mockResolvedValue(READING);
  mockApi.fetchRepairPages.mockResolvedValue(new ArrayBuffer(8));
});

describe('the start', () => {
  const choose = files =>
    fireEvent.change(document.querySelector('input[type=file]'), { target: { files } });

  test('uploads several files with the choices and opens the repair', async () => {
    mockApi.createRepair.mockResolvedValue({ id: 'ar_1' });
    open();
    fireEvent.click(screen.getByLabelText(key('start.describe')));
    fireEvent.click(screen.getByLabelText(key('start.review')));
    fireEvent.change(screen.getByLabelText(key('start.language')), { target: { value: 'fr' } });
    choose([pdf('a.pdf'), pdf('b.PDF')]);
    await screen.findByTestId('repair-result');
    expect(mockApi.createRepair).toHaveBeenCalledWith(
      expect.objectContaining({
        appId: 'repair-pdfs',
        language: 'fr',
        describePictures: false,
        reviewPages: false
      })
    );
    expect(mockApi.createRepair.mock.calls[0][0].files).toHaveLength(2);
    // A new screen: the focus is on its heading.
    expect(screen.getByRole('heading', { level: 1 })).toHaveFocus();
  });

  test('refuses other files before the upload', () => {
    open();
    choose([pdf('a.pdf'), new File(['x'], 'a.docx')]);
    expect(screen.getByText(key('start.wrongType'))).toBeInTheDocument();
    expect(mockApi.createRepair).not.toHaveBeenCalled();
  });
});

describe('a repair', () => {
  test('names what came out and why a file is not repaired', async () => {
    open('/?repair=ar_1');
    const [notice, signed] = await screen.findAllByTestId('repair-file');
    expect(within(notice).getByText(key('check.passed'))).toBeInTheDocument();
    // The pass never stands alone.
    expect(within(notice).getByText(key('result.pagesToCheck:1'))).toBeInTheDocument();
    expect(within(signed).getByText(key('fileReasons.signed'))).toBeInTheDocument();
    expect(within(signed).queryByRole('button')).toBeNull();
    expect(screen.getByText(key('result.byMachine'))).toBeInTheDocument();
    expect(screen.queryByText(key('retry'))).toBeNull();
  });

  test('says how far it is and can be stopped', async () => {
    const running = {
      ...REPAIR,
      status: 'running',
      counts: { ...COUNTS, refused: 0, running: 1 },
      current: [{ id: '000002', path: 'b.pdf', step: 'read', page: 3, pages: 9 }]
    };
    mockApi.fetchRepair.mockResolvedValue(running);
    mockApi.cancelRepair.mockResolvedValue({ ...running, status: 'cancelled' });
    open('/?repair=ar_1');
    expect(await screen.findByRole('progressbar')).toHaveAttribute('aria-valuenow', '1');
    expect(screen.getByText(/progress\.page:3\/9/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: key('stop') }));
    expect(await screen.findByText(key('result.stopped'))).toBeInTheDocument();
    expect(screen.getByRole('button', { name: key('resume') })).toBeInTheDocument();
    // The counts are the same, but a file can have been written since they were read.
    expect(mockApi.fetchRepairFiles).toHaveBeenCalledTimes(2);
  });

  test('says when it is gone', async () => {
    mockApi.fetchRepair.mockRejectedValue({
      response: { status: 404, data: { code: 'REPAIR_NOT_FOUND' } }
    });
    open('/?repair=ar_1');
    expect(await screen.findByText(/apiErrors\.REPAIR_NOT_FOUND/)).toBeInTheDocument();
  });
});

describe('a file', () => {
  const ADDRESS = '/?repair=ar_1&file=000001';

  test('opens at the first page to look at and reads it out', async () => {
    open(ADDRESS);
    const list = await screen.findByTestId('repair-spoken-list');
    expect(mockApi.fetchReadingList).toHaveBeenCalledWith('ar_1', '000001', 2, expect.anything());
    expect(list).toHaveTextContent('speech.heading:2');
    // Not the letter in the picture.
    expect(list).toHaveTextContent('speech.noPictureText');
    expect(within(list).getByRole('columnheader')).toHaveTextContent('Day');
    expect(within(list).getByRole('cell')).toHaveTextContent('speech.emptyCell');
    expect(screen.getByText(key('check.meaning'))).toBeInTheDocument();
  });

  test('draws the order on the page, also on a turned one', async () => {
    open(ADDRESS);
    await screen.findByTestId('repair-spoken-list');
    fireEvent.click(screen.getByRole('button', { name: key('file.order') }));
    await waitFor(() => expect(document.querySelector('[data-mark="0"]')).not.toBeNull());
    const { left, top, width, height } = document.querySelector('[data-mark="0"]').style;
    expect([left, top, width, height]).toEqual(['10%', '10%', '20%', '20%']);
  });

  test('keeps the words of a model only when a person confirms or changes them', async () => {
    mockApi.changeRepairedFile.mockResolvedValue({ ...DETAILS, revision: 2 });
    open(ADDRESS);
    const picture = await screen.findByTestId('repair-picture');
    expect(within(picture).getByRole('button')).toHaveTextContent('pictures.confirm');
    const field = within(picture).getByLabelText(key('pictures.alt'));
    fireEvent.change(field, { target: { value: ' ' } });
    fireEvent.click(within(picture).getByRole('button'));
    expect(await within(picture).findByText(key('pictures.missing'))).toBeInTheDocument();
    expect(field).toHaveAttribute('aria-invalid', 'true');
    fireEvent.change(field, { target: { value: 'A map of the city' } });
    fireEvent.click(within(picture).getByRole('button'));
    await waitFor(() =>
      expect(mockApi.changeRepairedFile).toHaveBeenCalledWith('ar_1', '000001', {
        pictures: [{ id: 7, alt: 'A map of the city' }]
      })
    );
    // What is read out is fetched again.
    await waitFor(() => expect(mockApi.fetchReadingList).toHaveBeenCalledTimes(2));
  });

  test('says that the last changes are not in the copy', async () => {
    mockApi.fetchRepairedFile.mockResolvedValue({ ...DETAILS, hasFailedBuild: true });
    open(ADDRESS);
    expect(await screen.findByText(key('file.notWritten'))).toBeInTheDocument();
  });

  test('marks a page as looked at', async () => {
    mockApi.changeRepairedFile.mockResolvedValue({
      ...DETAILS,
      status: 'done',
      openPages: [],
      checkedPages: [2]
    });
    open(ADDRESS);
    fireEvent.click(await screen.findByLabelText(key('file.looked')));
    expect(await screen.findByText(key('file.nothing'))).toBeInTheDocument();
    expect(mockApi.changeRepairedFile).toHaveBeenCalledWith('ar_1', '000001', {
      checkedPages: [2]
    });
    expect(screen.getByLabelText(key('file.looked'))).toBeChecked();
  });
});

test('a place keeps its corner whichever way the page is turned', () => {
  const upright = { convertToViewportPoint: (x, y) => [x, 800 - y] };
  expect(placeInViewport(upright, [10, 700, 60, 720])).toEqual({
    left: 10,
    top: 80,
    width: 50,
    height: 20
  });
});
