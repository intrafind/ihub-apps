// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { render, screen, within } from '@testing-library/react';
import '@testing-library/jest-dom';
import i18next from 'i18next';
import en from '../../../shared/i18n/en.json';
import de from '../../../shared/i18n/de.json';
import RunPlan from '../../../client/src/features/workflows/components/RunPlan';
import { apiClient } from '../../../client/src/api/client';

/**
 * The steps of a version 2 workflow run (`GET /api/runs/{runId}/plan`), in
 * English and German from the real locale files. A write step the server
 * stopped in reads "Outcome unknown": the run needs attention, and the card
 * above the steps asks what happens next.
 */

const mockI18n = i18next.createInstance();
jest.mock('react-i18next', () => ({
  useTranslation: () => ({ t: mockI18n.t.bind(mockI18n), i18n: mockI18n })
}));

jest.mock('../../../client/src/shared/components/Icon', () => ({
  __esModule: true,
  default: ({ name }) => <span data-testid={`icon-${name}`} />
}));

jest.mock('../../../client/src/api/client', () => ({
  apiClient: { get: jest.fn() }
}));

const PLAN = {
  runId: 'wf-exec-1',
  definitionHash: 'sha256:0123456789abcdef',
  steps: [
    { id: 'start', title: 'Start', status: 'completed' },
    { id: 'report', title: 'Write the report', status: 'unknown' }
  ]
};

beforeAll(async () => {
  await mockI18n.init({
    lng: 'en',
    resources: { en: { translation: en }, de: { translation: de } },
    interpolation: { escapeValue: false }
  });
});

beforeEach(() => {
  apiClient.get.mockResolvedValue({ data: PLAN });
});

const rowOf = title => screen.getByText(title).closest('li');

describe('the steps of a workflow run', () => {
  it('says what the run and each step used, and nothing where nothing was used', async () => {
    const usage = { inputTokens: 1200, outputTokens: 34, toolCalls: 1 };
    const steps = [
      { id: 'start', title: 'Start', status: 'completed' },
      { id: 'write', title: 'Write', status: 'completed', usage: { ...usage, toolCalls: 0 } }
    ];
    apiClient.get.mockResolvedValue({ data: { ...PLAN, steps, usage } });
    render(<RunPlan runId="wf-exec-1" />);
    const total = await screen.findByTestId('run-plan-usage');
    expect(total).toHaveTextContent('1,234 tokens · 1 tool call');
    expect(total).toHaveAttribute('title', 'Tokens: 1,200 input, 34 output');
    expect(screen.getByTestId('step-usage-write')).toHaveTextContent(/^1,234 tokens$/);
    expect(screen.queryByTestId('step-usage-start')).not.toBeInTheDocument();
  });

  it('shows the text of a running step below it', async () => {
    const steps = [{ id: 'find', title: 'Find', status: 'running', note: 'Takes a while.' }];
    apiClient.get.mockResolvedValue({ data: { ...PLAN, steps } });
    render(<RunPlan runId="wf-exec-1" />);
    expect(await screen.findByTestId('run-plan-note')).toHaveTextContent('Takes a while.');
  });

  it('says that the outcome of a write step the server stopped in is unknown', async () => {
    await mockI18n.changeLanguage('en');
    render(<RunPlan runId="wf-exec-1" />);
    expect(await screen.findByText('Write the report')).toBeInTheDocument();
    expect(within(rowOf('Write the report')).getByText('Outcome unknown')).toBeInTheDocument();
    expect(within(rowOf('Start')).getByText('Done')).toBeInTheDocument();
    expect(
      within(rowOf('Write the report')).getByTestId('icon-exclamation-triangle')
    ).toBeInTheDocument();
    expect(screen.getByText('Version 0123456789ab')).toBeInTheDocument();
  });

  it('shows a For each that left items out as partly done, with a bar that is not full', async () => {
    await mockI18n.changeLanguage('en');
    const progress = { total: 4, done: 4, failed: 1, running: 0, waiting: 0, skipped: 4 };
    const steps = [
      { id: 'each', title: 'Every document', status: 'completed', partial: true, progress },
      { id: 'ask', title: 'Ask', status: 'waiting' }
    ];
    apiClient.get.mockResolvedValue({ data: { ...PLAN, steps } });
    render(<RunPlan runId="wf-exec-1" />);
    expect(await screen.findByText('Partly done')).toBeInTheDocument();
    expect(screen.queryByText('Done')).not.toBeInTheDocument();
    const bar = screen.getByRole('progressbar');
    expect(bar).toHaveAttribute('aria-valuemax', '8');
    expect([...bar.children].map(part => part.style.width)).toEqual(['37.5%', '12.5%']);
    // The badge of the run and of a step: the same words in the same colour.
    const badge = within(rowOf('Ask')).getByTestId('run-state-badge');
    expect(badge).toHaveTextContent('Waiting for an answer');
    expect(badge).toHaveAttribute('data-state', 'waiting');
  });

  it('says so in German', async () => {
    await mockI18n.changeLanguage('de');
    render(<RunPlan runId="wf-exec-1" />);
    expect(await screen.findByText('Ergebnis unbekannt')).toBeInTheDocument();
  });

  it('shows what a running step does, and one line for a finished one', async () => {
    await mockI18n.changeLanguage('en');
    const search = id => ({
      id,
      kind: 'tool',
      label: 'List tickets',
      toolId: 'crm__list',
      status: 'completed'
    });
    apiClient.get.mockResolvedValue({
      data: {
        ...PLAN,
        status: 'running',
        steps: [
          {
            id: 'read',
            title: 'Read',
            status: 'completed',
            activity: { items: [search('a')], moreRuns: 4 }
          },
          {
            id: 'write',
            title: 'Write',
            status: 'running',
            activity: { items: [search('b')], more: 3, waitingMs: 65_000 }
          },
          { id: 'send', title: 'Send', status: 'pending' }
        ]
      }
    });
    render(<RunPlan runId="wf-exec-1" />);
    const done = await screen.findByTestId('step-activity-read');
    expect(within(done).getByRole('button')).toHaveAttribute('aria-expanded', 'false');
    // Earlier items of a For each were not read: how many rows they had is unknown.
    expect(done).toHaveTextContent('Only the newest items are shown');
    const active = screen.getByTestId('step-activity-write');
    expect(within(active).getByRole('button')).toHaveAttribute('aria-expanded', 'true');
    expect(active).toHaveTextContent('Waiting for the model');
    expect(active).toHaveTextContent('1:05');
    expect(active).toHaveTextContent('3 more came before');
    expect(active).not.toHaveTextContent('Only the newest items');
    expect(screen.queryByTestId('step-activity-send')).toBeNull();
  });
});
