// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { render, screen, fireEvent } from '@testing-library/react';
import '@testing-library/jest-dom';
import i18next from 'i18next';
import en from '../../../shared/i18n/en.json';
import de from '../../../shared/i18n/de.json';
import RunResult from '../../../client/src/features/workflows/components/RunResult';
import RunPlan, { planSummaryOf } from '../../../client/src/features/workflows/components/RunPlan';
import {
  readableResultName,
  runResultsOf,
  mainResultOf,
  resultText,
  workflowRunState
} from '../../../client/src/features/workflows/utils/runResults';
import { apiClient } from '../../../client/src/api/client';

/**
 * The result of a finished workflow run, first on its page: a version 2 run
 * shows its named results and never its inputs; a result whose For each lost
 * items says so, on the page and in what is copied or downloaded; the steps
 * fold to one line once the run is over.
 */

const mockI18n = i18next.createInstance();
jest.mock('react-i18next', () => ({
  useTranslation: () => ({ t: mockI18n.t.bind(mockI18n), i18n: mockI18n })
}));

jest.mock('../../../client/src/shared/components/Icon', () => ({
  __esModule: true,
  default: ({ name }) => <span data-testid={`icon-${name}`} />
}));

jest.mock('../../../client/src/shared/components/MarkdownDownloadMenu', () => ({
  __esModule: true,
  default: ({ content, name }) => (
    <span data-testid="download-menu" data-name={name}>
      {content}
    </span>
  )
}));

jest.mock('../../../client/src/shared/components/MarkdownViewer', () => ({
  __esModule: true,
  default: ({ name }) => <div data-testid="viewer">{name}</div>
}));

jest.mock('../../../client/src/api/client', () => ({
  apiClient: { get: jest.fn() }
}));

beforeAll(async () => {
  await mockI18n.init({
    lng: 'en',
    resources: { en: { translation: en }, de: { translation: de } },
    interpolation: { escapeValue: false }
  });
});

beforeEach(async () => {
  await mockI18n.changeLanguage('en');
});

const V2_RUN = {
  engine: 'v2',
  status: 'completed',
  // The inputs of the run: never a result.
  data: { topics: ['Rivers', 'Lakes', 'Deserts'] },
  results: {
    report: '# Summary\n\nRivers are long.',
    notes: [
      { name: 'note-1.md', text: 'One', bytes: 3 },
      { name: 'note-2.md', text: 'Two', bytes: 3 }
    ],
    missing: null
  }
};

describe('the results of a run', () => {
  it('takes a version 2 run’s named results, in order, and never its inputs', () => {
    const entries = runResultsOf(V2_RUN);
    expect(entries.map(entry => [entry.key, entry.kind, entry.title])).toEqual([
      ['report', 'text', 'Report'],
      ['notes', 'files', 'Notes']
    ]);
    expect(mainResultOf(entries).key).toBe('report');
    expect(resultText(entries[1])).toBe('# note-1.md\n\nOne\n\n# note-2.md\n\nTwo');
  });

  it('gives nothing for a run that has no results yet', () => {
    expect(runResultsOf({ engine: 'v2', status: 'failed', results: null })).toEqual([]);
  });

  it('takes the answer of the end step of a run of the old engine', () => {
    const state = {
      engine: 'legacy',
      completedNodes: ['end'],
      data: { nodeResults: { end: { output: { output: 'The answer' } } } }
    };
    expect(runResultsOf(state)).toEqual([
      { key: 'result', kind: 'text', title: 'Result', text: 'The answer' }
    ]);
  });

  it('makes a result’s name readable', () => {
    expect(readableResultName('report_2')).toBe('Report 2');
    expect(readableResultName('teamBrief')).toBe('Team brief');
  });

  it('shows a run that waits for an answer as waiting, never paused', () => {
    expect(workflowRunState({ status: 'paused' })).toBe('waiting');
    expect(workflowRunState({ status: 'completed' })).toBe('done');
    expect(workflowRunState({ status: 'cancelled' })).toBe('stopped');
    expect(workflowRunState({ status: 'pending' })).toBe('queued');
    expect(workflowRunState({ status: 'failed', needsAttention: true })).toBe('needs_attention');
  });
});

