// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import '@testing-library/jest-dom';
import { MemoryRouter } from 'react-router-dom';

const mockApi = {
  fetchTranslation: jest.fn(),
  fetchDocumentTranslations: jest.fn(),
  fetchTranslationTexts: jest.fn(),
  changeTranslationText: jest.fn(),
  startTranslation: jest.fn(),
  uploadForTranslation: jest.fn(),
  fetchTranslationPages: jest.fn(),
  fetchTranslationSheet: jest.fn()
};
jest.mock('../../../client/src/api/endpoints/documentTranslations', () =>
  Object.fromEntries(
    [
      'fetchTranslation',
      'fetchDocumentTranslations',
      'fetchTranslationTexts',
      'changeTranslationText',
      'startTranslation',
      'uploadForTranslation',
      'fetchTranslationPages',
      'fetchTranslationSheet'
    ].map(name => [name, (...args) => mockApi[name](...args)])
  )
);
jest.mock('../../../client/src/api/endpoints/models', () => ({ fetchModels: async () => [] }));
const mockPlatform = { pdfPreview: { enabled: false }, featuresMap: {} };
jest.mock('../../../client/src/shared/contexts/PlatformConfigContext', () => ({
  usePlatformConfig: () => ({ platformConfig: mockPlatform })
}));
const mockPdf = () => ({
  getPage: async () => ({
    getViewport: ({ scale }) => ({ width: 160 * scale, height: 90 * scale }),
    render: () => ({ promise: Promise.resolve(), cancel: () => {} }),
    getTextContent: async () => ({ items: [] })
  }),
  loadingTask: { destroy: jest.fn() }
});
jest.mock('../../../client/src/features/upload/utils/fileProcessing', () => ({
  loadPdfjs: async () => ({ getDocument: () => ({ promise: Promise.resolve(mockPdf()) }) })
}));
jest.mock('react-i18next', () => {
  const t = (key, values) => (values?.count === undefined ? key : `${key}:${values.count}`);
  const i18n = { language: 'en' };
  return { useTranslation: () => ({ t, i18n }) };
});

import {
  fromField,
  hasMarks,
  keepsMarks,
  toField
} from '../../../client/src/features/translation/utils/marks';
import {
  isOpen,
  nextOpen,
  openByPart,
  previousOpen
} from '../../../client/src/features/translation/utils/texts';
import { findTexts } from '../../../client/src/features/translation/utils/textPlaces';
import { placesOf } from '../../../client/src/features/translation/utils/places';
import {
  pageOfText,
  rowsOf,
  ROWS_PER_PAGE
} from '../../../client/src/features/translation/utils/sheetRows';
import TranslationApp from '../../../client/src/features/translation/TranslationApp';

const APP = { id: 'translate-documents', name: { en: 'Translate documents' }, type: 'translation' };
const RECORD = {
  id: 'tr_1',
  name: 'Plan.pptx',
  format: 'pptx',
  status: 'done',
  isBuilt: true,
  parts: 2,
  segments: 3,
  words: 9,
  counts: { open: 1, findings: { numbersDiffer: 1 } },
  leftOut: {},
  targetLanguage: 'de',
  updatedAt: '2026-12-23T10:00:00.000Z',
  expiresAt: '2026-12-30T10:00:00.000Z'
};
const text = (id, part, source, translated, findings = []) => ({
  id,
  part,
  source,
  text: translated,
  kind: 'text',
  edited: false,
  checked: false,
  findings: findings.map(code => ({ code }))
});
const TEXTS = [
  text(1, 1, 'Welcome', 'Willkommen'),
  text(2, 2, 'Up by <g1>12 %</g1>', 'Plus <g1>13 %</g1>', ['numbersDiffer']),
  text(3, 2, 'Welcome', 'Willkommen', ['textSmaller'])
];

const open = address =>
  render(
    <MemoryRouter initialEntries={[address]}>
      <TranslationApp app={APP} />
    </MemoryRouter>
  );

