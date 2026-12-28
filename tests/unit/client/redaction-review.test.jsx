// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The review step of the redaction app (#4436): the document with what was
 * found marked, unticking a finding, adding a word everywhere from the
 * keyboard, and the choice of output sent with "Redact". For a PDF: the pages
 * with the findings' boxes, a click on a box that leads to the list, a box drawn by dragging, and
 * the warnings for scanned and signed files.
 */
import '@testing-library/jest-dom';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

jest.mock('react-i18next', () => {
  const english = require('../../../shared/i18n/en.json');
  const lookup = key => key.split('.').reduce((node, part) => node?.[part], english);
  const t = (key, options = {}) => {
    let found = lookup(key);
    if (typeof found !== 'string' && typeof options.count === 'number') {
      found = lookup(`${key}_${options.count === 1 ? 'one' : 'other'}`);
    }
    const text = typeof found === 'string' ? found : (options.defaultValue ?? key);
    return text.replace(/\{\{(\w+)\}\}/g, (_, name) => String(options?.[name] ?? ''));
  };
  const translation = { t, i18n: { language: 'en' } };
  return { useTranslation: () => translation };
});

jest.mock('../../../client/src/shared/components/Icon', () => ({
  __esModule: true,
  default: () => null
}));

const mockApi = {
  fetchRedactionUnits: jest.fn(),
  fetchRedactionFindings: jest.fn(),
  changeRedactionFindings: jest.fn(),
  fetchRedactionPageImage: jest.fn()
};
jest.mock('../../../client/src/features/redaction/api', () => ({
  __esModule: true,
  fetchRedactionUnits: (...args) => mockApi.fetchRedactionUnits(...args),
  fetchRedactionFindings: (...args) => mockApi.fetchRedactionFindings(...args),
  changeRedactionFindings: (...args) => mockApi.changeRedactionFindings(...args),
  fetchRedactionPageImage: (...args) => mockApi.fetchRedactionPageImage(...args)
}));

const reviewModule = require('../../../client/src/features/redaction/components/RedactionReview');
const RedactionReview = reviewModule.default;
const { placesInUnits } = reviewModule;

const UNITS = [
  { id: 'l1', start: 0, text: 'Anna wrote to Bluebird.' },
  { id: 'l2', start: 24, text: 'Ask Anna or Annabel at anna@example.org' }
];

const finding = (id, kind, text, unit, unitStart, extra = {}) => {
  const start = UNITS.find(u => u.id === unit).start + unitStart;
  return {
    id,
    kind,
    text,
    unit,
    unitStart,
    start,
    end: start + text.length,
    state: 'proposed',
    engines: ['patterns'],
    added: false,
    label: null,
    ...extra
  };
};

const FINDINGS = [
  finding('f_0', 'name', 'Anna', 'l1', 0),
  finding('f_1', 'email', 'anna@example.org', 'l2', 23)
];

const JOB = {
  id: 'rdj_test',
  fileName: 'letter.txt',
  state: 'review',
  outputs: ['blackOut', 'labels'],
  engines: [
    { engine: 'patterns', state: 'used' },
    { engine: 'entities', state: 'unavailable' }
  ],
  truncated: 0
};

beforeEach(() => {
  jest.clearAllMocks();
  mockApi.fetchRedactionUnits.mockResolvedValue(UNITS);
  mockApi.fetchRedactionFindings.mockResolvedValue(FINDINGS);
});

describe('placesInUnits', () => {
  it('finds whole words only, case left aside, with offsets inside the line', () => {
    expect(placesInUnits(UNITS, 'anna')).toEqual([
      { unit: 'l1', start: 0, end: 4 },
      { unit: 'l2', start: 4, end: 8 },
      { unit: 'l2', start: 23, end: 27 }
    ]);
  });

  it('ignores case even where lowercasing changes the length of the line', () => {
    const units = [{ id: 'l1', start: 0, text: 'İ … ANNA and anna' }];
    expect(placesInUnits(units, 'Anna')).toEqual([
      { unit: 'l1', start: 4, end: 8 },
      { unit: 'l1', start: 13, end: 17 }
    ]);
  });

  it('finds nothing for blank input', () => {
    expect(placesInUnits(UNITS, '   ')).toEqual([]);
  });
});

