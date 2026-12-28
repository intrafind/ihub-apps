// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { act, render, screen, within, fireEvent } from '@testing-library/react';
import '@testing-library/jest-dom';
import i18next from 'i18next';
import en from '../../../shared/i18n/en.json';
import de from '../../../shared/i18n/de.json';
import RunPlan from '../../../client/src/features/workflows/components/RunPlan';
import ForEachRunRow from '../../../client/src/features/workflows/components/ForEachRunRow';
import WorkflowOutline from '../../../client/src/features/workflows/components/WorkflowOutline';
import WorkflowStepIndicator from '../../../client/src/features/chat/components/WorkflowStepIndicator';
import {
  STEP_KINDS,
  kindKeyOf,
  stepOptionsOf
} from '../../../client/src/features/workflows/steps/stepLabels';
import { apiClient } from '../../../client/src/api/client';

/**
 * The run view of the new workflow steps: the outline of a workflow before
 * it runs, the progress row and failed-items list of a For each, and the
 * chat's step list that shows what the server marks visible. Texts come from
 * the real locale files, in English and German.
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

jest.mock('react-router-dom', () => ({
  Link: ({ children, to }) => <a href={to}>{children}</a>
}));

/** Start, Find documents, a For each with one Extract, then a report. */
const WORKFLOW = {
  id: 'claims',
  schemaVersion: 2,
  steps: [
    {
      id: 'start',
      kind: 'start',
      inputs: { topic: { type: 'text', label: { en: 'Topic', de: 'Thema' } } }
    },
    {
      id: 'find',
      kind: 'find-documents',
      source: 'ifinder',
      queries: [{ ref: 'input.topic' }],
      limit: 240
    },
    {
      id: 'each',
      kind: 'for-each',
      title: { en: 'Read every document', de: 'Jedes Dokument lesen' },
      items: 'steps.find.output.documents',
      parallel: 4,
      onItemError: 'skip'
    },
    {
      id: 'extract',
      kind: 'extract',
      parent: 'each',
      title: { en: 'Find the claims', de: 'Aussagen finden' },
      documents: 'item',
      instructions: 'x',
      schema: {}
    },
    { id: 'report', kind: 'write-result', name: 'report.md', template: 'x', format: 'markdown' }
  ]
};

/** The plan of a For each over 240 documents, 180 done, 3 failed. */
const PLAN = {
  runId: 'wf-exec-1',
  status: 'running',
  definitionHash: 'sha256:0123456789abcdef',
  steps: [
    { id: 'start', kind: 'start', title: 'Start', status: 'completed', chatVisible: false },
    { id: 'find', kind: 'find-documents', title: 'Find documents', status: 'completed' },
    {
      id: 'each',
      kind: 'for-each',
      title: 'Read every document',
      status: 'running',
      progress: { total: 240, done: 180, failed: 3, running: 4, waiting: 0, skipped: 0 },
      failedItems: [
        {
          number: 17,
          label: 'Statement of the city',
          step: 'extract',
          stepTitle: 'Find the claims',
          code: 'STEP_FAILED',
          message: 'The model did not answer'
        },
        { number: 52, label: null, step: 'extract', stepTitle: 'Find the claims' },
        { number: 99, label: 'Annex B', step: 'extract', stepTitle: 'Find the claims' }
      ],
      failedItemsMore: 0
    },
    { id: 'extract', kind: 'extract', title: 'Find the claims', status: 'running', parent: 'each' },
    { id: 'report', kind: 'write-result', title: 'Write result', status: 'pending' }
  ]
};

/** Every key under a dotted path of a locale file, flattened. */
function keysOf(object, prefix = '') {
  return Object.entries(object).flatMap(([key, value]) =>
    value && typeof value === 'object' ? keysOf(value, `${prefix}${key}.`) : [`${prefix}${key}`]
  );
}

beforeAll(async () => {
  await mockI18n.init({
    lng: 'en',
    resources: { en: { translation: en }, de: { translation: de } },
    interpolation: { escapeValue: false }
  });
});

beforeEach(async () => {
  await mockI18n.changeLanguage('en');
  apiClient.get.mockReset();
  apiClient.get.mockResolvedValue({ data: PLAN });
});