/** Everything is in view, and an area of 900 × 700. */
class Observer {
  constructor(callback) {
    this.callback = callback;
  }
  observe() {
    this.callback([{ isIntersecting: true, contentRect: { width: 900, height: 700 } }]);
  }
  disconnect() {}
}
globalThis.IntersectionObserver = Observer;
globalThis.ResizeObserver = Observer;

beforeEach(() => {
  jest.clearAllMocks();
  mockPlatform.pdfPreview.enabled = false;
  mockApi.fetchTranslationPages.mockResolvedValue(new ArrayBuffer(8));
  mockApi.fetchTranslation.mockResolvedValue(RECORD);
  mockApi.fetchDocumentTranslations.mockResolvedValue([]);
  mockApi.fetchTranslationTexts.mockResolvedValue(TEXTS);
});

describe('formatting in the text field', () => {
  test('markers become short signs and come back the same', () => {
    const source = 'The launch is in <g1>March</g1><x2/>';
    expect(toField(source)).toBe('The launch is in ⟨1⟩March⟨/1⟩⟨•2⟩');
    expect(fromField(toField(source))).toBe(source);
    expect(hasMarks(source)).toBe(true);
    expect(hasMarks('a <b> c')).toBe(false);
  });

  test('a sign that is gone or stands twice is noticed', () => {
    const source = 'In <g1>March</g1>';
    expect(keepsMarks(source, 'Im ⟨1⟩März⟨/1⟩')).toBe(true);
    expect(keepsMarks(source, 'Im März')).toBe(false);
    expect(keepsMarks(source, '⟨1⟩Im⟨/1⟩ ⟨1⟩März⟨/1⟩')).toBe(false);
  });
});

describe('open places', () => {
  test('a fact or a checked text is none', () => {
    expect(TEXTS.map(isOpen)).toEqual([false, true, false]);
    expect(isOpen({ ...TEXTS[1], checked: true })).toBe(false);
    expect([...openByPart(TEXTS)]).toEqual([[2, 1]]);
  });

  test('next and previous go around the end', () => {
    const texts = [
      text(1, 1, 'a', 'a', ['unchanged']),
      text(2, 1, 'b', 'b'),
      text(3, 2, 'c', 'c', ['unchanged'])
    ];
    expect(nextOpen(texts, 1).id).toBe(3);
    expect(nextOpen(texts, 3).id).toBe(1);
    expect(previousOpen(texts, 1).id).toBe(3);
    expect(nextOpen([texts[1]], 2)).toBeNull();
  });
});

