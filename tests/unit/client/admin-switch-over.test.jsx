// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Admin → Switch-over: what gets lost is on the page, counted, before anything
 * can be imported, and a comparison stays blind until all of it is rated or
 * someone asks for the sides.
 */
import '@testing-library/jest-dom';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';

let mockT;
let mockLanguage;
let mockFlag;
let mockUser;
jest.mock('react-i18next', () => ({
  useTranslation: () => ({ t: mockT, i18n: { language: mockLanguage } })
}));
jest.mock('../../../client/src/shared/hooks/useFeatureFlags', () => ({
  __esModule: true,
  default: () => ({ isEnabled: (_id, fallback) => mockFlag ?? fallback })
}));
jest.mock('../../../client/src/shared/contexts/AuthContext', () => ({
  useAuth: () => ({ user: mockUser })
}));
const mockAnnounce = jest.fn();
jest.mock('../../../client/src/shared/announce/AnnouncerProvider', () => ({
  useAnnounce: () => mockAnnounce
}));
jest.mock('../../../client/src/utils/runtimeBasePath', () => ({
  getBasePath: () => '',
  buildPath: path => path,
  buildAssetUrl: path => path
}));
jest.mock('../../../client/src/config/marked.config', () => ({
  renderMarkdown: text => `<p>${text}</p>`
}));
jest.mock('../../../client/src/features/admin/components/DocsLink', () => ({
  __esModule: true,
  default: () => null
}));
const mockListCredentials = jest.fn();
jest.mock('../../../client/src/api/adminApi', () => ({
  getAdminApiErrorMessage: error => error?.response?.data?.detail || error.message,
  listCredentials: () => mockListCredentials()
}));
jest.mock('../../../client/src/api/endpoints/models', () => ({
  fetchModels: jest.fn().mockResolvedValue([{ id: 'local', name: { en: 'Local model' } }])
}));
jest.mock('../../../client/src/api/switchOversAdminApi', () => ({
  UPLOAD_LIMITS: { bytes: 200 * 1024 * 1024, files: 20 },
  fetchSwitchOvers: jest.fn(),
  fetchSwitchOver: jest.fn(),
  fetchSwitchOverReport: jest.fn(),
  fetchSwitchOverAssistant: jest.fn(),
  fetchComparisons: jest.fn(),
  fetchComparison: jest.fn(),
  downloadSwitchOverReport: jest.fn(),
  uploadExport: jest.fn(),
  deleteSwitchOver: jest.fn(),
  startImport: jest.fn(),
  cancelImport: jest.fn(),
  startComparison: jest.fn(),
  rateAnswers: jest.fn(),
  revealComparison: jest.fn(),
  cancelComparison: jest.fn(),
  deleteComparison: jest.fn()
}));

// It needs a data router, and nothing here is typed in.
jest.mock('../../../client/src/features/admin/hooks/useUnsavedChanges', () => ({
  useUnsavedChanges: () => ({ blocker: { state: 'unblocked' }, markSaved: jest.fn() })
}));

const api = require('../../../client/src/api/switchOversAdminApi');
const { enT, deT } = require('./helpers/i18nMock');
const ListPage = require('../../../client/src/features/admin/pages/AdminSwitchOversPage').default;
const RunPage = require('../../../client/src/features/admin/pages/AdminSwitchOverPage').default;
const ComparePage =
  require('../../../client/src/features/admin/pages/AdminSwitchOverComparePage').default;
const ComparisonPage =
  require('../../../client/src/features/admin/pages/AdminSwitchOverComparisonPage').default;
const {
  groupByReason
} = require('../../../client/src/features/admin/components/switch-over/ReportLines');

const assistant = (key, name, more = {}) => ({
  key,
  name,
  description: '',
  model: null,
  outcomes: { lost: 1, manual: 0, changed: 0, moved: 0, info: 0 },
  files: 0,
  webPages: 0,
  integrations: 0,
  pastAnswers: 0,
  imported: null,
  ...more
});

const line = (outcome, what, why, assistantKey = 'a') => ({
  outcome,
  what,
  why,
  assistantKey,
  assistant: assistantKey === 'a' ? 'Travel desk' : 'Editor',
  file: 'gpts.json',
  path: what,
  to: null,
  preview: null
});

