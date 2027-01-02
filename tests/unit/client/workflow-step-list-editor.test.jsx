// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useState } from 'react';
import { render, screen, within, fireEvent } from '@testing-library/react';
import '@testing-library/jest-dom';
import i18next from 'i18next';
import en from '../../../shared/i18n/en.json';
import de from '../../../shared/i18n/de.json';
import AnnouncerProvider from '../../../client/src/shared/announce/AnnouncerProvider';
import StepListEditor from '../../../client/src/features/workflows/editor/steps/StepListEditor';
import {
  ADDABLE_KINDS,
  BODY_KINDS,
  addStep,
  chainAfter,
  createStepWorkflowStarter,
  duplicateStep,
  missingFieldsOf,
  moveStep,
  normalizeStepWorkflow,
  orderSteps,
  referencesFor,
  removeStep,
  stepIdOfPointer
} from '../../../client/src/features/workflows/editor/steps/stepListModel';
import {
  STEP_KINDS,
  kindKeyOf,
  referenceLabel
} from '../../../client/src/features/workflows/steps/stepLabels';
import StepForm from '../../../client/src/features/workflows/editor/steps/StepForm';
import {
  freeName,
  withLocalText
} from '../../../client/src/features/workflows/editor/steps/stepText';

/**
 * The step list editor of a version 2 workflow: the list model (order, the
 * chained `after`, moves, removal, copies, what a step can use) and the
 * editor, used by keyboard alone. Texts come from the real locale files.
 */

const mockI18n = i18next.createInstance();
jest.mock('react-i18next', () => ({
  useTranslation: () => ({ t: mockI18n.t.bind(mockI18n), i18n: mockI18n })
}));

beforeAll(async () => {
  await mockI18n.init({
    lng: 'en',
    fallbackLng: 'en',
    resources: { en: { translation: en }, de: { translation: de } },
    interpolation: { escapeValue: false }
  });
});

afterEach(async () => {
  await mockI18n.changeLanguage('en');
});

/** Find documents, For each document Extract data, Write result. */
function threeSteps() {
  return normalizeStepWorkflow({
    ...createStepWorkflowStarter({ id: 'report' }),
    steps: [
      { id: 'start', kind: 'start', inputs: { topic: { type: 'text' } } },
      { id: 'find', kind: 'find-documents', source: 'ifinder', queries: [{ ref: 'input.topic' }] },
      { id: 'each', kind: 'for-each', items: 'steps.find.output.documents' },
      {
        id: 'extract',
        kind: 'extract',
        parent: 'each',
        documents: 'item',
        instructions: 'Summarise',
        schema: { type: 'object' }
      },
      {
        id: 'report',
        kind: 'write-result',
        name: 'report.md',
        template: '{{items}}',
        variables: { items: 'steps.each.output.items' }
      }
    ]
  });
}