describe('the app', () => {
  test('a file over the limit is refused before it is sent', async () => {
    const { container } = open('/apps/x');
    await screen.findByText('documentTranslation.list.empty');
    const file = new File(['x'], 'big.pptx');
    Object.defineProperty(file, 'size', { value: 26 * 1024 * 1024 });
    fireEvent.change(container.querySelector('input[type=file]'), { target: { files: [file] } });
    expect(screen.getByText('apiErrors.TRANSLATION_FILE_TOO_LARGE')).toBeInTheDocument();
    expect(mockApi.uploadForTranslation).not.toHaveBeenCalled();
  });

  test('nothing starts without a language', async () => {
    mockApi.fetchTranslation.mockResolvedValue({ ...RECORD, status: 'ready' });
    open('/apps/x?translation=tr_1');
    fireEvent.click(
      await screen.findByRole('button', { name: 'documentTranslation.options.start' })
    );
    expect(screen.getByText('documentTranslation.options.missing')).toBeInTheDocument();
    expect(mockApi.startTranslation).not.toHaveBeenCalled();
  });

  test('the check opens on the first open place; a changed text keeps its formatting', async () => {
    const changed = {
      ...RECORD,
      counts: { open: 0, findings: {} },
      updatedAt: '2026-12-23T10:01:00.000Z'
    };
    mockApi.changeTranslationText.mockResolvedValue(changed);
    open('/apps/x?translation=tr_1&view=review');
    const entry = await screen.findByTestId('translation-text');
    expect(entry).toHaveTextContent('documentTranslation.findings.numbersDiffer');

    fireEvent.click(within(entry).getByRole('button', { name: 'common.edit' }));
    const field = within(entry).getByRole('textbox');
    expect(field).toHaveValue('Plus ⟨1⟩13 %⟨/1⟩');
    const save = within(entry).getByRole('button', { name: 'common.save' });
    fireEvent.change(field, { target: { value: 'Plus 12 %' } });
    expect(save).toBeDisabled();
    fireEvent.change(field, { target: { value: 'Plus ⟨1⟩12 %⟨/1⟩' } });
    mockApi.fetchTranslationTexts.mockResolvedValue([
      TEXTS[0],
      { ...TEXTS[1], text: 'Plus <g1>12 %</g1>', findings: [], edited: true },
      TEXTS[2]
    ]);
    await act(async () => fireEvent.click(save));

    expect(mockApi.changeTranslationText).toHaveBeenCalledWith('tr_1', 2, {
      text: 'Plus <g1>12 %</g1>',
      checked: false,
      applyToAll: false
    });
    // It stays in the list, so nothing jumps away.
    await waitFor(() =>
      expect(screen.getByTestId('translation-text')).toHaveTextContent('Plus 12 %')
    );
    expect(screen.getByText('documentTranslation.review.none')).toBeInTheDocument();
  });

  test('a translation that is gone says so', async () => {
    mockApi.fetchTranslation.mockRejectedValue({
      response: { status: 404, data: { code: 'TRANSLATION_NOT_FOUND', detail: 'gone' } }
    });
    open('/apps/x?translation=tr_1');
    expect(await screen.findByText('gone')).toBeInTheDocument();
  });
});

describe('pictures of the slides', () => {
  const placed = TEXTS.map(entry => ({
    ...entry,
    box: entry.id === 1 ? null : [0.1, 0.2, 0.5, 0.1]
  }));

  test('texts of one box are one place, and it leads to the open one', () => {
    const [place, ...others] = placesOf(placed, 3);
    expect(others).toEqual([]);
    expect(place).toMatchObject({ isOpen: true, isSelected: true, text: { id: 2 } });
  });

  test('without a service there are none, and nothing is asked for', async () => {
    open('/apps/x?translation=tr_1&view=review');
    expect(await screen.findByText('documentTranslation.slide.noPictures')).toBeInTheDocument();
    expect(mockApi.fetchTranslationPages).not.toHaveBeenCalled();
  });

  test('a click in a picture goes to its text', async () => {
    mockPlatform.pdfPreview.enabled = true;
    mockApi.fetchTranslationTexts.mockResolvedValue(placed);
    const { container } = open('/apps/x?translation=tr_1&view=review');
    await waitFor(() => expect(container.querySelector('[data-mark="open"]')).toBeTruthy());
    fireEvent.click(container.querySelector('[data-mark="open"]'));
    expect(container.querySelector('[data-mark="selected"]')).toBeTruthy();
    expect(document.activeElement).toBe(screen.getByTestId('translation-text'));
  });

  test('pictures that cannot be made leave the texts, and can be asked for again', async () => {
    mockPlatform.pdfPreview.enabled = true;
    mockApi.fetchTranslationPages.mockRejectedValue(new Error('no'));
    open('/apps/x?translation=tr_1&view=review');
    const [again] = await screen.findAllByText('documentTranslation.pictures.update');
    expect(screen.getByTestId('translation-text')).toBeInTheDocument();
    const calls = mockApi.fetchTranslationPages.mock.calls.length;
    fireEvent.click(again);
    await waitFor(() =>
      expect(mockApi.fetchTranslationPages.mock.calls.length).toBeGreaterThan(calls)
    );
  });
});