const RUN = {
  id: 'run-1',
  productName: 'Custom GPT',
  createdAt: '2026-12-01T10:00:00.000Z',
  language: 'en',
  uploads: [{ name: 'gpts.json', bytes: 10 }],
  counts: { assistants: 2, imported: 0 },
  totals: { accounted: 14, byOutcome: { lost: 10, manual: 1, changed: 0, moved: 2, info: 1 } },
  assistants: [assistant('a', 'Travel desk'), assistant('b', 'Editor')],
  lastImport: null
};

const LINES = [
  ...Array.from({ length: 8 }, (_, n) => line('lost', `Base model ${n + 1}`, 'No base models.')),
  line('lost', 'Owner', 'An app has no owner.'),
  line('manual', 'Sign-in', 'Add the key.'),
  line('lost', 'Canvas', 'There is no canvas.', 'b'),
  line('moved', 'Name', '')
];

function open(path) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path="/admin/switch-over" element={<ListPage />} />
        <Route path="/admin/switch-over/:switchOverId" element={<RunPage />} />
        <Route path="/admin/switch-over/:switchOverId/compare" element={<ComparePage />} />
        <Route
          path="/admin/switch-over/:switchOverId/comparisons/:comparisonId"
          element={<ComparisonPage />}
        />
      </Routes>
    </MemoryRouter>
  );
}

beforeEach(() => {
  jest.clearAllMocks();
  mockT = enT;
  mockLanguage = 'en';
  mockFlag = true;
  mockUser = { id: 'admin', isAdmin: true, permissions: { adminAccess: true } };
  mockListCredentials.mockResolvedValue([{ id: 'rooms-key' }]);
  api.fetchSwitchOvers.mockResolvedValue({ items: [], nextCursor: null });
  api.fetchSwitchOver.mockResolvedValue(RUN);
  api.fetchSwitchOverReport.mockResolvedValue({
    totals: RUN.totals,
    language: 'en',
    items: LINES
  });
  api.fetchComparisons.mockResolvedValue({ items: [], nextCursor: null });
});

afterEach(() => jest.useRealTimers());

describe('the feature is off', () => {
  test('nothing is requested, and a full admin is sent to Features', () => {
    mockFlag = undefined;
    open('/admin/switch-over');
    expect(screen.getByText('The switch-over is switched off.')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Open Features' })).toHaveAttribute(
      'href',
      '/admin/features'
    );
    expect(api.fetchSwitchOvers).not.toHaveBeenCalled();
  });
});

describe('upload', () => {
  const choose = files =>
    fireEvent.change(screen.getByLabelText('Files of the export'), { target: { files } });
  const fileOf = bytes => {
    const file = new File(['x'], 'export.zip');
    Object.defineProperty(file, 'size', { value: bytes });
    return file;
  };

  test('says the limits before a file is chosen and refuses more', async () => {
    open('/admin/switch-over');
    expect(screen.getByText(/up to 20 single files\. At most 200 MB/)).toBeInTheDocument();
    const submit = screen.getByRole('button', { name: 'Upload and read' });
    expect(submit).toBeDisabled();
    choose([fileOf(201 * 1024 * 1024)]);
    expect(submit).toBeDisabled();
    expect(screen.getByText(/This is too much: 1 file/)).toBeInTheDocument();
    choose(Array.from({ length: 21 }, () => fileOf(1)));
    expect(submit).toBeDisabled();
    choose([fileOf(150 * 1024 * 1024)]);
    expect(submit).toBeEnabled();
    await screen.findByText('No export was uploaded yet.');
  });

  test('opens the new export, or says why the server refused it', async () => {
    api.uploadExport.mockRejectedValueOnce({
      response: {
        status: 400,
        data: { code: 'SWITCH_OVER_EXPORT_INVALID', detail: 'No assistant found.' }
      }
    });
    open('/admin/switch-over');
    choose([fileOf(10)]);
    fireEvent.click(screen.getByRole('button', { name: 'Upload and read' }));
    expect(await screen.findByText(/No assistant found/)).toBeInTheDocument();
    api.uploadExport.mockResolvedValueOnce(RUN);
    fireEvent.click(screen.getByRole('button', { name: 'Upload and read' }));
    expect(
      await screen.findByRole('heading', { name: 'Custom GPT: from export to app' })
    ).toBeInTheDocument();
  });
});

