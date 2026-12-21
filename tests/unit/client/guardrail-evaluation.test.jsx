// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Admin → Guardrails → Evaluation (#4433 slice 2).
 *
 * Pinned here: the result table shows "n/a" and "Not covered" and its counts
 * are buttons with accessible names that open the texts; the text view marks
 * expected and found passages and names each outcome in words, not by colour;
 * the last-result badge says when it is stale, and in the confirmation offers
 * "Evaluate first" when there is none; the evaluation page lists the shipped
 * sets and starts a run with the chosen set and guardrail.
 */
import { act, fireEvent, render, screen } from '@testing-library/react';
import '@testing-library/jest-dom';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import EvalResultTable from '../../../client/src/features/admin/components/guardrails/EvalResultTable';
import EvalTextView from '../../../client/src/features/admin/components/guardrails/EvalTextView';
import LastEvaluationBadge from '../../../client/src/features/admin/components/guardrails/LastEvaluationBadge';
import AdminGuardrailEvaluationPage from '../../../client/src/features/admin/pages/AdminGuardrailEvaluationPage';
import AdminGuardrailEvalRunPage from '../../../client/src/features/admin/pages/AdminGuardrailEvalRunPage';
import {
  cancelEvalRun,
  fetchEvalDetectors,
  fetchEvalRun,
  fetchEvalRuns,
  fetchEvalSets,
  startEvalRun
} from '../../../client/src/api/guardrailEvalAdminApi';

jest.mock('react-i18next', () => {
  const interpolate = (text, values = {}) =>
    String(text).replace(/{{(\w+)}}/g, (_, name) => String(values[name] ?? ''));
  return {
    useTranslation: () => ({
      t: (key, fallback, values) =>
        typeof fallback === 'string'
          ? interpolate(fallback, values)
          : interpolate(fallback?.defaultValue || key, fallback),
      i18n: { language: 'en' }
    })
  };
});
jest.mock('../../../client/src/shared/components/Icon', () => ({
  __esModule: true,
  default: () => null
}));
const mockAnnounce = jest.fn();
jest.mock('../../../client/src/shared/announce/AnnouncerProvider', () => ({
  useAnnounce: () => mockAnnounce
}));
jest.mock('../../../client/src/api/guardrailEvalAdminApi', () => ({
  fetchEvalSets: jest.fn(),
  fetchEvalDetectors: jest.fn(),
  fetchEvalRuns: jest.fn(),
  startEvalRun: jest.fn(),
  deleteEvalRun: jest.fn(),
  fetchEvalRun: jest.fn(),
  fetchEvalRunItems: jest.fn(),
  cancelEvalRun: jest.fn()
}));
jest.mock('../../../client/src/api/guardrailsAdminApi', () => ({
  fetchGuardrails: jest.fn(() => Promise.resolve({ items: [] }))
}));
jest.mock('../../../client/src/api/adminApi', () => ({
  getAdminApiErrorMessage: error => error?.message || 'error'
}));

const flush = () =>
  act(async () => {
    for (let i = 0; i < 10; i++) await Promise.resolve();
  });

const DETECTOR = {
  key: 'guardrail:personal-data',
  type: 'guardrail',
  overall: {
    expected: 20,
    right: 18,
    missed: 2,
    invented: 0,
    precision: 1,
    recall: 0.9,
    charsCovered: 0.95,
    textsLeaking: 2
  },
  byKind: {
    iban: { expected: 10, right: 10, missed: 0, invented: 0, precision: 1, recall: 1, few: true },
    phone: { expected: 10, right: 8, missed: 2, invented: 0, precision: null, recall: 0.8 },
    name: { covered: false, expected: 46 }
  },
  errors: 0
};

describe('EvalResultTable', () => {
  it('shows n/a and Not covered, and opens the texts behind a count', () => {
    const onOpen = jest.fn();
    render(<EvalResultTable detector={DETECTOR} title="Personal data" onOpen={onOpen} />);
    expect(screen.getByText('Not covered')).toBeInTheDocument();
    expect(screen.getAllByText('n/a').length).toBeGreaterThan(0);
    expect(screen.getAllByText('Few examples: treat as a rough guide').length).toBe(1);
    const missed = screen.getByRole('button', {
      name: 'missed: 2 for phone. Show the texts'
    });
    fireEvent.click(missed);
    expect(onOpen).toHaveBeenCalledWith({
      detector: 'guardrail:personal-data',
      kind: 'phone',
      outcome: 'missed'
    });
  });
});