describe('the pages of a Word file', () => {
  /** A line of a page of 100 × 100, `y` from the bottom, as pdf.js gives it. */
  const line = (str, y) => ({ str, transform: [1, 0, 0, 1, 10, y], width: 50, height: 4 });
  const page = (...items) => ({ width: 100, height: 100, items });

  test('texts are found in their order, over lines and hyphens', () => {
    const places = findTexts(
      [
        page(
          line('City Library', 95),
          line('Costs', 80),
          line('Our long sen-', 50),
          line('tence.', 44)
        ),
        page(line('City Library', 95), line('Costs', 60), line('Name', 40), line('Phone', 40))
      ],
      [
        { id: 1, text: 'Costs' },
        { id: 2, text: 'Our <g1>long</g1> sentence.' },
        { id: 3, text: 'Costs' },
        { id: 4, text: 'Name<x1/>Phone' },
        { id: 5, text: 'Not on a page' },
        { id: 6, text: 'City Library' }
      ]
    );
    expect([...places].map(([id, place]) => [id, place.page])).toEqual([
      [1, 1],
      [2, 1],
      [3, 2],
      [4, 2],
      [6, 1]
    ]);
    const [left, top, width, height] = places.get(2).box;
    expect([left, width]).toEqual([0.1, 0.5]);
    expect(top).toBeCloseTo(0.46);
    expect(height).toBeCloseTo(0.11);
  });

  test('sections go by their translated heading', async () => {
    mockApi.fetchTranslation.mockResolvedValue({ ...RECORD, name: 'Plan.docx', format: 'docx' });
    mockApi.fetchTranslationTexts.mockResolvedValue([
      { ...TEXTS[0], kind: 'title' },
      TEXTS[1],
      { ...TEXTS[2], kind: 'footer' }
    ]);
    open('/apps/x?translation=tr_1&view=review');
    expect(await screen.findByRole('button', { name: 'Willkommen' })).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: /^documentTranslation\.section\.name/ })
    ).toHaveAttribute('aria-current', 'true');
    expect(screen.getByText('documentTranslation.section.noPictures')).toBeInTheDocument();
  });
});

describe('a PDF file', () => {
  const PDF = { ...RECORD, name: 'Plan.pdf', format: 'pdf' };
  afterEach(() => {
    mockPlatform.featuresMap = {};
  });

  test('can be chosen only when PDF files are switched on', async () => {
    const accepted = async () => {
      const { container, unmount } = open('/apps/x');
      await screen.findByText('documentTranslation.list.empty');
      const { accept } = container.querySelector('input[type=file]');
      unmount();
      return accept.includes('pdf');
    };
    expect(await accepted()).toBe(false);
    mockPlatform.featuresMap = { documentTranslationPdf: true };
    expect(await accepted()).toBe(true);
  });

  test('offers only languages it can write, and says what to expect', async () => {
    mockApi.fetchTranslation.mockResolvedValue({ ...PDF, status: 'ready' });
    render(
      <MemoryRouter initialEntries={['/apps/x?translation=tr_1']}>
        <TranslationApp
          app={{ ...APP, translationConfig: { targetLanguages: ['de', 'ja', 'el'] } }}
        />
      </MemoryRouter>
    );
    const target = await screen.findByLabelText('documentTranslation.options.to');
    expect(
      [...target.options]
        .map(({ value }) => value)
        .filter(Boolean)
        .toSorted()
    ).toEqual(['de', 'el']);
    expect(screen.getByText('documentTranslation.options.pdf')).toBeInTheDocument();
  });

  test('is checked page by page, without a service that converts files', async () => {
    mockApi.fetchTranslation.mockResolvedValue(PDF);
    mockApi.fetchTranslationTexts.mockResolvedValue(TEXTS);
    mockApi.fetchTranslationPages.mockResolvedValue(new ArrayBuffer(1));
    open('/apps/x?translation=tr_1&view=review');
    await screen.findByText('documentTranslation.page.otherProgram');
    await waitFor(() => expect(mockApi.fetchTranslationPages).toHaveBeenCalledTimes(2));
  });
});

