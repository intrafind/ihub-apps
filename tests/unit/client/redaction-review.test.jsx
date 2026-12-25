// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The review step of the redaction app (#4436): the document with what was
 * found marked, unticking a finding, adding a word everywhere from the
 * keyboard, and the choice of output sent with "Redact".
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
  changeRedactionFindings: jest.fn()
};
jest.mock('../../../client/src/features/redaction/api', () => ({
  __esModule: true,
  fetchRedactionUnits: (...args) => mockApi.fetchRedactionUnits(...args),
  fetchRedactionFindings: (...args) => mockApi.fetchRedactionFindings(...args),
  changeRedactionFindings: (...args) => mockApi.changeRedactionFindings(...args)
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