describe('the result card', () => {
  it('shows the main result with its actions, and the other files as tiles', () => {
    const onAsk = jest.fn();
    render(<RunResult entries={runResultsOf(V2_RUN)} fileBase="wf-1" onAsk={onAsk} />);
    expect(screen.getByRole('heading', { name: 'Report' })).toBeInTheDocument();
    expect(screen.getByText('Rivers are long.')).toBeInTheDocument();
    expect(screen.getAllByTestId('run-result-file').map(tile => tile.textContent)).toEqual([
      'note-1.md3 B',
      'note-2.md3 B'
    ]);
    fireEvent.click(screen.getByRole('button', { name: 'Ask about this result' }));
    expect(onAsk).toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Open note-2.md' }));
    expect(screen.getByTestId('viewer')).toHaveTextContent('note-2');
  });

  it('says which items the result leaves out, also in what is downloaded', () => {
    render(
      <RunResult
        entries={runResultsOf(V2_RUN)}
        fileBase="wf-1"
        leftOut={{ failed: 2, overLimit: 0, total: 40 }}
      />
    );
    const note = 'This result leaves out 2 of 40 items: they failed.';
    expect(screen.getByTestId('run-result-missing')).toHaveTextContent(note);
    expect(screen.getByTestId('download-menu').textContent).toContain(`> ${note}`);
  });

  it('says how many items were over the limit', () => {
    const show = leftOut =>
      render(<RunResult entries={runResultsOf(V2_RUN)} fileBase="wf-1" leftOut={leftOut} />);
    const { unmount } = show({ failed: 0, overLimit: 5, total: 40 });
    expect(screen.getByTestId('run-result-missing')).toHaveTextContent(
      'This result leaves out 5 of 40 items: the workflow stops at its limit.'
    );
    unmount();
    show(null);
    expect(screen.queryByTestId('run-result-missing')).not.toBeInTheDocument();
  });

  it('is partly done when the server says that items were left out', () => {
    const leftOut = { failed: 0, overLimit: 5, total: 40 };
    expect(workflowRunState({ status: 'completed', leftOut })).toBe('partial');
    expect(workflowRunState({ status: 'completed', leftOut: null })).toBe('done');
    // Only a finished run: what a running or failed run left out is no end.
    expect(workflowRunState({ status: 'running', leftOut })).toBe('running');
    expect(workflowRunState({ status: 'failed', leftOut })).toBe('failed');
  });

  it('renders a Markdown result without the script or handlers a model may have written', () => {
    const entries = runResultsOf({
      engine: 'v2',
      results: {
        report:
          '# Report\n\n<img src="x" onerror="window.__pwned = 1">\n\n<script>window.__pwned = 2</script>\n\n**Done**'
      }
    });
    const { container } = render(<RunResult entries={entries} fileBase="wf-1" />);
    expect(screen.getByText('Done')).toBeInTheDocument();
    expect(container.querySelector('script')).toBeNull();
    expect(container.querySelector('[onerror]')).toBeNull();
  });

  it('shows files alone when the run wrote no main text', () => {
    const entries = runResultsOf({ engine: 'v2', results: { notes: V2_RUN.results.notes } });
    render(<RunResult entries={entries} fileBase="wf-1" />);
    expect(screen.getByRole('heading', { name: 'Result' })).toBeInTheDocument();
    expect(screen.getByText('Files from this run')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Copy' })).not.toBeInTheDocument();
  });

  it('shows a run whose results are only data, open, with Copy and Download', () => {
    const entries = runResultsOf({
      engine: 'v2',
      results: { counts: { rivers: 3, lakes: 2 } }
    });
    render(<RunResult entries={entries} fileBase="wf-1" />);
    expect(screen.getByTestId('run-result')).toBeInTheDocument();
    expect(screen.getByTestId('run-result-data')).toHaveAttribute('open');
    expect(screen.getByTestId('run-result-data')).toHaveTextContent('"rivers": 3');
    expect(screen.getByTestId('download-menu')).toHaveTextContent('```json');
    expect(screen.getByRole('button', { name: 'Copy' })).toBeInTheDocument();
    expect(screen.getByTestId('download-menu')).toHaveAttribute('data-name', 'wf-1-result');
  });

  it('keeps data next to a text for the technical view only', () => {
    const entries = runResultsOf({
      engine: 'v2',
      results: { report: 'Done', counts: { rivers: 3 } }
    });
    const { rerender } = render(<RunResult entries={entries} fileBase="wf-1" />);
    expect(screen.queryByTestId('run-result-data')).not.toBeInTheDocument();
    rerender(<RunResult entries={entries} fileBase="wf-1" showTechnical />);
    expect(screen.getByTestId('run-result-data')).not.toHaveAttribute('open');
  });

  it('is in German', async () => {
    await mockI18n.changeLanguage('de');
    render(<RunResult entries={runResultsOf(V2_RUN)} fileBase="wf-1" onAsk={() => {}} />);
    expect(screen.getByRole('button', { name: 'Fragen zu diesem Ergebnis' })).toBeInTheDocument();
  });
});

describe('the steps of a finished run', () => {
  const PLAN = {
    definitionHash: 'sha256:0123456789abcdef',
    status: 'completed',
    steps: [
      { id: 'start', title: 'Start', status: 'completed' },
      {
        id: 'each',
        title: 'For each topic',
        status: 'completed',
        progress: { total: 40, done: 38, failed: 2 }
      }
    ]
  };

  it('counts the steps done and the items that failed', () => {
    expect(planSummaryOf(PLAN)).toEqual({ stepsDone: 2, itemsFailed: 2 });
  });

  it('folds to one line that a person opens', async () => {
    apiClient.get.mockResolvedValue({ data: PLAN });
    const onPlan = jest.fn();
    render(<RunPlan runId="wf-exec-1" folded onPlan={onPlan} />);
    expect(await screen.findByTestId('run-plan-summary')).toHaveTextContent(
      '2 of 2 steps done · 2 items failed'
    );
    expect(onPlan).toHaveBeenCalledWith(PLAN);
    const toggle = screen.getByRole('button', { name: 'Steps' });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(screen.getByText('Start').closest('ol')).not.toBeVisible();
    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
  });
});