describe('EvalTextView', () => {
  it('marks expected and found passages and names each outcome in words', () => {
    const text = 'IBAN DE89 3704 0044 0532 0130 00, call 030 23125 001';
    const iban = { start: 5, end: 32, kind: 'iban' };
    const phone = { start: 39, end: 52, kind: 'phone' };
    render(
      <EvalTextView
        item={{
          text,
          expected: [iban, phone],
          found: [iban],
          right: [{ expected: iban, found: iban }],
          missed: [phone],
          invented: [],
          wrongKind: []
        }}
      />
    );
    expect(screen.getByText('expected')).toBeInTheDocument();
    expect(screen.getByText('found')).toBeInTheDocument();
    expect(screen.getByText('Right')).toBeInTheDocument();
    expect(screen.getByText('Missed')).toBeInTheDocument();
    expect(screen.getByText('"030 23125 001"')).toBeInTheDocument();
    const marks = document.querySelectorAll('mark');
    expect([...marks].map(mark => mark.textContent)).toEqual([
      'DE89 3704 0044 0532 0130 00',
      '030 23125 001'
    ]);
  });
});

describe('LastEvaluationBadge', () => {
  it('shows the numbers and says when the result is stale', () => {
    render(
      <MemoryRouter>
        <LastEvaluationBadge
          guardrailId="personal-data"
          result={{ runId: 'run_1', overall: { precision: 0.97, recall: 0.9 }, stale: true }}
        />
      </MemoryRouter>
    );
    expect(screen.getByText('Precision 97 %, recall 90 %')).toBeInTheDocument();
    expect(screen.getByText('Stale')).toBeInTheDocument();
  });

  it('offers to evaluate first in the confirmation when there is no result', () => {
    render(
      <MemoryRouter>
        <LastEvaluationBadge guardrailId="personal-data" result={null} variant="confirm" />
      </MemoryRouter>
    );
    expect(screen.getByRole('link', { name: 'Evaluate first' })).toHaveAttribute(
      'href',
      '/admin/guardrails/evaluation?guardrail=personal-data'
    );
  });

  it('shows nothing in a list row without a result', () => {
    const { container } = render(
      <MemoryRouter>
        <LastEvaluationBadge guardrailId="personal-data" result={null} />
      </MemoryRouter>
    );
    expect(container).toBeEmptyDOMElement();
  });
});