describe('the step list model', () => {
  it('offers exactly the ten steps: nine to add, a For each not inside a For each', () => {
    expect(['start', ...ADDABLE_KINDS]).toEqual([...STEP_KINDS]);
    expect(STEP_KINDS).toHaveLength(10);
    expect(BODY_KINDS).not.toContain('for-each');
    expect(addStep(threeSteps(), 'for-each', 'each').error.key).toBe('kindNotHere');
    expect(addStep(threeSteps(), 'prompt').error.key).toBe('kindNotHere');
  });

  it('puts the steps in list order and each body right after its For each', () => {
    const shuffled = [
      {
        id: 'report',
        kind: 'write-result',
        name: 'r',
        template: 't',
        variables: { x: 'steps.each.output.items' }
      },
      {
        id: 'extract',
        kind: 'extract',
        parent: 'each',
        documents: 'item',
        instructions: 'i',
        schema: {}
      },
      { id: 'each', kind: 'for-each', items: 'steps.find.output.documents' },
      { id: 'find', kind: 'find-documents', source: 's', queries: ['q'] },
      { id: 'start', kind: 'start' }
    ];
    expect(orderSteps(shuffled).map(step => step.id)).toEqual([
      'start',
      'find',
      'each',
      'extract',
      'report'
    ]);
  });

  it('writes `after` so each step waits for the step above it, unless it reads it', () => {
    const steps = chainAfter([
      { id: 'start', kind: 'start' },
      { id: 'a', kind: 'agent-step', instructions: 'one', after: ['start'] },
      { id: 'b', kind: 'agent-step', instructions: 'two' },
      {
        id: 'c',
        kind: 'agent-step',
        instructions: 'three',
        variables: { x: { ref: 'steps.b.output.text' } }
      }
    ]);
    expect(steps.map(step => step.after)).toEqual([undefined, undefined, ['a'], undefined]);
  });

  it('adds a step at the end of its list, a body step inside its For each', () => {
    const { workflow, id } = addStep(threeSteps(), 'agent-step', 'each');
    expect(id).toBe('agent_step');
    expect(workflow.steps.map(step => step.id)).toEqual([
      'start',
      'find',
      'each',
      'extract',
      'agent_step',
      'report'
    ]);
    expect(workflow.steps[4]).toMatchObject({ parent: 'each', after: ['extract'] });
  });

  it('refuses to move a step above a step whose result it uses', () => {
    const result = moveStep(threeSteps(), 'each', -1);
    expect(result.error).toMatchObject({
      key: 'moveUses',
      params: { step: 'each', other: 'find' }
    });
    // The same pair the other way round: Find documents cannot go below its reader.
    expect(moveStep(threeSteps(), 'find', 1).error.key).toBe('moveUses');
  });

  it('moves a step with no ties and rewrites the order', () => {
    const base = addStep(threeSteps(), 'ask-person').workflow;
    const moved = moveStep(base, 'ask_person', -1).workflow;
    expect(moved.steps.map(step => step.id)).toEqual([
      'start',
      'find',
      'each',
      'extract',
      'ask_person',
      'report'
    ]);
    expect(moved.steps.find(step => step.id === 'ask_person').after).toEqual(['each']);
    expect(moved.steps.find(step => step.id === 'report').after).toEqual(['ask_person']);
  });

  it('moves a For each together with its body', () => {
    const base = addStep(threeSteps(), 'ask-person').workflow;
    const up = moveStep(moveStep(base, 'ask_person', -1).workflow, 'ask_person', -1).workflow;
    expect(up.steps.map(step => step.id)).toEqual([
      'start',
      'find',
      'ask_person',
      'each',
      'extract',
      'report'
    ]);
  });

  it('refuses to remove a step another step uses, and removes a For each with its body', () => {
    expect(removeStep(threeSteps(), 'find').error).toMatchObject({
      key: 'removeUsed',
      params: { step: 'find', other: 'each' }
    });
    const withoutReport = removeStep(threeSteps(), 'report').workflow;
    expect(withoutReport.results).toBeUndefined();
    const gone = removeStep(withoutReport, 'each').workflow;
    expect(gone.steps.map(step => step.id)).toEqual(['start', 'find']);
  });

  it('binds every top-level Write result to a result of the workflow', () => {
    expect(threeSteps().results).toEqual({ report: 'steps.report.output.artifact' });
  });

  it('copies a For each with its body, the copies reading each other', () => {
    const { workflow, id } = duplicateStep(threeSteps(), 'each');
    expect(id).toBe('for_each');
    const copy = workflow.steps.filter(step => step.parent === 'for_each');
    expect(copy).toEqual([expect.objectContaining({ id: 'extract_2', documents: 'item' })]);
    expect(workflow.steps.map(step => step.id)).toEqual([
      'start',
      'find',
      'each',
      'extract',
      'for_each',
      'extract_2',
      'report'
    ]);
  });

  it('copies a Branch without the steps its original routes', () => {
    const base = threeSteps();
    const withBranch = {
      ...base,
      steps: [
        ...base.steps.slice(0, 2),
        {
          id: 'route',
          kind: 'branch',
          when: { exists: { ref: 'steps.find.output.documents' } },
          ifTrue: ['each'],
          ifFalse: ['report']
        },
        ...base.steps.slice(2)
      ]
    };
    const { workflow, id } = duplicateStep(withBranch, 'route');
    const copy = workflow.steps.find(step => step.id === id);
    expect(copy.ifTrue).toEqual([]);
    expect(copy.ifFalse).toBeUndefined();
  });

  it('writes a cleared language out of a title, and finds a free default name', () => {
    expect(withLocalText({ en: 'Read', de: 'Lesen' }, '', 'de')).toEqual({ en: 'Read' });
    expect(withLocalText({ de: 'Lesen' }, '', 'de')).toBeUndefined();
    expect(freeName('input', ['input2', 'input3'])).toBe('input1');
    expect(freeName('input', ['input1', 'input2'])).toBe('input3');
  });

  it('names a part of the chat in words, in English and German', async () => {
    const t = mockI18n.getFixedT('en');
    expect(referenceLabel(t, 'chat.messages', new Map(), 'en')).toBe('The chat → Messages');
    expect(referenceLabel(t, 'chat.artifacts.0.text', new Map(), 'en')).toBe(
      'The chat → Files → 0.text'
    );
    const tDe = mockI18n.getFixedT('de');
    expect(referenceLabel(tDe, 'chat.sources', new Map(), 'de')).toBe('Der Chat → Quellen');
  });

  it('offers a step the inputs, the results above it, in a body the item, and the chat', () => {
    const chat = ['chat.messages', 'chat.sources', 'chat.artifacts'];
    const top = referencesFor(threeSteps(), 'report').map(entry => entry.ref);
    expect(top).toEqual([
      'input.topic',
      'steps.find.output.documents',
      'steps.each.output.items',
      ...chat
    ]);
    const body = referencesFor(threeSteps(), 'extract').map(entry => entry.ref);
    expect(body).toEqual(['input.topic', 'steps.find.output.documents', 'item', ...chat]);
  });

  it('names what a step still needs, and the step a server error points at', () => {
    expect(
      missingFieldsOf({ kind: 'extract', documents: '', instructions: 'x', schema: {} })
    ).toEqual(['documents', 'schema']);
    // A Find documents step in a picked search needs no words of its own
    expect(missingFieldsOf({ kind: 'find-documents', source: 'ifinder', queries: [''] })).toEqual([
      'queries'
    ]);
    expect(
      missingFieldsOf({ kind: 'find-documents', source: 'ifinder', search: { ref: 'input.scope' } })
    ).toEqual([]);
    // In a project it needs the project; without words it goes through every document.
    expect(missingFieldsOf({ kind: 'find-documents', source: 'project' })).toEqual(['project']);
    expect(
      missingFieldsOf({ kind: 'find-documents', source: 'project', project: { ref: 'input.p' } })
    ).toEqual([]);
    expect(stepIdOfPointer('/steps/2/items', threeSteps().steps)).toBe('each');
    expect(stepIdOfPointer('/results/report', threeSteps().steps)).toBeNull();
  });

  it('has a description for every kind it offers, in en and de', () => {
    for (const kind of ADDABLE_KINDS) {
      expect(en.workflows.stepEditor.kindHelp[kindKeyOf(kind)]).toBeTruthy();
      expect(de.workflows.stepEditor.kindHelp[kindKeyOf(kind)]).toBeTruthy();
    }
  });
});