describe('RedactionReview', () => {
  it('marks the findings in the document and says which engine was missing', async () => {
    render(<RedactionReview job={JOB} busy={false} onApply={jest.fn()} onCancel={jest.fn()} />);
    const document = await screen.findByTestId('redaction-document');
    const marks = document.querySelectorAll('mark');
    expect([...marks].map(mark => mark.textContent)).toEqual(['Anna', 'anna@example.org']);
    expect(screen.getByTestId('redaction-engine-notice')).toHaveTextContent(
      'The name search is not available here'
    );
    expect(screen.getByText(/2 places in letter.txt will be redacted/)).toBeInTheDocument();
  });

  it('unticks a finding through the API and shows it as kept', async () => {
    mockApi.changeRedactionFindings.mockResolvedValue([{ ...FINDINGS[0], state: 'removed' }]);
    render(<RedactionReview job={JOB} busy={false} onApply={jest.fn()} onCancel={jest.fn()} />);
    const list = await screen.findByTestId('redaction-findings');
    const box = within(list).getAllByRole('checkbox')[0];
    expect(box).toBeChecked();
    await userEvent.click(box);
    expect(mockApi.changeRedactionFindings).toHaveBeenCalledWith('rdj_test', { remove: ['f_0'] });
    await waitFor(() => expect(box).not.toBeChecked());
    expect(screen.getByText(/1 place in letter.txt will be redacted/)).toBeInTheDocument();
  });

  it('adds a typed word at every whole-word place with the chosen kind', async () => {
    mockApi.changeRedactionFindings.mockResolvedValue([
      finding('f_2', 'custom', 'Bluebird', 'l1', 14, { state: 'added', added: true })
    ]);
    render(<RedactionReview job={JOB} busy={false} onApply={jest.fn()} onCancel={jest.fn()} />);
    await screen.findByTestId('redaction-document');
    await userEvent.type(screen.getByLabelText('Redact a word or phrase everywhere'), 'bluebird');
    await userEvent.selectOptions(
      within(screen.getByTestId('redaction-add-typed')).getByLabelText('Kind'),
      'custom'
    );
    await userEvent.click(screen.getByRole('button', { name: 'Redact everywhere' }));
    expect(mockApi.changeRedactionFindings).toHaveBeenCalledWith('rdj_test', {
      addText: [{ unit: 'l1', start: 14, end: 22, kind: 'custom' }]
    });
    expect(await screen.findByText('added by you', { exact: false })).toBeInTheDocument();
  });

  it('adds a typed word only where no finding covers it yet', async () => {
    mockApi.changeRedactionFindings.mockResolvedValue([]);
    render(<RedactionReview job={JOB} busy={false} onApply={jest.fn()} onCancel={jest.fn()} />);
    await screen.findByTestId('redaction-document');
    await userEvent.type(screen.getByLabelText('Redact a word or phrase everywhere'), 'anna');
    await userEvent.click(screen.getByRole('button', { name: 'Redact everywhere' }));
    expect(mockApi.changeRedactionFindings).toHaveBeenCalledWith('rdj_test', {
      addText: [{ unit: 'l2', start: 4, end: 8, kind: 'name' }]
    });
  });

  it('says so when a typed word is not in the document, without calling the API', async () => {
    render(<RedactionReview job={JOB} busy={false} onApply={jest.fn()} onCancel={jest.fn()} />);
    await screen.findByTestId('redaction-document');
    await userEvent.type(screen.getByLabelText('Redact a word or phrase everywhere'), 'Ann');
    await userEvent.click(screen.getByRole('button', { name: 'Redact everywhere' }));
    expect(screen.getByTestId('redaction-review-error')).toHaveTextContent(
      'does not appear in the document'
    );
    expect(mockApi.changeRedactionFindings).not.toHaveBeenCalled();
  });

  it('sends the chosen output and whether to delete the original', async () => {
    const onApply = jest.fn();
    render(<RedactionReview job={JOB} busy={false} onApply={onApply} onCancel={jest.fn()} />);
    await screen.findByTestId('redaction-document');
    await userEvent.click(screen.getByRole('radio', { name: 'Labels' }));
    await userEvent.click(screen.getByLabelText('Delete my original when I download the result'));
    await userEvent.click(screen.getByTestId('redaction-apply'));
    expect(onApply).toHaveBeenCalledWith({ output: 'labels', deleteOriginal: false });
  });
});