describe('the progress row of a For each', () => {
  it('shows one row for 240 documents and lists the failed ones', () => {
    render(<ForEachRunRow step={PLAN.steps[2]} />);
    const bar = screen.getByRole('progressbar', { name: 'Items of Read every document' });
    expect(bar).toHaveAttribute('aria-valuenow', '180');
    expect(bar).toHaveAttribute('aria-valuemax', '240');
    expect(screen.getByText('180 of 240 done · 3 failed · 4 running')).toBeInTheDocument();
    // One row per failed item, never one per document.
    fireEvent.click(screen.getByText('Show the failed items (3)'));
    const items = screen.getAllByRole('listitem');
    expect(items).toHaveLength(3);
    expect(items[0]).toHaveTextContent('Item 17: Statement of the city');
    expect(items[0]).toHaveTextContent('at “Find the claims”');
    expect(items[0]).toHaveTextContent('The model did not answer');
    expect(items[1]).toHaveTextContent('Item 52');
  });

  it('counts the items left out by the limit and the rest of the failed ones', () => {
    render(
      <ForEachRunRow
        step={{
          ...PLAN.steps[2],
          progress: { total: 100, done: 100, failed: 101, skipped: 20 },
          failedItemsMore: 1
        }}
      />
    );
    expect(screen.getByText(/20 left out by the limit/)).toBeInTheDocument();
    expect(screen.getByText('and 1 more')).toBeInTheDocument();
  });

  it('says the round of a For each that repeats one item', () => {
    render(
      <ForEachRunRow
        step={{
          ...PLAN.steps[2],
          failedItems: [],
          progress: { total: 1, done: 0, failed: 0, running: 1, round: 3, maxRounds: 6 }
        }}
      />
    );
    expect(screen.getByText('Round 3 of at most 6 · 1 running')).toBeInTheDocument();
  });

  it('says it in German', async () => {
    await mockI18n.changeLanguage('de');
    render(<ForEachRunRow step={PLAN.steps[2]} />);
    expect(
      screen.getByText('180 von 240 erledigt · 3 fehlgeschlagen · 4 laufen')
    ).toBeInTheDocument();
    expect(screen.getByText('Fehlgeschlagene Elemente anzeigen (3)')).toBeInTheDocument();
  });

  it('shows nothing before the For each listed its items', () => {
    const { container } = render(<ForEachRunRow step={{ id: 'each', title: 'x' }} />);
    expect(container).toBeEmptyDOMElement();
  });
});

describe('the steps of a run', () => {
  it('puts the progress row under its For each and names the kind of each step', async () => {
    render(<RunPlan runId="wf-exec-1" />);
    const row = (await screen.findByText('Read every document')).closest('li');
    expect(within(row).getByRole('progressbar')).toBeInTheDocument();
    expect(within(row).getByText('For each')).toBeInTheDocument();
    expect(within(row).getByText('Find the claims')).toBeInTheDocument();
    // A step titled like its kind shows the title once.
    expect(screen.getAllByText('Find documents')).toHaveLength(1);
  });

  it('reads the plan again while the run runs', async () => {
    jest.useFakeTimers();
    try {
      render(<RunPlan runId="wf-exec-1" />);
      await screen.findByText('Read every document');
      expect(apiClient.get).toHaveBeenCalledTimes(1);
      await act(async () => {
        await jest.advanceTimersByTimeAsync(4000);
      });
      expect(apiClient.get).toHaveBeenCalledTimes(2);
    } finally {
      jest.useRealTimers();
    }
  });
});

describe('the outline of a workflow', () => {
  it('lists the steps in order with their kind and options, the body under its For each', () => {
    render(<WorkflowOutline workflow={WORKFLOW} />);
    const outline = screen.getByTestId('workflow-outline');
    const each = within(outline).getByTestId('outline-step-each');
    expect(each).toHaveTextContent('3.');
    expect(each).toHaveTextContent('Read every document');
    expect(each).toHaveTextContent('For each');
    expect(each).toHaveTextContent('Goes throughFind documents → documents');
    expect(each).toHaveTextContent('At the same time4');
    expect(each).toHaveTextContent('If one failsNote it and go on');
    expect(within(each).getByTestId('outline-step-extract')).toHaveTextContent('ReadsThe item');
    expect(within(outline).getByTestId('outline-step-start')).toHaveTextContent('Asks forTopic');
    expect(within(outline).getByTestId('outline-step-find')).toHaveTextContent(
      'Searches forInput “topic”'
    );
  });

  it('says it in German', async () => {
    await mockI18n.changeLanguage('de');
    render(<WorkflowOutline workflow={WORKFLOW} />);
    const each = screen.getByTestId('outline-step-each');
    expect(each).toHaveTextContent('Jedes Dokument lesen');
    expect(each).toHaveTextContent('Für jedes Element');
    expect(each).toHaveTextContent('Wenn eines fehlschlägtVermerken und weitermachen');
  });

  it('shows nothing for a workflow without steps', () => {
    const { container } = render(<WorkflowOutline workflow={{ nodes: [] }} />);
    expect(container).toBeEmptyDOMElement();
  });
});