describe('the sheets of an Excel file', () => {
  const cell = (id, address, cells, alsoIn, ...rest) => ({
    ...text(id, 1, ...rest),
    kind: 'cell',
    cell: address,
    cells,
    alsoIn
  });
  const ITEMS = [
    cell(1, 'A1', 1, [], 'City Library', 'Stadtbibliothek'),
    cell(2, 'A2', 3, [2], 'Closed', 'Abgeschlossen', ['sameAsAnother'])
  ];
  const SHEET = {
    name: 'Costs',
    columns: [
      { number: 1, name: 'A', width: 20 },
      { number: 3, name: 'C', width: 10 }
    ],
    rows: [
      { number: 1, cells: [{ column: 1, id: 1, span: 3 }] },
      {
        number: 2,
        cells: [
          { column: 1, id: 2 },
          { column: 3, text: '52,000 €', isNumber: true }
        ]
      }
    ]
  };

  test('a row shows what is in the file: a text taken back stays the original', () => {
    const [first, second] = rowsOf(SHEET, new Map(ITEMS.map(item => [item.id, item])), 1);
    expect(first.cells[0]).toMatchObject({ original: 'City Library', span: 2 });
    expect(first.cells[0].translation).toBe('Stadtbibliothek');
    expect(second.cells.map(({ translation }) => translation)).toEqual(['Closed', '52,000 €']);
  });

  test('a long sheet has pages', () => {
    const rows = Array.from({ length: ROWS_PER_PAGE + 1 }, (_, index) => ({
      number: index + 1,
      cells: [{ column: 1, id: index }]
    }));
    expect(pageOfText({ ...SHEET, rows }, ROWS_PER_PAGE)).toBe(2);
    expect(pageOfText({ ...SHEET, rows }, 9999)).toBeNull();
    expect(rowsOf({ ...SHEET, rows }, new Map(), 2)).toHaveLength(1);
  });

  test('the check opens at the first open cell, and a click in the table goes to a text', async () => {
    mockApi.fetchTranslation.mockResolvedValue({
      ...RECORD,
      name: 'Costs.xlsx',
      format: 'xlsx',
      partNames: ['Costs', 'Sums']
    });
    mockApi.fetchTranslationTexts.mockResolvedValue(ITEMS);
    mockApi.fetchTranslationSheet.mockResolvedValue(SHEET);
    const { container } = open('/apps/x?translation=tr_1&view=review');
    const table = await screen.findByRole('region', {
      name: 'Costs, documentTranslation.review.translation'
    });
    expect(mockApi.fetchTranslationSheet).toHaveBeenCalledWith('tr_1', 1, expect.anything());
    expect(within(table).getByRole('columnheader', { name: 'C' })).toBeInTheDocument();
    expect(table.querySelector('[data-mark="selected"]')).toHaveTextContent('Closed');
    expect(screen.getByText('documentTranslation.review.cells:2')).toBeInTheDocument();

    fireEvent.click(within(table).getByText('Stadtbibliothek'));
    await waitFor(() =>
      expect(container.querySelector('[data-mark="selected"]')).toHaveTextContent('Stadtbibliothek')
    );
    expect(mockApi.fetchTranslationPages).not.toHaveBeenCalled();

    // The same text is open on the other sheet, and says where it stands first.
    fireEvent.click(screen.getByRole('button', { name: /^Sums/ }));
    await waitFor(() =>
      expect(mockApi.fetchTranslationSheet).toHaveBeenCalledWith('tr_1', 2, expect.anything())
    );
  });

  test('a table that cannot be loaded leaves the texts, and can be asked for again', async () => {
    mockApi.fetchTranslation.mockResolvedValue({
      ...RECORD,
      format: 'xlsx',
      partNames: ['Costs']
    });
    mockApi.fetchTranslationTexts.mockResolvedValue(ITEMS);
    mockApi.fetchTranslationSheet.mockRejectedValueOnce(new Error('no'));
    mockApi.fetchTranslationSheet.mockResolvedValue(SHEET);
    open('/apps/x?translation=tr_1&view=review');
    fireEvent.click(await screen.findByRole('button', { name: 'documentTranslation.sheet.retry' }));
    expect(await screen.findByRole('table')).toBeInTheDocument();
    expect(screen.getByTestId('translation-text')).toBeInTheDocument();
  });
});