test.each(['memory', 'timeout'])(
  'an export that takes too much to read (%s) is not called too large',
  async reason => {
    api.fetchSwitchOvers.mockRejectedValue({
      response: { status: 413, data: { code: 'SWITCH_OVER_TOO_LARGE', details: { reason } } }
    });
    open('/admin/switch-over');
    expect(await screen.findByText(/too much to read at once/)).toBeInTheDocument();
  }
);

test('only what somebody may delete has a button to delete it', async () => {
  api.fetchSwitchOvers.mockResolvedValue({
    items: [
      { ...RUN, canDelete: true },
      { ...RUN, id: 'run-2', productName: 'Langdock', canDelete: false }
    ],
    nextCursor: null
  });
  open('/admin/switch-over');
  expect(await screen.findByRole('button', { name: /Delete Custom GPT/ })).toBeInTheDocument();
  expect(screen.getByRole('link', { name: /Langdock/ })).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: /Delete Langdock/ })).not.toBeInTheDocument();
});

describe('losses before the import', () => {
  test('are counted and listed above the import button', async () => {
    open('/admin/switch-over/run-1');
    const lost = await screen.findByTestId('switch-over-lines-lost');
    expect(within(lost).getByText('10 lines')).toBeInTheDocument();
    expect(within(lost).getByText('Owner')).toBeInTheDocument();
    const button = screen.getByRole('button', { name: 'Import 2 assistants' });
    expect(lost.compareDocumentPosition(button)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    expect(button).toBeDisabled();
    expect(
      screen.getByText(/10 lines of the report say that something gets lost\. 1 line is left/)
    ).toBeInTheDocument();
  });

  test('no import is offered while the report is missing', async () => {
    api.fetchSwitchOverReport.mockRejectedValue(new Error('down'));
    open('/admin/switch-over/run-1');
    expect(await screen.findByText(/The report could not be loaded/)).toBeInTheDocument();
    expect(screen.queryByTestId('switch-over-import')).not.toBeInTheDocument();
  });

  test('many lines with one reason are grouped, with their number', async () => {
    open('/admin/switch-over/run-1');
    const lost = await screen.findByTestId('switch-over-lines-lost');
    expect(within(lost).queryByText('Base model 4')).not.toBeInTheDocument();
    const more = within(lost).getByRole('button', { name: 'Show 5 more with the same reason' });
    expect(more).toHaveAttribute('aria-expanded', 'false');
    fireEvent.click(more);
    expect(within(lost).getByText('Base model 8')).toBeInTheDocument();
    expect(within(lost).getByRole('button', { name: 'Show fewer' })).toHaveAttribute(
      'aria-expanded',
      'true'
    );
  });

  describe('a line that stands for several values', () => {
    const tags = Array.from({ length: 250 }, (_, n) => ({ path: `/tags/${n}`, value: `tag ${n}` }));
    const show = async (parts, more = {}) => {
      api.fetchSwitchOverReport.mockResolvedValue({
        totals: RUN.totals,
        language: 'en',
        items: [{ ...line('lost', 'Tags', 'No tags.'), preview: 'tag 0, tag 1…', parts, ...more }]
      });
      open('/admin/switch-over/run-1');
      return within(await screen.findByTestId('switch-over-lines-lost'));
    };

    test('says how many, and opens them all with their places', async () => {
      const lost = await show(tags);
      const button = lost.getByRole('button', { name: 'Show all 250 values' });
      expect(button).toHaveAttribute('aria-expanded', 'false');
      expect(button).toHaveAccessibleDescription('Tags');
      expect(lost.queryByText('tag 7')).not.toBeInTheDocument();
      fireEvent.click(button);
      expect(button).toHaveAttribute('aria-expanded', 'true');
      expect(button).toHaveAccessibleName('Hide the values');
      expect(lost.getByText('tag 7')).toBeInTheDocument();
      expect(lost.getByText('/tags/7')).toBeInTheDocument();
      expect(lost.getByText('From the file gpts.json')).toBeInTheDocument();
      expect(lost.queryByText('tag 249')).not.toBeInTheDocument();
      fireEvent.click(lost.getByRole('button', { name: 'Show 50 more' }));
      expect(lost.getByText('tag 249')).toBeInTheDocument();
    });

    test('names the thing and the file of each value when they differ', async () => {
      const lost = await show([
        { path: '/0/x', value: 'one', record: 'Tool A', file: 'a.json' },
        { path: '', value: '', record: 'Tool B', file: 'b.json' }
      ]);
      fireEvent.click(lost.getByRole('button', { name: 'Show all 2 values' }));
      const [first, second] = lost.getAllByRole('listitem').slice(-2);
      expect(first).toHaveTextContent('oneTool A · a.json · /0/x');
      expect(second).toHaveTextContent('(empty)Tool B · b.json · the whole file');
      expect(lost.queryByText(/From the file/)).not.toBeInTheDocument();
    });

    test('says how many values are counted but not listed', async () => {
      const lost = await show(tags.slice(0, 2), { moreParts: 1200 });
      fireEvent.click(lost.getByRole('button', { name: 'Show all 1,202 values' }));
      expect(lost.getByText('1,200 more values are counted, but not listed.')).toBeInTheDocument();
    });

    test('offers nothing when the line shows it all', async () => {
      const lost = await show([]);
      expect(lost.queryByRole('button')).not.toBeInTheDocument();
    });
  });

  test('the report is asked for in the language of the UI', async () => {
    mockT = deT;
    mockLanguage = 'de';
    api.fetchSwitchOverReport.mockResolvedValue({
      totals: RUN.totals,
      language: 'de',
      items: [{ ...line('lost', 'Besitz', 'Ohne.'), preview: 'Owner of the desk' }]
    });
    open('/admin/switch-over/run-1');
    const what = await screen.findByText('Besitz');
    expect(api.fetchSwitchOverReport).toHaveBeenCalledWith('run-1', 'de');
    expect(what).not.toHaveAttribute('lang');
    // The export is English: a screen reader reads its values that way.
    expect(screen.getByText('Owner of the desk')).toHaveAttribute('lang', 'en');
    expect(screen.queryByText(/auf Englisch/)).not.toBeInTheDocument();
  });

  test('a report that is only in English says so and is marked as English', async () => {
    mockT = deT;
    mockLanguage = 'de';
    open('/admin/switch-over/run-1');
    expect(await screen.findByText('Owner')).toHaveAttribute('lang', 'en');
    expect(screen.getByText('An app has no owner.')).toHaveAttribute('lang', 'en');
    expect(screen.getByText(/auf Englisch/)).toBeInTheDocument();
  });

  test('a long group comes after the lines that stand alone', () => {
    const groups = groupByReason(LINES.filter(({ outcome }) => outcome === 'lost'));
    expect(groups.map(({ lines }) => lines.length)).toEqual([1, 1, 8]);
  });

  test('the tick counts only for the assistants it was made for', async () => {
    api.startImport.mockResolvedValue({
      id: 'job',
      state: 'queued',
      progress: { done: 0, total: 1 },
      assistants: []
    });
    open('/admin/switch-over/run-1');
    const tick = await screen.findByLabelText('I have read what gets lost and what is left to do.');
    fireEvent.click(tick);
    expect(screen.getByRole('button', { name: 'Import 2 assistants' })).toBeEnabled();

    fireEvent.click(screen.getByLabelText('Choose Travel desk'));
    const one = screen.getByRole('button', { name: 'Import 1 assistant' });
    expect(one).toBeDisabled();
    expect(
      within(screen.getByTestId('switch-over-lines-lost')).getByText('1 line')
    ).toBeInTheDocument();

    fireEvent.click(screen.getByLabelText('I have read what gets lost and what is left to do.'));
    await act(async () => fireEvent.click(one));
    expect(api.startImport).toHaveBeenCalledWith('run-1', { assistants: ['b'], models: {} });
    expect(screen.getByText('Waiting for other imports and comparisons…')).toBeInTheDocument();
  });

  test('a content admin reads that connections need a full admin and sends no credentials', async () => {
    mockUser = { id: 'editor', isAdmin: false, permissions: { contentAdmin: true } };
    api.fetchSwitchOver.mockResolvedValue({
      ...RUN,
      assistants: [assistant('a', 'Travel desk', { integrations: 1 })]
    });
    api.startImport.mockResolvedValue({ ...RUN.lastImport, state: 'done', assistants: [] });
    open('/admin/switch-over/run-1');
    expect(
      await screen.findByText(/Only a full administrator can create connections/)
    ).toBeInTheDocument();
    fireEvent.click(screen.getByLabelText('I have read what gets lost and what is left to do.'));
    await act(async () =>
      fireEvent.click(screen.getByRole('button', { name: 'Import 1 assistant' }))
    );
    expect(api.startImport.mock.calls[0][1]).not.toHaveProperty('credentials');
    expect(mockListCredentials).not.toHaveBeenCalled();
  });

  test('a credential is sent only with the host the admin saw and confirmed', async () => {
    api.fetchSwitchOver.mockResolvedValue({
      ...RUN,
      assistants: [assistant('a', 'Travel desk', { integrations: 2 })]
    });
    api.fetchSwitchOverReport.mockResolvedValue({ totals: RUN.totals, language: 'en', items: [] });
    api.fetchSwitchOverAssistant.mockImplementation(async (_id, key) => ({
      key,
      integrations: [
        { id: 'rooms', name: 'Rooms', signIn: 'bearer', host: 'rooms.example.com' },
        { id: 'lost', name: 'Lost', signIn: 'bearer', host: null }
      ]
    }));
    api.startImport.mockResolvedValue({ ...RUN.lastImport, state: 'done', assistants: [] });
    open('/admin/switch-over/run-1');
    const choice = await screen.findByLabelText('Rooms');
    expect(choice).toHaveAccessibleDescription('Leads to rooms.example.com');
    expect(screen.getByLabelText('Lost')).toBeDisabled();
    const button = screen.getByRole('button', { name: 'Import 1 assistant' });
    expect(button).toBeEnabled();
    fireEvent.change(choice, { target: { value: 'rooms-key' } });
    expect(button).toBeDisabled();
    expect(
      screen.getByText(/"rooms-key" is sent to rooms\.example\.com once the connection is on/)
    ).toBeInTheDocument();
    fireEvent.click(screen.getByLabelText(/I know where the credentials are sent/));
    await act(async () => fireEvent.click(button));
    expect(api.startImport.mock.calls[0][1].credentials).toEqual({
      rooms: { credential: 'rooms-key', host: 'rooms.example.com' }
    });
  });

  test('an assistant that was imported before is not chosen, and says what is still there', async () => {
    api.fetchSwitchOver.mockResolvedValue({
      ...RUN,
      assistants: [
        assistant('a', 'Travel desk', {
          imported: {
            appId: 'travel-desk',
            appExists: false,
            stillThere: { projectIds: ['travel-desk-files'], integrationIds: ['rooms'] }
          }
        }),
        assistant('b', 'Editor')
      ],
      leftovers: [{ type: 'project', id: 'half-made' }]
    });
    open('/admin/switch-over/run-1');
    expect(await screen.findByLabelText('Choose Travel desk')).not.toBeChecked();
    expect(screen.getByLabelText('Choose Editor')).toBeChecked();
    expect(screen.getByRole('link', { name: 'travel-desk-files' })).toHaveAttribute(
      'href',
      '/admin/projects/travel-desk-files'
    );
    expect(await screen.findByTestId('switch-over-leftovers')).toHaveTextContent(
      'Project half-made'
    );
  });

  test('an import is followed to its end and names what failed', async () => {
    jest.useFakeTimers();
    const job = { id: 'job', progress: { done: 1, total: 2 }, assistants: [] };
    api.fetchSwitchOver
      .mockResolvedValueOnce({ ...RUN, lastImport: { ...job, state: 'running' } })
      .mockResolvedValue({
        ...RUN,
        assistants: [
          assistant('a', 'Travel desk', {
            imported: { appId: 'travel-desk', appExists: true }
          }),
          assistant('b', 'Editor')
        ],
        lastImport: {
          ...job,
          state: 'done',
          assistants: [
            {
              key: 'a',
              state: 'done',
              integrationIds: ['rooms-2'],
              earlier: { projectIds: [], integrationIds: ['rooms'] }
            },
            { key: 'b', state: 'failed', error: 'The disk is full.' }
          ]
        }
      });
    open('/admin/switch-over/run-1');
    await act(async () => {});
    expect(screen.queryByTestId('switch-over-import-result')).not.toBeInTheDocument();
    await act(async () => jest.advanceTimersByTimeAsync(1600));
    const result = screen.getByTestId('switch-over-import-result');
    expect(result).toHaveTextContent('1 of 2 assistants imported.');
    expect(result).toHaveTextContent('Editor: The disk is full.');
    expect(result).toHaveTextContent('1 connection is switched off.');
    expect(within(result).getByRole('link', { name: 'rooms-2' })).toHaveAttribute(
      'href',
      '/admin/integrations/rooms-2'
    );
    expect(result).toHaveTextContent('An earlier import made these');
    expect(
      screen.getByRole('link', { name: 'Compare answers of Travel desk' })
    ).toBeInTheDocument();
    expect(mockAnnounce).toHaveBeenCalledWith('The import has ended.');
    await act(async () => jest.advanceTimersByTimeAsync(10000));
    expect(api.fetchSwitchOver).toHaveBeenCalledTimes(2);
  });

  test('the German page is German, and says that the lines are English', async () => {
    mockT = deT;
    mockLanguage = 'de';
    open('/admin/switch-over/run-1');
    expect(await screen.findByText('Die Zeilen des Berichts sind auf Englisch.')).toBeVisible();
    expect(document.body).not.toHaveTextContent(/admin\.switchOver/);
  });
});

describe('blind rating', () => {
  const blindQuestion = n => ({
    n,
    question: `Question text ${n}`,
    state: 'answered',
    counted: true,
    blind: true,
    answers: { A: `Left ${n}`, B: `Right ${n}` },
    sources: []
  });
  const openQuestion = (n, rating = 'better') => ({
    n,
    question: `Question text ${n}`,
    state: 'answered',
    counted: true,
    blind: false,
    model: 'local-model',
    oldAnswer: `Right ${n}`,
    newAnswer: `Left ${n}`,
    newSide: 'A',
    rating,
    judge: { verdict: 'same', reason: 'Both are fine.' },
    sources: []
  });
  const comparison = (questions, more = {}) => ({
    id: 'c1',
    state: 'done',
    createdAt: '2026-12-01T10:00:00.000Z',
    assistantName: 'Travel desk',
    appId: 'travel-desk',
    judgeModelId: 'local',
    revealed: false,
    progress: { done: 2, total: 2 },
    counts: { questions: 2, rated: 0, failed: 0 },
    people: null,
    judge: null,
    questions,
    ...more
  });
  const PATH = '/admin/switch-over/run-1/comparisons/c1';
  const SIDES = /Old answer|Answer of iHub|Both are fine|local-model/;

  test('a rated question keeps its sides to itself until the last one is rated', async () => {
    api.fetchComparison.mockResolvedValue(comparison([blindQuestion(1), blindQuestion(2)]));
    api.rateAnswers.mockResolvedValueOnce(
      comparison([openQuestion(1), blindQuestion(2)], {
        counts: { questions: 2, rated: 1, failed: 0 },
        people: { better: 1, same: 0, worse: 0 }
      })
    );
    open(PATH);
    const first = await screen.findByTestId('switch-over-question-1');
    expect(document.body).not.toHaveTextContent(SIDES);
    await act(async () =>
      fireEvent.click(within(first).getByRole('button', { name: 'A is better' }))
    );
    expect(api.rateAnswers).toHaveBeenCalledWith('run-1', 'c1', { question: 1, better: 'A' });
    expect(first).toHaveTextContent('You have rated this question.');
    expect(first).toHaveTextContent('Left 1');
    expect(document.body).not.toHaveTextContent(SIDES);
    expect(screen.queryByTestId('switch-over-result')).not.toBeInTheDocument();
    expect(screen.getByText('Question 2 of 2')).toHaveFocus();

    api.rateAnswers.mockResolvedValueOnce(
      comparison([openQuestion(1), openQuestion(2, 'worse')], {
        counts: { questions: 2, rated: 2, failed: 0 },
        people: { better: 1, same: 0, worse: 1 },
        judge: { better: 0, same: 2, worse: 0 }
      })
    );
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'B is better' })));
    expect(screen.getByTestId('switch-over-result')).toBeInTheDocument();
    expect(first).toHaveTextContent('Answer of iHub · was A');
    expect(first).toHaveTextContent('Both are fine.');
    expect(first).toHaveTextContent('Model that answered: local-model');
  });

  test('showing the sides early asks first and says what is given up', async () => {
    api.fetchComparison.mockResolvedValue(comparison([blindQuestion(1), blindQuestion(2)]));
    api.revealComparison.mockResolvedValue(
      comparison([openQuestion(1, null), openQuestion(2, null)], { revealed: true })
    );
    open(PATH);
    fireEvent.click(await screen.findByRole('button', { name: 'Show which is which' }));
    const dialog = await screen.findByRole('alertdialog');
    expect(dialog).toHaveTextContent('2 questions are not rated. You cannot rate them afterwards.');
    expect(api.revealComparison).not.toHaveBeenCalled();
    await act(async () =>
      fireEvent.click(within(dialog).getByRole('button', { name: 'Show which is which' }))
    );
    await waitFor(() =>
      expect(screen.getByTestId('switch-over-question-1')).toHaveTextContent('Not rated')
    );
    expect(screen.getByText('Nobody rated an answer.')).toBeInTheDocument();
  });

  test('a question with an incomplete answer is read, not rated', async () => {
    const counts = { questions: 2, rated: 0, failed: 0, incomplete: 1 };
    const incomplete = { ...blindQuestion(1), counted: false };
    api.fetchComparison.mockResolvedValue(comparison([incomplete, blindQuestion(2)], { counts }));
    api.rateAnswers.mockResolvedValue(
      comparison(
        [
          { ...openQuestion(1, null), counted: false, incomplete: 'time', judge: null },
          openQuestion(2)
        ],
        {
          counts: { ...counts, rated: 1 },
          people: { better: 1, same: 0, worse: 0 }
        }
      )
    );
    open(PATH);
    const first = await screen.findByTestId('switch-over-question-1');
    expect(first).toHaveTextContent('Left 1');
    expect(first).toHaveTextContent('At least one of these answers is not complete');
    expect(within(first).queryByRole('button')).not.toBeInTheDocument();
    expect(screen.getByText('0 of 1 rated')).toBeInTheDocument();
    expect(
      screen.getByText('1 question does not count, because an answer is not complete.')
    ).toBeInTheDocument();
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'A is better' })));
    expect(first).toHaveTextContent('The new app ran out of time');
    expect(first).not.toHaveTextContent('Not rated');
    expect(screen.queryByText(/was not rated/)).not.toBeInTheDocument();
  });

  test('a comparison can ask only what was not compared yet', async () => {
    const imported = { appId: 'travel-desk', appExists: true };
    api.fetchSwitchOver.mockResolvedValue({
      ...RUN,
      assistants: [{ ...RUN.assistants[0], imported }]
    });
    api.fetchSwitchOverAssistant.mockResolvedValue({
      ...RUN.assistants[0],
      app: {},
      pastAnswers: [{ question: 'Q', answer: 'A' }]
    });
    api.startComparison.mockResolvedValue({ id: 'c1' });
    api.fetchComparison.mockResolvedValue(comparison([blindQuestion(1)]));
    open('/admin/switch-over/run-1/compare');
    fireEvent.click(
      await screen.findByRole('checkbox', { name: 'Only questions that were not compared yet' })
    );
    await act(async () =>
      fireEvent.click(screen.getByRole('button', { name: 'Start the comparison' }))
    );
    expect(api.startComparison).toHaveBeenCalledWith('run-1', {
      assistant: RUN.assistants[0].key,
      skipCompared: true
    });
  });
});