describe('AdminGuardrailEvaluationPage', () => {
  beforeEach(() => {
    fetchEvalSets.mockResolvedValue([
      {
        id: 'shipped-de-mixed-v1',
        name: { en: 'German mixed texts' },
        language: 'de',
        shipped: true,
        entries: 100,
        kinds: { iban: 10 }
      },
      {
        id: 'shipped-en-mixed-v1',
        name: { en: 'English mixed texts' },
        language: 'en',
        shipped: true,
        entries: 100,
        kinds: { iban: 8 }
      }
    ]);
    fetchEvalDetectors.mockResolvedValue([
      { kind: 'detector', type: 'builtin', patterns: ['email', 'iban'] },
      {
        kind: 'guardrail',
        guardrailId: 'personal-data',
        name: { en: 'Personal data' },
        kinds: ['email', 'iban']
      }
    ]);
    fetchEvalRuns.mockResolvedValue({ items: [], nextCursor: null });
    startEvalRun.mockResolvedValue({ id: 'run_abc', state: 'queued' });
  });

  it('lists the shipped sets and starts a run on the chosen set and guardrail', async () => {
    render(
      <MemoryRouter initialEntries={['/admin/guardrails/evaluation?guardrail=personal-data']}>
        <Routes>
          <Route path="/admin/guardrails/evaluation" element={<AdminGuardrailEvaluationPage />} />
          <Route path="/admin/guardrails/evaluation/runs/:runId" element={<div>Run page</div>} />
        </Routes>
      </MemoryRouter>
    );
    await flush();
    expect(screen.getAllByText('Shipped')).toHaveLength(2);
    // The set in the UI language is picked first.
    expect(screen.getByRole('radio', { name: /English mixed texts/ })).toBeChecked();
    expect(screen.getByRole('checkbox', { name: /Personal data/ })).toBeChecked();
    fireEvent.click(screen.getByRole('radio', { name: /German mixed texts/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Start evaluation' }));
    await flush();
    expect(startEvalRun).toHaveBeenCalledWith({
      setId: 'shipped-de-mixed-v1',
      detectors: [{ kind: 'guardrail', guardrailId: 'personal-data' }]
    });
    expect(screen.getByText('Run page')).toBeInTheDocument();
  });

  it('picks at most two finished runs, older first, and says so', async () => {
    const done = (id, createdAt) => ({
      id,
      state: 'done',
      setId: 'shipped-de-mixed-v1',
      createdAt,
      detectors: [DETECTOR]
    });
    fetchEvalRuns.mockResolvedValue({
      items: [
        done('run_new', '2026-12-20T12:00:00Z'),
        done('run_mid', '2026-12-20T11:00:00Z'),
        done('run_old', '2026-12-20T10:00:00Z')
      ],
      nextCursor: null
    });
    mockAnnounce.mockClear();
    render(
      <MemoryRouter initialEntries={['/admin/guardrails/evaluation?compare=run_new']}>
        <Routes>
          <Route path="/admin/guardrails/evaluation" element={<AdminGuardrailEvaluationPage />} />
        </Routes>
      </MemoryRouter>
    );
    await flush();
    const boxes = screen.getAllByRole('checkbox', { name: /Compare the evaluation of/ });
    expect(boxes).toHaveLength(3);
    // ?compare= ticks the run it came from.
    expect(boxes[0]).toBeChecked();
    expect(screen.queryByRole('link', { name: 'Compare the two chosen' })).not.toBeInTheDocument();
    fireEvent.click(boxes[2]);
    // The older run is "before", whatever the order of the ticks.
    expect(screen.getByRole('link', { name: 'Compare the two chosen' })).toHaveAttribute(
      'href',
      '/admin/guardrails/evaluation/compare?left=run_old&right=run_new'
    );
    expect(mockAnnounce).toHaveBeenLastCalledWith(expect.stringMatching(/^Two evaluations/));
    // A third tick replaces the earlier of the two picks.
    fireEvent.click(boxes[1]);
    expect(boxes[0]).not.toBeChecked();
    expect(screen.getByRole('link', { name: 'Compare the two chosen' })).toHaveAttribute(
      'href',
      '/admin/guardrails/evaluation/compare?left=run_old&right=run_mid'
    );
    expect(mockAnnounce).toHaveBeenLastCalledWith(
      expect.stringMatching(/^The earlier choice was replaced/)
    );
    fireEvent.click(boxes[1]);
    expect(mockAnnounce).toHaveBeenLastCalledWith(expect.stringMatching(/^One evaluation/));
  });
});

describe('AdminGuardrailEvaluationPage with entity models', () => {
  it('offers a placed entity model with its licence and starts a run on it', async () => {
    fetchEvalSets.mockResolvedValue([
      {
        id: 'shipped-de-mixed-v1',
        name: { en: 'German mixed texts' },
        language: 'de',
        shipped: true,
        entries: 100,
        kinds: {}
      }
    ]);
    fetchEvalDetectors.mockResolvedValue([
      { kind: 'detector', type: 'builtin', patterns: ['email'] },
      {
        kind: 'detector',
        type: 'entities',
        model: 'eu-pii',
        name: 'EU PII',
        kinds: ['address', 'name'],
        service: false,
        licence: { model: 'Apache-2.0' }
      }
    ]);
    fetchEvalRuns.mockResolvedValue({ items: [], nextCursor: null });
    startEvalRun.mockResolvedValue({ id: 'run_abc', state: 'queued' });
    render(
      <MemoryRouter initialEntries={['/admin/guardrails/evaluation']}>
        <Routes>
          <Route path="/admin/guardrails/evaluation" element={<AdminGuardrailEvaluationPage />} />
          <Route path="/admin/guardrails/evaluation/runs/:runId" element={<div>Run page</div>} />
        </Routes>
      </MemoryRouter>
    );
    await flush();
    const choice = screen.getByRole('checkbox', { name: /Entity model "EU PII"/ });
    expect(screen.getByText(/Licence: Apache-2.0/)).toBeInTheDocument();
    // Without a guardrail the built-in patterns are picked first: measure only the model.
    fireEvent.click(screen.getByRole('checkbox', { name: /All built-in patterns/ }));
    fireEvent.click(choice);
    fireEvent.click(screen.getByRole('button', { name: 'Start evaluation' }));
    await flush();
    expect(startEvalRun).toHaveBeenCalledWith({
      setId: 'shipped-de-mixed-v1',
      detectors: [{ kind: 'detector', type: 'entities', model: 'eu-pii' }]
    });
  });
});

describe('AdminGuardrailEvalRunPage', () => {
  afterEach(() => jest.useRealTimers());

  it('keeps a run a poll saw end when a slow cancel answer says running', async () => {
    jest.useFakeTimers();
    const running = {
      id: 'run_abc',
      setId: 'shipped-de-mixed-v1',
      state: 'running',
      createdAt: '2026-12-20T10:00:00Z',
      progress: { done: 25, total: 100 },
      detectors: []
    };
    fetchEvalSets.mockResolvedValue([]);
    fetchEvalRun.mockResolvedValue(running);
    let answerCancel;
    cancelEvalRun.mockReturnValue(
      new Promise(resolve => {
        answerCancel = resolve;
      })
    );
    render(
      <MemoryRouter initialEntries={['/admin/guardrails/evaluation/runs/run_abc']}>
        <Routes>
          <Route
            path="/admin/guardrails/evaluation/runs/:runId"
            element={<AdminGuardrailEvalRunPage />}
          />
        </Routes>
      </MemoryRouter>
    );
    await flush();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    // A poll sees the run end before the cancel answers.
    fetchEvalRun.mockResolvedValue({ ...running, state: 'cancelled', endedAt: 'x' });
    await act(async () => {
      jest.advanceTimersByTime(1000);
    });
    await flush();
    expect(screen.queryByRole('button', { name: 'Cancel' })).not.toBeInTheDocument();
    answerCancel({ ...running, cancelRequested: true });
    await flush();
    expect(screen.queryByRole('button', { name: 'Cancel' })).not.toBeInTheDocument();
    expect(screen.queryByRole('progressbar')).not.toBeInTheDocument();
  });
});