/** The editor with its workflow in state, as the page holds it. */
function Harness({ initial, onChange = () => {}, approverGroups = null }) {
  const [workflow, setWorkflow] = useState(initial);
  return (
    <AnnouncerProvider>
      <StepListEditor
        workflow={workflow}
        approverGroups={approverGroups}
        onChange={next => {
          setWorkflow(next);
          onChange(next);
        }}
      />
    </AnnouncerProvider>
  );
}

describe('the step list editor', () => {
  it('builds Find documents, a For each with Extract data inside, and Write result', () => {
    let latest;
    render(
      <Harness
        initial={normalizeStepWorkflow(createStepWorkflowStarter({ id: 'built' }))}
        onChange={next => {
          latest = next;
        }}
      />
    );
    const addTop = kind => {
      fireEvent.click(screen.getByRole('button', { name: 'Add step' }));
      fireEvent.click(screen.getByRole('button', { name: new RegExp(`^${kind}`) }));
    };
    addTop('Find documents');
    addTop('For each');
    fireEvent.click(screen.getByRole('button', { name: 'Add a step inside “For each”' }));
    fireEvent.click(screen.getByRole('button', { name: /^Extract data/ }));
    addTop('Write result');

    expect(latest.steps.map(step => [step.id, step.kind, step.parent])).toEqual([
      ['start', 'start', undefined],
      ['find_documents', 'find-documents', undefined],
      ['for_each', 'for-each', undefined],
      ['extract', 'extract', 'for_each'],
      ['write_result', 'write-result', undefined]
    ]);
    const body = within(screen.getByTestId('step-body-for_each'));
    expect(body.getByRole('button', { name: 'Step 3.1: Extract data' })).toBeInTheDocument();
  });

  it('picks what a step reads from a list, never a typed reference', () => {
    let latest;
    render(<Harness initial={threeSteps()} onChange={next => (latest = next)} />);
    fireEvent.click(screen.getByRole('button', { name: 'Step 3: For each' }));
    const picker = screen.getByRole('combobox', { name: /Go through/ });
    expect(
      within(picker).getByRole('option', { name: 'Find documents: documents' })
    ).toBeInTheDocument();
    fireEvent.change(picker, { target: { value: '' } });
    expect(latest.steps.find(step => step.id === 'each').items).toBeUndefined();
    expect(screen.getByTestId('step-row-each')).toHaveTextContent('Still needs: list');
  });

  it('says why a move is refused and keeps the order', () => {
    render(<Harness initial={threeSteps()} />);
    fireEvent.click(
      within(screen.getByRole('group', { name: 'Actions for “For each”' })).getByRole('button', {
        name: 'Move up'
      })
    );
    expect(screen.getByTestId('step-list-refusal')).toHaveTextContent(
      '“For each” uses the result of “Find documents” and must stay below it'
    );
  });

  it('moves a step and announces its new position', async () => {
    const initial = addStep(threeSteps(), 'ask-person').workflow;
    render(<Harness initial={initial} />);
    const button = within(
      screen.getByRole('group', { name: 'Actions for “Ask a person”' })
    ).getByRole('button', {
      name: 'Move up'
    });
    button.focus();
    fireEvent.click(button);
    expect(await screen.findByTestId('announcer')).toHaveTextContent(
      'Moved “Ask a person” to position 4'
    );
    expect(
      within(screen.getByTestId('step-list'))
        .getAllByRole('button', { name: /^Step [\d.]+:/ })
        .map(entry => entry.textContent)
    ).toEqual([
      'Step 1: Start',
      'Step 2: Find documents',
      'Step 3: For each',
      'Step 3.1: Extract data',
      'Step 4: Ask a person',
      'Step 5: Write result'
    ]);
  });

  it('keeps a fixed value of a row it does not change', () => {
    let latest;
    const initial = addStep(threeSteps(), 'action').workflow;
    const action = initial.steps.find(step => step.kind === 'action');
    const workflow = {
      ...initial,
      steps: initial.steps.map(step =>
        step.id === action.id
          ? { ...step, action: 'jira.create-issue', with: { project: 'HR', priority: 2 } }
          : step
      )
    };
    render(<Harness initial={workflow} onChange={next => (latest = next)} />);
    fireEvent.click(screen.getByRole('button', { name: /^Step \d+: Action/ }));
    fireEvent.change(screen.getByRole('textbox', { name: 'Value 1' }), {
      target: { value: 'IT' }
    });
    expect(latest.steps.find(step => step.id === action.id).with).toEqual({
      project: 'IT',
      priority: 2
    });
  });

  it('does not merge two inputs when one is renamed to the other', () => {
    let latest;
    const workflow = {
      ...threeSteps(),
      steps: threeSteps().steps.map(step =>
        step.id === 'start'
          ? {
              ...step,
              inputs: { doc: { type: 'text', label: 'Document' }, other: { type: 'text' } }
            }
          : step
      )
    };
    render(<Harness initial={workflow} onChange={next => (latest = next)} />);
    fireEvent.click(screen.getByRole('button', { name: 'Step 1: Start' }));
    const second = screen.getByRole('textbox', { name: 'Name 2' });
    fireEvent.change(second, { target: { value: 'doc' } });
    expect(second).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByText('This name is already in use.')).toBeInTheDocument();
    expect(latest).toBeUndefined();
    fireEvent.change(second, { target: { value: 'doc2' } });
    expect(Object.keys(latest.steps[0].inputs)).toEqual(['doc', 'doc2']);
    expect(latest.steps[0].inputs.doc.label).toBe('Document');
  });

  it('shows the snippet a new Find documents reads', () => {
    render(<Harness initial={threeSteps()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Step 2: Find documents' }));
    expect(screen.getByRole('combobox', { name: 'What to read of each document' })).toHaveValue(
      'snippet'
    );
  });

  it('keeps a compared number a number when the result changes, and takes 0.8 typed', () => {
    let latest;
    const base = threeSteps();
    const workflow = {
      ...base,
      steps: [
        { ...base.steps[0], inputs: { ...base.steps[0].inputs, score: { type: 'number' } } },
        ...base.steps.slice(1),
        {
          id: 'route',
          kind: 'branch',
          when: { equals: [{ ref: 'steps.find.output.documents' }, 3] },
          ifTrue: []
        }
      ]
    };
    render(<Harness initial={workflow} onChange={next => (latest = next)} />);
    fireEvent.click(screen.getByRole('button', { name: /^Step \d+: Branch/ }));
    fireEvent.change(screen.getByRole('combobox', { name: /This result/ }), {
      target: { value: 'input.score' }
    });
    expect(latest.steps.find(step => step.id === 'route').when).toEqual({
      equals: [{ ref: 'input.score' }, 3]
    });
    fireEvent.change(screen.getByRole('combobox', { name: 'Holds when it' }), {
      target: { value: 'greater' }
    });
    const value = screen.getByRole('textbox', { name: 'Value to compare with' });
    fireEvent.change(value, { target: { value: '0.' } });
    expect(value).toHaveValue('0.');
    fireEvent.change(value, { target: { value: '0.8' } });
    expect(latest.steps.find(step => step.id === 'route').when).toEqual({
      greater: [{ ref: 'input.score' }, 0.8]
    });
  });

  it('says which steps run for one way of a Branch only, and makes one of the others run so', () => {
    let current;
    function Host() {
      const [workflow, setWorkflow] = useState(() =>
        normalizeStepWorkflow(
          {
            ...createStepWorkflowStarter({ id: 'arms' }),
            steps: [
              { id: 'start', kind: 'start' },
              {
                id: 'route',
                kind: 'branch',
                title: { en: 'Approved?' },
                when: { exists: 'input.x' },
                ifTrue: ['a']
              },
              { id: 'a', kind: 'agent-step', instructions: 'a' },
              { id: 'send', kind: 'agent-step', title: { en: 'Send' }, instructions: 'b' }
            ]
          },
          { chain: true }
        )
      );
      current = workflow;
      return (
        <AnnouncerProvider>
          <StepListEditor workflow={workflow} onChange={setWorkflow} />
        </AnnouncerProvider>
      );
    }
    render(<Host />);
    expect(screen.getByTestId('runs-only-a')).toHaveTextContent('Only when “Approved?” is Yes');
    const note = screen.getByTestId('runs-either-send');
    expect(note).toHaveTextContent('Runs whichever way “Approved?” goes');
    fireEvent.click(within(note).getByRole('button', { name: 'Run only for Yes' }));
    expect(screen.getByTestId('runs-only-send')).toHaveTextContent('Only when “Approved?” is Yes');
    expect(screen.queryByTestId('runs-either-send')).not.toBeInTheDocument();
    expect(current.steps.find(step => step.id === 'route').ifTrue).toEqual(['a', 'send']);
  });

  describe('reads at a glance', () => {
    /** An approval whose Branch runs two steps for Yes, none for No, and one after both. */
    const approval = () =>
      normalizeStepWorkflow(
        {
          ...createStepWorkflowStarter({ id: 'glance' }),
          steps: [
            {
              id: 'start',
              kind: 'start',
              inputs: { mail: { type: 'text', label: { en: 'Mail' } } }
            },
            {
              id: 'ask',
              kind: 'ask-person',
              title: { en: 'OK?' },
              question: 'OK?',
              answer: 'confirm'
            },
            {
              id: 'route',
              kind: 'branch',
              title: { en: 'Approved?' },
              when: { equals: [{ ref: 'steps.ask.output.answer' }, true] },
              ifTrue: ['a', 'b']
            },
            {
              id: 'a',
              kind: 'agent-step',
              title: { en: 'Answer' },
              instructions: 'Answer {{mail}}',
              variables: { mail: { ref: 'input.mail' } },
              tools: ['web-search']
            },
            { id: 'b', kind: 'agent-step', title: { en: 'Send' }, instructions: 'Send it' },
            {
              id: 'end',
              kind: 'write-result',
              title: { en: 'Save' },
              name: 'end.md',
              template: '{{#each list}}\n- {{this.title}}\n{{/each}}',
              variables: { list: 'chat.sources' }
            }
          ]
        },
        { chain: true }
      );
    const summary = id => screen.getByTestId(`step-summary-${id}`);
    const order = workflow => workflow.steps.map(step => step.id);
    const pickKind = (place, kind) =>
      fireEvent.click(within(place).getByRole('button', { name: new RegExp(`^${kind}`) }));

    it('says in a line what each step does, without template code', () => {
      render(<Harness initial={approval()} />);
      expect(summary('start')).toHaveTextContent('Asks for: Mail');
      expect(summary('a')).toHaveTextContent('Answer Mail · Web search');
      expect(summary('route')).toHaveTextContent('OK? is “Yes”');
      expect(summary('end')).toHaveTextContent('end.md · Each entry of The chat → Sources');
    });

    it('shows a way of a Branch that runs nothing, and adds a step to it', () => {
      let latest;
      render(<Harness initial={approval()} onChange={next => (latest = next)} />);
      expect(screen.queryByTestId('empty-route-ifTrue')).not.toBeInTheDocument();
      const empty = screen.getByTestId('empty-route-ifFalse');
      fireEvent.click(
        within(empty).getByRole('button', { name: 'Add a step for No of “Approved?”' })
      );
      pickKind(empty, 'Check');
      expect(latest.steps.find(step => step.id === 'route').ifFalse).toEqual(['check']);
      expect(order(latest)).toEqual(['start', 'ask', 'route', 'a', 'b', 'check', 'end']);
      expect(screen.queryByTestId('empty-route-ifFalse')).not.toBeInTheDocument();
    });

    it('adds a step between two others, on the same way of the Branch', () => {
      let latest;
      render(<Harness initial={approval()} onChange={next => (latest = next)} />);
      fireEvent.click(
        screen.getByRole('button', { name: 'Add a step below “Answer”, when “Approved?” is Yes' })
      );
      pickKind(screen.getByTestId('add-a-add-1-ifTrue'), 'Check');
      expect(order(latest)).toEqual(['start', 'ask', 'route', 'a', 'check', 'b', 'end']);
      expect(latest.steps.find(step => step.id === 'route').ifTrue).toContain('check');
      expect(latest.steps.find(step => step.id === 'b').after).toEqual(['check']);
      expect(screen.getByRole('button', { name: 'Step 5: Check' })).toHaveFocus();
    });

    it('adds a step after both ways, outside the Branch', () => {
      let latest;
      render(<Harness initial={approval()} onChange={next => (latest = next)} />);
      fireEvent.click(screen.getByRole('button', { name: 'Add a step below “Send”' }));
      pickKind(screen.getByTestId('add-b-add-0-all'), 'Check');
      expect(order(latest)).toEqual(['start', 'ask', 'route', 'a', 'b', 'check', 'end']);
      expect(latest.steps.find(step => step.id === 'route').ifTrue).toEqual(['a', 'b']);
    });

    it('adds a step inside a For each where its plus stands', () => {
      let latest;
      const initial = addStep(threeSteps(), 'check', 'each').workflow;
      render(<Harness initial={initial} onChange={next => (latest = next)} />);
      pickKind(
        (() => {
          const place = screen.getByTestId('add-extract-add-0-all');
          fireEvent.click(within(place).getByRole('button'));
          return place;
        })(),
        'Ask a person'
      );
      expect(latest.steps.filter(step => step.parent === 'each').map(step => step.id)).toEqual([
        'extract',
        'ask_person',
        'check'
      ]);
    });
  });

  it('returns the focus to Add step when Escape closes its list', () => {
    render(<Harness initial={threeSteps()} />);
    const toggle = screen.getAllByRole('button', { name: 'Add step' }).at(-1);
    fireEvent.click(toggle);
    const first = screen.getByRole('button', { name: /^Find documents/ });
    fireEvent.keyDown(first, { key: 'Escape' });
    expect(toggle).toHaveFocus();
  });

  it('names who answers an Ask a person step in an admin workflow only', () => {
    let latest;
    const initial = addStep(threeSteps(), 'ask-person').workflow;
    const { unmount } = render(
      <Harness
        initial={initial}
        onChange={next => (latest = next)}
        approverGroups={[
          { id: 'legal', name: 'Legal' },
          { id: 'users', name: 'Users' }
        ]}
      />
    );
    fireEvent.click(screen.getByRole('button', { name: /^Step \d+: Ask a person/ }));
    const field = screen.getByTestId('step-approvers');
    expect(
      within(field).getByText('The person the workflow runs for answers.')
    ).toBeInTheDocument();
    fireEvent.click(within(field).getByRole('checkbox', { name: 'Legal (legal)' }));
    expect(latest.steps.find(step => step.kind === 'ask-person').approvers).toEqual(['legal']);
    fireEvent.click(within(field).getByRole('checkbox', { name: 'Legal (legal)' }));
    expect(latest.steps.find(step => step.kind === 'ask-person').approvers).toBeUndefined();
    unmount();

    // Without groups (a personal workflow) the field is not there.
    render(<Harness initial={initial} />);
    fireEvent.click(screen.getByRole('button', { name: /^Step \d+: Ask a person/ }));
    expect(screen.queryByTestId('step-approvers')).not.toBeInTheDocument();
  });

  it('moves the focus to Move up when a step was moved to the end of its list', () => {
    const initial = addStep(threeSteps(), 'ask-person').workflow;
    render(<Harness initial={initial} />);
    const group = () => screen.getByRole('group', { name: 'Actions for “Ask a person”' });
    // Ask a person sits above Write result once added? Move it down to the end.
    const down = within(group()).getByRole('button', { name: 'Move down' });
    if (down.disabled) {
      fireEvent.click(within(group()).getByRole('button', { name: 'Move up' }));
    }
    fireEvent.click(within(group()).getByRole('button', { name: 'Move down' }));
    expect(within(group()).getByRole('button', { name: 'Move down' })).toBeDisabled();
    expect(within(group()).getByRole('button', { name: 'Move up' })).toHaveFocus();
  });

  it('shows the texts in German', async () => {
    await mockI18n.changeLanguage('de');
    render(<Harness initial={threeSteps()} />);
    expect(screen.getByRole('button', { name: 'Schritt hinzufügen' })).toBeInTheDocument();
    expect(screen.getByText('Für jedes Element ausführen:')).toBeInTheDocument();
  });
});

describe('steps added from a description', () => {
  function Described({ onDescribe }) {
    const [workflow, setWorkflow] = useState(() =>
      normalizeStepWorkflow(createStepWorkflowStarter({ id: 'described' }))
    );
    return (
      <AnnouncerProvider>
        <StepListEditor workflow={workflow} onChange={setWorkflow} simple onDescribe={onDescribe} />
      </AnnouncerProvider>
    );
  }
  const describeNext = () => {
    fireEvent.change(screen.getByLabelText('Describe the next step'), {
      target: { value: 'Summarise and report' }
    });
    fireEvent.click(screen.getByRole('button', { name: 'Add these steps' }));
  };
  const draft = {
    steps: [
      { kind: 'assistant', title: 'Summarise', task: 'Summarise it.' },
      { kind: 'assistant', title: 'Shorten', task: 'Shorten it.' }
    ],
    note: ''
  };

  it('marks them until the next change by hand', async () => {
    render(<Described onDescribe={async () => draft} />);
    describeNext();
    expect(await screen.findAllByTestId('drafted-step')).toHaveLength(2);
    fireEvent.click(screen.getAllByRole('button', { name: 'Move up' }).at(-1));
    expect(screen.queryAllByTestId('drafted-step')).toHaveLength(0);
  });

  it('changes nothing when the answer comes after the editor is gone', async () => {
    let answer;
    const onChange = jest.fn();
    const { unmount } = render(
      <AnnouncerProvider>
        <StepListEditor
          workflow={normalizeStepWorkflow(createStepWorkflowStarter({ id: 'gone' }))}
          onChange={onChange}
          simple
          onDescribe={() =>
            new Promise(resolve => {
              answer = resolve;
            })
          }
        />
      </AnnouncerProvider>
    );
    describeNext();
    unmount();
    await answer(draft);
    await Promise.resolve();
    expect(onChange).not.toHaveBeenCalled();
  });
});

describe('a Find documents step in the search picked at the start', () => {
  const withSearchInput = () =>
    normalizeStepWorkflow({
      id: 'mine',
      version: '1.0.0',
      schemaVersion: 2,
      name: { en: 'Leases' },
      steps: [
        {
          id: 'start',
          kind: 'start',
          inputs: { scope: { type: 'search', label: { en: 'Which leases' } } }
        },
        {
          id: 'find',
          kind: 'find-documents',
          after: ['start'],
          source: 'ifinder',
          queries: ['lease']
        }
      ]
    });

  function SimpleForm({ initial, onChange }) {
    const [step, setStep] = useState(initial.steps[1]);
    return (
      <StepForm
        simple
        step={step}
        workflow={{ ...initial, steps: [initial.steps[0], step] }}
        choices={referencesFor(initial, 'find')}
        onChange={next => {
          setStep(next);
          onChange(next);
        }}
      />
    );
  }

  it('lets the simple view switch from search words to the picked search and back', () => {
    let latest;
    render(<SimpleForm initial={withSearchInput()} onChange={next => (latest = next)} />);
    const where = screen.getByLabelText('Where should it look?');
    expect(where).toHaveValue('words');
    expect(screen.getByLabelText(/What should it look for\?/)).toHaveValue('lease');

    fireEvent.change(where, { target: { value: 'input.scope' } });
    expect(latest.search).toEqual({ ref: 'input.scope' });
    expect(latest.queries).toBeUndefined();
    expect(latest.limit).toBe(1000);
    expect(screen.queryByLabelText(/What should it look for\?/)).not.toBeInTheDocument();
    expect(
      screen.getByText(
        'It goes through every document of the search picked at the start, up to 1,000.'
      )
    ).toBeInTheDocument();
    expect(
      screen.getByRole('option', { name: 'In the search “Which leases”' })
    ).toBeInTheDocument();

    fireEvent.change(where, { target: { value: 'words' } });
    expect(latest.search).toBeUndefined();
    expect(latest.limit).toBe(20);
  });

  it('stores a picked search of the full view as a reference, not as search words', () => {
    let latest;
    function FullForm() {
      const initial = withSearchInput();
      const [step, setStep] = useState(initial.steps[1]);
      return (
        <StepForm
          step={step}
          workflow={{ ...initial, steps: [initial.steps[0], step] }}
          choices={referencesFor(initial, 'find')}
          onChange={next => {
            setStep(next);
            latest = next;
          }}
        />
      );
    }
    render(<FullForm />);
    const field = screen.getByLabelText('Within a picked search');
    fireEvent.change(field, { target: { value: 'input.scope' } });
    expect(latest.search).toEqual({ ref: 'input.scope' });
    expect(screen.getByLabelText('Within a picked search')).toHaveValue('input.scope');
  });

  it('offers no choice when the workflow asks for no search', () => {
    const plain = withSearchInput();
    plain.steps[0] = { id: 'start', kind: 'start' };
    render(<SimpleForm initial={plain} onChange={() => {}} />);
    expect(screen.queryByLabelText('Where should it look?')).not.toBeInTheDocument();
  });

  it('offers the input type "iFinder search", in en and de', () => {
    expect(en.workflows.stepEditor.inputTypes.search).toBe('iFinder search');
    expect(de.workflows.stepEditor.inputTypes.search).toBeTruthy();
  });
});