describe('the words of the ten steps', () => {
  it('every kind has a name in English and German', () => {
    expect(STEP_KINDS).toHaveLength(10);
    for (const kind of STEP_KINDS) {
      expect(en.workflows.steps.kinds[kindKeyOf(kind)]).toEqual(expect.any(String));
      expect(de.workflows.steps.kinds[kindKeyOf(kind)]).toEqual(expect.any(String));
    }
  });

  it('every label, option and value exists in English and German', () => {
    const enKeys = keysOf(en.workflows.steps).sort();
    expect(keysOf(de.workflows.steps).sort()).toEqual(enKeys);
    expect(keysOf(de.workflows.forEachRun).sort()).toEqual(keysOf(en.workflows.forEachRun).sort());
    expect(keysOf(de.workflows.outline).sort()).toEqual(keysOf(en.workflows.outline).sort());
  });

  it('every option an outline names has a key', () => {
    const t = mockI18n.t.bind(mockI18n);
    const byId = new Map(WORKFLOW.steps.map(step => [step.id, step]));
    const samples = [
      ...WORKFLOW.steps,
      {
        id: 'a',
        kind: 'agent-step',
        tools: ['lookup'],
        outputSchema: {},
        freshContext: true,
        model: 'm'
      },
      {
        id: 'c',
        kind: 'check',
        target: 'steps.a',
        criteria: ['clear', { id: 'x', text: 'short' }],
        rounds: 2
      },
      {
        id: 'q',
        kind: 'ask-person',
        question: 'Go?',
        answer: 'choice',
        options: [{ value: 'y', label: 'Yes' }]
      },
      { id: 'b', kind: 'branch', when: {}, ifTrue: ['a'], ifFalse: ['c'] },
      { id: 'act', kind: 'action', action: 'memory.read-section', onError: 'empty' },
      {
        id: 'r',
        kind: 'for-each',
        items: 'item',
        retries: 2,
        collect: 'steps.a',
        repeat: { maxRounds: 3 },
        limit: 5
      },
      {
        id: 'f',
        kind: 'find-documents',
        source: 'x',
        queries: ['q'],
        content: 'full',
        refine: { maxRounds: 2 }
      }
    ];
    for (const step of samples) {
      for (const option of stepOptionsOf(t, step, byId, 'en')) {
        expect(en.workflows.steps.options[option.key]).toBe(option.label);
        expect(de.workflows.steps.options[option.key]).toEqual(expect.any(String));
      }
    }
  });
});

describe('the workflow steps of a chat answer', () => {
  it('shows what the server marks visible and nothing because of a node type', () => {
    render(
      <WorkflowStepIndicator
        loading={false}
        result={{ status: 'completed', workflowName: 'Claims' }}
        steps={[
          { nodeName: 'Starting', nodeType: 'start', status: 'completed', chatVisible: false },
          { nodeName: 'Find documents', nodeType: 'find-documents', status: 'completed' },
          { nodeName: 'Begin', nodeType: 'start', status: 'completed', chatVisible: true },
          { nodeName: 'Quiet', nodeType: 'agent', status: 'completed', chatVisible: false }
        ]}
      />
    );
    fireEvent.click(screen.getByRole('button'));
    expect(screen.getByText('Find documents')).toBeInTheDocument();
    expect(screen.getByText('Begin')).toBeInTheDocument();
    expect(screen.queryByText('Starting')).not.toBeInTheDocument();
    expect(screen.queryByText('Quiet')).not.toBeInTheDocument();
    expect(screen.getByText('Generated via')).toBeInTheDocument();
  });

  it('counts the steps while running, in German too', async () => {
    await mockI18n.changeLanguage('de');
    render(
      <WorkflowStepIndicator
        loading
        steps={[
          { nodeName: 'Dokumente finden', status: 'completed' },
          { nodeName: 'Jedes Dokument lesen: 3 von 240 erledigt', status: 'running' }
        ]}
      />
    );
    expect(screen.getByText('2 Schritte')).toBeInTheDocument();
  });
});