describe('RedactionReview: from the document to the list and back', () => {
  let scrolled;
  beforeEach(() => {
    scrolled = [];
    // jsdom has no layout, so it does not define scrollIntoView.
    window.HTMLElement.prototype.scrollIntoView = function scrollIntoView() {
      scrolled.push(this);
    };
    window.getSelection().removeAllRanges();
  });
  afterEach(() => {
    delete window.HTMLElement.prototype.scrollIntoView;
  });

  const renderReview = async () => {
    render(<RedactionReview job={JOB} busy={false} onApply={jest.fn()} onCancel={jest.fn()} />);
    return screen.findByTestId('redaction-document');
  };

  it('goes to the entry of a clicked mark, ready to be unticked', async () => {
    const document = await renderReview();
    await userEvent.click(document.querySelector('mark[data-finding="f_1"]'));
    const box = screen.getByRole('checkbox', { name: /anna@example.org/ });
    expect(box).toHaveFocus();
    expect(scrolled).toEqual([box.closest('li')]);
    expect(mockApi.changeRedactionFindings).not.toHaveBeenCalled();
  });

  it('goes to the place in the document of a clicked entry, without unticking it', async () => {
    const document = await renderReview();
    const entry = screen.getByRole('button', { name: /^anna@example.org/ });
    await userEvent.click(entry);
    const mark = document.querySelector('mark[data-finding="f_1"]');
    expect(scrolled).toEqual([mark]);
    expect(mark).toHaveClass('ring-2');
    expect(entry).toHaveAttribute('aria-current', 'true');
    expect(mockApi.changeRedactionFindings).not.toHaveBeenCalled();
  });

  it('shows the line of a finding that has no mark of its own', async () => {
    mockApi.fetchRedactionFindings.mockResolvedValue([
      ...FINDINGS,
      { ...finding('f_2', 'picture', '', 'l2', 0), picture: true }
    ]);
    const document = await renderReview();
    await userEvent.click(screen.getByRole('button', { name: /^Picture/ }));
    expect(scrolled).toEqual([document.querySelector('[data-unit="l2"]')]);
  });
});

