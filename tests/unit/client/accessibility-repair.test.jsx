// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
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
  fetchRepairedPage: jest.fn(),
  correctRepairedPage: jest.fn(),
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
    const said = Object.entries(values || {})
      // Every text of the app exists here; only an error is looked up with another text.
      .filter(([name]) => name !== 'defaultValue' || !key.startsWith('accessibilityRepair.'))
      .map(([, value]) => value);
    return said.length ? `${key}:${said.join('/')}` : key;
  };
  const i18n = { language: 'en' };
  return { useTranslation: () => ({ t, i18n }) };
});

const mockAcknowledgement = { runWithAcknowledgement: jest.fn() };
jest.mock('../../../client/src/shared/hooks/useAiAcknowledgement', () => ({
  useAiAcknowledgement: () => mockAcknowledgement
}));

import { AnnouncerProvider } from '../../../client/src/shared/announce/AnnouncerProvider';
import AccessibilityRepairApp from '../../../client/src/features/accessibility-repair/AccessibilityRepairApp';
import {
  correctionOf,
  canJoin,
  draftOf,
  joined,
  revealed,
  rolesOf,
  silenced
} from '../../../client/src/features/accessibility-repair/utils/pageDraft';
import { placeInViewport } from '../../../client/src/features/accessibility-repair/utils/pageBox';
import { columnsOf } from '../../../client/src/features/accessibility-repair/utils/speech';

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
      <AnnouncerProvider>
        <AccessibilityRepairApp app={APP} />
      </AnnouncerProvider>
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
  mockAcknowledgement.runWithAcknowledgement.mockImplementation(run => run());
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
    fireEvent.click(screen.getByLabelText(key('start.model')));
    fireEvent.change(screen.getByLabelText(key('start.language')), { target: { value: 'fr' } });
    choose([pdf('a.pdf'), pdf('b.PDF')]);
    await screen.findByTestId('repair-result');
    expect(mockApi.createRepair).toHaveBeenCalledWith(
      expect.objectContaining({ appId: 'repair-pdfs', language: 'fr', useModel: false })
    );
    expect(mockApi.createRepair.mock.calls[0][0].files).toHaveLength(2);
    // A new screen: the focus is on its heading.
    expect(screen.getByRole('heading', { level: 1 })).toHaveFocus();
  });

  test('uploads nothing when the AI notice is not confirmed', async () => {
    mockAcknowledgement.runWithAcknowledgement.mockResolvedValue(undefined);
    open();
    await act(async () => choose([pdf('a.pdf')]));
    expect(mockAcknowledgement.runWithAcknowledgement).toHaveBeenCalledTimes(1);
    expect(mockApi.createRepair).not.toHaveBeenCalled();
    // The same screen, ready for another try.
    expect(screen.getByText(key('start.drop'))).toBeInTheDocument();
    expect(screen.queryByRole('progressbar')).toBeNull();
  });

  test('refuses other files before the upload', () => {
    open();
    choose([pdf('a.pdf'), new File(['x'], 'a.docx')]);
    expect(screen.getByText(key('start.wrongType'), { selector: 'p' })).toBeInTheDocument();
    expect(mockApi.createRepair).not.toHaveBeenCalled();
  });

  test('says how the upload goes, and keeps the focus when it fails', async () => {
    let fail;
    mockApi.createRepair.mockImplementation(
      ({ onProgress }) =>
        new Promise((_, reject) => {
          onProgress(40);
          fail = reject;
        })
    );
    open();
    const field = document.querySelector('input[type=file]');
    field.focus();
    choose([pdf('a.pdf')]);
    expect(await screen.findByRole('progressbar')).toHaveAccessibleName(key('start.uploading:40'));
    expect(screen.getByTestId('announcer')).toHaveTextContent(key('start.uploading'));
    // No second upload beside the first one.
    expect(field).toHaveAttribute('aria-disabled', 'true');
    choose([pdf('b.pdf')]);
    expect(mockApi.createRepair).toHaveBeenCalledTimes(1);
    await act(async () => fail(new Error('gone')));
    expect(screen.queryByRole('progressbar')).toBeNull();
    expect(field).toHaveFocus();
    expect(field).not.toHaveAttribute('aria-disabled', 'true');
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
    expect(screen.getByText(/file\.pageOf:3\/9/)).toBeInTheDocument();
    screen.getByRole('button', { name: key('stop') }).focus();
    fireEvent.click(screen.getByRole('button', { name: key('stop') }));
    // The button is gone: the focus is on what is there now.
    expect(await screen.findByRole('heading', { name: key('result.stopped') })).toHaveFocus();
    expect(screen.getByRole('button', { name: key('resume') })).toBeInTheDocument();
    // The counts are the same, but a file can have been written since they were read.
    expect(mockApi.fetchRepairFiles).toHaveBeenCalledTimes(2);
  });

  test('asks for the AI notice before it goes on', async () => {
    mockApi.fetchRepair.mockResolvedValue({
      ...REPAIR,
      status: 'cancelled',
      counts: { ...COUNTS, waiting: 1 }
    });
    mockAcknowledgement.runWithAcknowledgement.mockResolvedValueOnce(undefined);
    mockApi.resumeRepair.mockResolvedValue({ ...REPAIR, status: 'queued' });
    open('/?repair=ar_1');
    const goOn = await screen.findByRole('button', { name: key('resume') });
    await act(async () => fireEvent.click(goOn));
    expect(mockApi.resumeRepair).not.toHaveBeenCalled();
    expect(screen.getByTestId('repair-result')).toBeInTheDocument();
    fireEvent.click(goOn);
    expect(await screen.findByTestId('repair-progress')).toBeInTheDocument();
    expect(mockApi.resumeRepair).toHaveBeenCalledWith('ar_1');
  });

  test('puts the focus on the first new file, also when there are no more', async () => {
    const files = Array.from({ length: 52 }, (_, at) => ({
      ...FILE,
      id: `f${at}`,
      path: `${at}.pdf`
    }));
    mockApi.fetchRepairFiles.mockImplementation(async (_, { count }) => ({
      files: files.slice(0, count),
      hasMore: count < files.length
    }));
    open('/?repair=ar_1');
    fireEvent.click(await screen.findByRole('button', { name: key('table.more') }));
    await waitFor(() => expect(screen.getByText('50.pdf')).toHaveFocus());
    expect(screen.queryByRole('button', { name: key('table.more') })).toBeNull();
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
    expect(field).toHaveFocus();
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

  test('keeps the focus on the button after saving the title', async () => {
    mockApi.changeRepairedFile.mockResolvedValue({ ...DETAILS, title: 'Closed on Monday' });
    open(ADDRESS);
    const save = await screen.findByRole('button', { name: key('details.save') });
    expect(save).toHaveAttribute('aria-disabled', 'true');
    // Nothing to save.
    fireEvent.click(save);
    fireEvent.change(screen.getByLabelText(key('details.name')), {
      target: { value: 'Closed on Monday' }
    });
    save.focus();
    fireEvent.click(save);
    await waitFor(() => expect(save).toHaveAttribute('aria-disabled', 'true'));
    expect(save).toHaveFocus();
    expect(mockApi.changeRepairedFile).toHaveBeenCalledTimes(1);
  });

  test('says which page it opens from the list of pages', async () => {
    open(ADDRESS);
    const pages = await screen.findByRole('region', { name: key('file.toCheck') });
    fireEvent.click(within(pages).getByRole('button'));
    expect(screen.getByTestId('announcer')).toHaveTextContent(key('file.pageOf:2/2'));
  });

  test('keeps the focus when the picture of a page is tried again', async () => {
    mockApi.fetchRepairPages.mockRejectedValue(new Error('gone'));
    open(ADDRESS);
    const [again] = await screen.findAllByRole('button', { name: 'common.tryAgain' });
    again.focus();
    fireEvent.click(again);
    await waitFor(() => expect(screen.getByText(key('file.before'))).toHaveFocus());
  });

  test('says that the last changes are not in the copy', async () => {
    mockApi.fetchRepairedFile.mockResolvedValue({ ...DETAILS, hasFailedBuild: true });
    open(ADDRESS);
    expect(await screen.findByText(key('file.notWritten'))).toBeInTheDocument();
  });

  test('asks before the words of a picture are lost, and not after they are saved', async () => {
    const words = 'A map of the city';
    mockApi.changeRepairedFile.mockResolvedValue({
      ...DETAILS,
      pictures: [{ ...DETAILS.pictures[0], alt: words, by: 'person', isOpen: false }]
    });
    open(ADDRESS);
    const picture = await screen.findByTestId('repair-picture');
    // The blank at the end is not saved, and no change.
    fireEvent.change(within(picture).getByLabelText(key('pictures.alt')), {
      target: { value: `${words} ` }
    });
    for (const name of ['correct.open', 'file.previous']) {
      fireEvent.click(screen.getByRole('button', { name: key(name) }));
      fireEvent.click(await screen.findByRole('button', { name: key('correct.stay') }));
    }
    fireEvent.click(screen.getByRole('button', { name: 'documentTranslation.back' }));
    fireEvent.click(await screen.findByRole('button', { name: key('correct.stay') }));
    expect(screen.queryByTestId('repair-result')).toBeNull();
    await act(async () =>
      fireEvent.click(within(picture).getByRole('button', { name: key('pictures.save') }))
    );
    fireEvent.click(screen.getByRole('button', { name: 'documentTranslation.back' }));
    expect(await screen.findByTestId('repair-result')).toBeInTheDocument();
  });

  test('keeps a new title on another page of the file, and asks before the file is left', async () => {
    open(ADDRESS);
    fireEvent.change(await screen.findByLabelText(key('details.name')), {
      target: { value: 'Another title' }
    });
    fireEvent.click(screen.getByRole('button', { name: key('file.previous') }));
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(screen.getByLabelText(key('details.name'))).toHaveValue('Another title');
    fireEvent.click(screen.getByRole('button', { name: 'documentTranslation.back' }));
    fireEvent.click(await screen.findByRole('button', { name: key('correct.leave') }));
    expect(await screen.findByTestId('repair-result')).toBeInTheDocument();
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

describe('the correction of a page', () => {
  const ADDRESS = '/?repair=ar_1&file=000001';
  const PAGE = {
    page: 2,
    hasTextBefore: false,
    blocks: [
      { id: 1, role: 'P', text: 'Second', box: [10, 100, 90, 120] },
      { id: 2, role: 'P', text: 'First', box: [10, 130, 90, 150] },
      {
        id: 3,
        role: 'Table',
        box: [10, 40, 90, 90],
        headRows: 1,
        headColumns: 0,
        rows: [
          [
            { role: 'TH', text: 'Day' },
            { role: 'TH', text: 'Hours' }
          ],
          [
            { role: 'TD', text: 'Monday' },
            { role: 'TD', text: '8 to 12' }
          ]
        ]
      }
    ],
    notRead: [{ id: 4, role: 'P', text: 'Margin', box: [10, 92, 90, 98] }]
  };
  const button = (name, place) =>
    screen.getByRole('button', { name: key(`correct.${name}${place ? `:${place}` : ''}`) });
  const edit = async () => {
    mockApi.fetchRepairedPage.mockResolvedValue({ page: PAGE, version: '"3"' });
    open(ADDRESS);
    fireEvent.click(await screen.findByRole('button', { name: key('correct.open') }));
    await screen.findAllByTestId('repair-block');
  };
  const texts = () => screen.getAllByTestId('repair-block').map(({ textContent }) => textContent);

  test('is made with the keyboard, saved in one go, and keeps the focus', async () => {
    mockApi.correctRepairedPage.mockResolvedValue({ ...DETAILS, revision: 2, openPages: [] });
    await edit();
    expect(screen.getByRole('heading', { name: key('correct.open') })).toHaveFocus();
    fireEvent.click(button('up', 2));
    expect(texts()[0]).toContain('First');
    // The same block, at its new place.
    expect(button('up', 1)).toHaveFocus();
    expect(button('up', 1)).toHaveAttribute('aria-disabled', 'true');
    expect(button('up', 1)).toHaveAccessibleDescription('First');
    fireEvent.change(screen.getByLabelText(key('correct.kind:1')), { target: { value: 'H2' } });
    expect(screen.getByLabelText(key('correct.kind:1'))).toHaveFocus();
    fireEvent.change(screen.getByLabelText(key('correct.headColumns')), { target: { value: '1' } });
    fireEvent.click(button('read'));
    expect(texts()[2]).toContain('Margin');
    fireEvent.click(button('save'));
    await waitFor(() => expect(button('open')).toHaveFocus());
    expect(mockApi.correctRepairedPage).toHaveBeenCalledWith(
      'ar_1',
      '000001',
      2,
      {
        order: [2, 1, 4, 3],
        roles: [
          { id: 2, role: 'H2' },
          { id: 4, role: 'P' }
        ],
        tables: [{ id: 3, headRows: 1, headColumns: 1 }]
      },
      '"3"'
    );
    expect(screen.getByText(key('file.nothing'))).toBeInTheDocument();
  });

  test('can be taken back step by step, and is not lost without a question', async () => {
    await edit();
    expect(button('save')).toHaveAttribute('aria-disabled', 'true');
    fireEvent.click(screen.getAllByRole('button', { name: key('correct.silence') })[0]);
    expect(texts()).toHaveLength(2);
    // The block after it.
    expect(screen.getAllByRole('button', { name: key('correct.silence') })[0]).toHaveFocus();
    fireEvent.click(button('up', 2));
    fireEvent.click(screen.getByRole('button', { name: key('file.previous') }));
    fireEvent.click(await screen.findByRole('button', { name: key('correct.stay') }));
    expect(texts()).toHaveLength(2);
    fireEvent.click(button('undo'));
    fireEvent.click(button('undo'));
    expect(texts()).toHaveLength(3);
    expect(button('save')).toHaveAttribute('aria-disabled', 'true');
    // Nothing to lose any more.
    fireEvent.click(screen.getByRole('button', { name: key('file.previous') }));
    expect(screen.queryByTestId('repair-editor')).toBeNull();
    expect(mockApi.correctRepairedPage).not.toHaveBeenCalled();
  });

  test('says where a block is after several quick steps, not each place on the way', async () => {
    await edit();
    fireEvent.click(button('down', 1));
    fireEvent.click(button('down', 2));
    const said = screen.getByTestId('announcer');
    await waitFor(() => expect(said).toHaveTextContent(key('correct.placed:3/3')));
  });

  test('stays open with its steps when the server refuses it', async () => {
    mockApi.correctRepairedPage.mockRejectedValue({
      response: { status: 409, data: { code: 'REPAIR_CORRECTION_REFUSED' } }
    });
    await edit();
    fireEvent.click(button('down', 1));
    fireEvent.click(button('save'));
    expect(await screen.findByText(/apiErrors\.REPAIR_CORRECTION_REFUSED/)).toBeInTheDocument();
    expect(texts()[0]).toContain('First');
  });

  test('says why a page cannot be corrected now', async () => {
    mockApi.fetchRepairedPage.mockRejectedValue({
      response: { status: 409, data: { code: 'REPAIR_PAGE_NOT_READY' } }
    });
    open(ADDRESS);
    fireEvent.click(await screen.findByRole('button', { name: key('correct.open') }));
    expect(await screen.findByText(/apiErrors\.REPAIR_PAGE_NOT_READY/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'common.cancel' }));
    expect(screen.getByTestId('repair-spoken-list')).toBeInTheDocument();
  });

  test('offers nothing for a list entry with a table in it that would be refused', () => {
    const [first, ...others] = PAGE.blocks;
    const { read } = draftOf({
      ...PAGE,
      blocks: [{ ...first, role: 'LI', isMixed: true }, ...others]
    });
    expect(rolesOf(read[0])).toEqual(['LI']);
    expect(canJoin(read, 1)).toBe(false);
  });

  test('names each step that leads to the draft', () => {
    const start = draftOf(PAGE);
    expect(correctionOf(PAGE, start)).toEqual({ order: [1, 2, 3] });
    expect(correctionOf(PAGE, joined(start, 1))).toEqual({ order: [1, 2, 3], join: [[1, 2]] });
    // Both parts of a joined block fall silent.
    const silent = silenced(joined(start, 1), 1);
    expect(correctionOf(PAGE, silent)).toEqual({
      order: [3],
      roles: [
        { id: 1, role: 'Artifact' },
        { id: 2, role: 'Artifact' }
      ]
    });
    expect(correctionOf(PAGE, revealed(silent, 1)).order).toEqual([1, 2, 3]);
  });
});

test('a merged cell counts for each column it covers', () => {
  expect(columnsOf([[{ colSpan: 2 }, {}], [{ colSpan: 3 }]])).toBe(3);
  expect(columnsOf([])).toBe(0);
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