describe('RedactionReview: marking text in the document', () => {
  const LINES = [
    { id: 'l1', start: 0, text: 'Bluebird and Bluebirds: Bluebird' },
    { id: 'l2', start: 33, text: 'About Bluebird' }
  ];
  const at = (id, unit, unitStart, extra = {}) => {
    const start = LINES.find(line => line.id === unit).start + unitStart;
    return {
      ...finding('f_x', 'custom', 'Bluebird', 'l1', 0),
      id,
      unit,
      unitStart,
      start,
      end: start + 8,
      ...extra
    };
  };

  const mark = async (findings, unit, from, to) => {
    mockApi.fetchRedactionUnits.mockResolvedValue(LINES);
    mockApi.fetchRedactionFindings.mockResolvedValue(findings);
    render(<RedactionReview job={JOB} busy={false} onApply={jest.fn()} onCancel={jest.fn()} />);
    const shown = await screen.findByTestId('redaction-document');
    const piece = [...shown.querySelectorAll(`[data-unit="${unit}"] [data-from]`)].findLast(
      element => Number(element.dataset.from) <= from
    );
    const first = Number(piece.dataset.from);
    window
      .getSelection()
      .setBaseAndExtent(piece.firstChild, from - first, piece.firstChild, to - first);
    const { fireEvent } = require('@testing-library/react');
    fireEvent.mouseUp(shown);
  };
  const found = () => screen.getByTestId('redaction-selection-matches');

  it('says how often the text appears, and redacts only the marked place', async () => {
    const added = at('f_1', 'l2', 6, { state: 'added', added: true });
    mockApi.changeRedactionFindings.mockResolvedValue([added]);
    // The space before the word, as a loose drag marks it.
    await mark([], 'l2', 5, 14);
    expect(found()).toHaveTextContent('“Bluebird” is in the document 3 times.');
    await userEvent.click(screen.getByRole('button', { name: 'Redact only this one' }));
    expect(mockApi.changeRedactionFindings).toHaveBeenCalledWith('rdj_test', {
      addText: [{ unit: 'l2', start: 6, end: 14, kind: 'name' }]
    });
    expect(await screen.findByRole('button', { name: /^Bluebird/ })).toHaveAttribute(
      'aria-current',
      'true'
    );
    expect(screen.queryByTestId('redaction-selection')).not.toBeInTheDocument();
  });

  it('redacts all places, ticks an unticked one again and leaves a redacted one alone', async () => {
    mockApi.changeRedactionFindings.mockResolvedValue([at('f_2', 'l2', 6)]);
    await mark([at('f_0', 'l1', 0), at('f_1', 'l1', 24, { state: 'removed' })], 'l2', 6, 14);
    expect(found()).toHaveTextContent('3 times. 1 place is already redacted.');
    await userEvent.click(screen.getByRole('button', { name: 'Redact all 3' }));
    expect(mockApi.changeRedactionFindings).toHaveBeenCalledWith('rdj_test', {
      restore: ['f_1'],
      addText: [{ unit: 'l2', start: 6, end: 14, kind: 'name' }]
    });
  });

  it('offers only the rest when the marked place is redacted already', async () => {
    await mark([at('f_0', 'l2', 6)], 'l2', 6, 14);
    expect(screen.queryByRole('button', { name: 'Redact only this one' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Redact all 3' })).toBeInTheDocument();
  });

  it('offers one button for text that appears once, also for a part of a word', async () => {
    await mark([], 'l2', 0, 3);
    expect(found()).toHaveTextContent('“Abo” is in the document once.');
    expect(screen.getByRole('button', { name: 'Redact' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Redact all/ })).toBeNull();
  });
});

describe('RedactionReview of a PDF', () => {
  const PDF_JOB = {
    ...JOB,
    fileName: 'contract.pdf',
    format: 'pdf',
    pages: [
      { width: 595, height: 842 },
      { width: 842, height: 595 }
    ],
    warnings: [{ code: 'scannedPages', pages: [2] }, { code: 'signatureRemoved' }]
  };
  const PDF_FINDINGS = [
    { ...FINDINGS[0], boxes: [{ page: 1, box: [0.1, 0.1, 0.2, 0.12] }] },
    { ...FINDINGS[1], boxes: [{ page: 1, box: [0.1, 0.2, 0.4, 0.22] }] }
  ];

  beforeEach(() => {
    mockApi.fetchRedactionFindings.mockResolvedValue(PDF_FINDINGS);
    mockApi.fetchRedactionPageImage.mockResolvedValue(new Blob(['png']));
    global.URL.createObjectURL = jest.fn(() => 'blob:page');
    global.URL.revokeObjectURL = jest.fn();
    // jsdom has no pointer events: without this, coordinates are lost.
    if (!window.PointerEvent) {
      window.PointerEvent = class PointerEvent extends MouseEvent {
        constructor(type, init = {}) {
          super(type, init);
          this.pointerId = init.pointerId;
        }
      };
    }
  });

  const renderPdf = () =>
    render(<RedactionReview job={PDF_JOB} busy={false} onApply={jest.fn()} onCancel={jest.fn()} />);

  it('shows each page with the boxes of what was found, and the warnings', async () => {
    renderPdf();
    const pages = await screen.findByTestId('redaction-pages');
    expect(screen.queryByTestId('redaction-document')).not.toBeInTheDocument();
    expect(within(pages).getByText('Page 1 of 2')).toBeInTheDocument();
    const first = screen.getByTestId('redaction-page-1');
    expect(first.querySelectorAll('[data-finding]')).toHaveLength(2);
    expect(first.querySelector('[data-finding="f_1"]').style.left).toBe('10%');
    expect(screen.getByTestId('redaction-page-2').querySelectorAll('[data-finding]')).toHaveLength(
      0
    );
    expect(screen.getByTestId('redaction-warning-scannedPages')).toHaveTextContent(
      'Page 2 is mostly a picture'
    );
    expect(screen.getByTestId('redaction-warning-signatureRemoved')).toBeInTheDocument();
    const list = screen.getByTestId('redaction-findings');
    expect(within(list).getAllByText(/page 1/)).toHaveLength(2);
    await waitFor(() =>
      expect(mockApi.fetchRedactionPageImage).toHaveBeenCalledWith('rdj_test', 1)
    );
  });

  it('goes to the entry in the list on a click on a box, and changes nothing', async () => {
    renderPdf();
    await screen.findByTestId('redaction-pages');
    await userEvent.click(screen.getByRole('button', { name: 'Show “Anna” in the list' }));
    const list = screen.getByTestId('redaction-findings');
    expect(within(list).getByRole('checkbox', { name: /^Anna/ })).toHaveFocus();
    expect(mockApi.changeRedactionFindings).not.toHaveBeenCalled();
  });

  it('adds the box dragged across a page', async () => {
    mockApi.changeRedactionFindings.mockResolvedValue([
      {
        id: 'f_9',
        kind: 'other',
        text: '',
        area: true,
        state: 'added',
        added: true,
        start: 0,
        end: 0,
        boxes: [{ page: 2, box: [0.25, 0.5, 0.5, 0.75] }]
      }
    ]);
    renderPdf();
    const page = await screen.findByTestId('redaction-page-2');
    page.getBoundingClientRect = () => ({ left: 0, top: 0, width: 400, height: 200 });
    const { fireEvent } = require('@testing-library/react');
    fireEvent.pointerDown(page, { button: 0, clientX: 100, clientY: 100, pointerId: 1 });
    fireEvent.pointerMove(page, { clientX: 200, clientY: 150, pointerId: 1 });
    fireEvent.pointerUp(page, { clientX: 200, clientY: 150, pointerId: 1 });
    expect(mockApi.changeRedactionFindings).toHaveBeenCalledWith('rdj_test', {
      addArea: [{ page: 2, box: [0.25, 0.5, 0.5, 0.75] }]
    });
    const list = screen.getByTestId('redaction-findings');
    expect(await within(list).findByText('Box you drew')).toBeInTheDocument();
  });

  describe('on a touch screen', () => {
    beforeEach(() => {
      jest.clearAllMocks();
      mockApi.fetchRedactionFindings.mockResolvedValue(PDF_FINDINGS);
      mockApi.fetchRedactionPageImage.mockResolvedValue(new Blob(['png']));
      window.matchMedia = jest.fn(query => ({ matches: query === '(any-pointer: coarse)' }));
    });
    afterEach(() => {
      delete window.matchMedia;
    });

    const swipe = (page, pointerType) => {
      const { createEvent, fireEvent } = require('@testing-library/react');
      // jsdom has no PointerEvent, so the pointer type is set on the event.
      const send = (name, x, y) => {
        const event = createEvent[name](page, {
          button: 0,
          clientX: x,
          clientY: y,
          pointerId: 1
        });
        Object.defineProperty(event, 'pointerType', { value: pointerType });
        fireEvent(page, event);
      };
      send('pointerDown', 100, 20);
      send('pointerMove', 110, 180);
      send('pointerUp', 110, 180);
    };

    it('scrolls with a swipe, and draws with a finger only once drawing is switched on', async () => {
      mockApi.changeRedactionFindings.mockResolvedValue([]);
      render(
        <RedactionReview job={PDF_JOB} busy={false} onApply={jest.fn()} onCancel={jest.fn()} />
      );
      const page = await screen.findByTestId('redaction-page-2');
      page.getBoundingClientRect = () => ({ left: 0, top: 0, width: 400, height: 200 });
      expect(page).toHaveClass('touch-pan-y');
      swipe(page, 'touch');
      expect(mockApi.changeRedactionFindings).not.toHaveBeenCalled();
      const toggle = screen.getByRole('button', { name: 'Draw boxes with your finger' });
      await userEvent.click(toggle);
      expect(toggle).toHaveAttribute('aria-pressed', 'true');
      expect(page).toHaveClass('touch-none');
      swipe(page, 'touch');
      expect(mockApi.changeRedactionFindings).toHaveBeenCalledWith('rdj_test', {
        addArea: [{ page: 2, box: [0.25, 0.1, 0.275, 0.9] }]
      });
    });
  });
});

describe('RedactionReview with a word found more than 200 times', () => {
  it('sends every place, 200 at a time', async () => {
    const many = [{ id: 'l1', start: 0, text: Array(450).fill('Bluebird').join(' ') }];
    mockApi.fetchRedactionUnits.mockResolvedValue(many);
    mockApi.fetchRedactionFindings.mockResolvedValue([]);
    mockApi.changeRedactionFindings.mockImplementation((_id, changes) =>
      Promise.resolve(
        changes.addText.map((place, index) => ({
          id: `f_${place.start}_${index}`,
          kind: 'custom',
          text: 'Bluebird',
          unit: 'l1',
          unitStart: place.start,
          start: place.start,
          end: place.end,
          state: 'added',
          added: true
        }))
      )
    );
    render(<RedactionReview job={JOB} busy={false} onApply={jest.fn()} onCancel={jest.fn()} />);
    await screen.findByTestId('redaction-document');
    await userEvent.type(screen.getByLabelText('Redact a word or phrase everywhere'), 'Bluebird');
    await userEvent.click(screen.getByRole('button', { name: 'Redact everywhere' }));
    await waitFor(() => expect(mockApi.changeRedactionFindings).toHaveBeenCalledTimes(3));
    const sizes = mockApi.changeRedactionFindings.mock.calls.map(([, c]) => c.addText.length);
    expect(sizes).toEqual([200, 200, 50]);
  });
});

describe('RedactionReview of a Word file', () => {
  const picture = {
    id: 'f_2',
    kind: 'picture',
    text: 'Passport',
    unit: 'l2',
    unitStart: 0,
    start: 24,
    end: 24,
    state: 'proposed',
    engines: ['document'],
    added: false,
    label: null,
    picture: true
  };
  const WORD_JOB = {
    ...JOB,
    fileName: 'contract.docx',
    format: 'docx',
    warnings: [{ code: 'trackedChangesAccepted' }]
  };

  it('lists a picture ticked, without "every occurrence", and says what happens to it', async () => {
    mockApi.fetchRedactionFindings.mockResolvedValue([...FINDINGS, picture]);
    render(
      <RedactionReview job={WORD_JOB} busy={false} onApply={jest.fn()} onCancel={jest.fn()} />
    );
    const list = await screen.findByTestId('redaction-findings');
    const box = within(list).getByRole('checkbox', { name: /Passport/ });
    expect(box).toBeChecked();
    expect(within(list).getByText(/^Picture · line 2$/)).toBeInTheDocument();
    expect(
      within(list).queryByRole('button', { name: 'Redact “Passport” everywhere in the document' })
    ).not.toBeInTheDocument();
    expect(
      screen.getByText(/Author names and document properties are removed/)
    ).toBeInTheDocument();
    expect(screen.getByTestId('redaction-warning-trackedChangesAccepted')).toBeInTheDocument();
    // A picture is never a kind to pick for text.
    expect(
      within(screen.getByLabelText('Kind')).queryByRole('option', { name: 'Picture' })
    ).toBeNull();
  });
});

describe('RedactionReview after the AI search', () => {
  it('names the model that read the file', async () => {
    const job = {
      ...JOB,
      engines: [
        { engine: 'patterns', state: 'used' },
        { engine: 'llm', state: 'used', model: 'Local Llama' }
      ]
    };
    render(<RedactionReview job={job} busy={false} onApply={jest.fn()} onCancel={jest.fn()} />);
    expect(await screen.findByTestId('redaction-engine-models')).toHaveTextContent(
      'The AI search used the model Local Llama.'
    );
    expect(screen.queryByTestId('redaction-engine-notice')).not.toBeInTheDocument();
  });
});
