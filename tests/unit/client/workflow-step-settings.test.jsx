// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useState } from 'react';
import { render, screen, within, fireEvent } from '@testing-library/react';
import '@testing-library/jest-dom';
import i18next from 'i18next';
import de from '../../../shared/i18n/de.json';
import en from '../../../shared/i18n/en.json';
import StepForm from '../../../client/src/features/workflows/editor/steps/StepForm';
import {
  missingActionInputs,
  parametersOfAction
} from '../../../client/src/features/workflows/editor/steps/stepCatalog';
import {
  canShowSchema,
  quotePathsOf
} from '../../../client/src/features/workflows/editor/steps/fieldSchemas';
import {
  duplicateStep,
  missingFieldsOf,
  removeStep,
  updateStep
} from '../../../client/src/features/workflows/editor/steps/stepListModel';
import {
  missingValuesOf,
  nameFromText,
  renameInText,
  templateOfValue,
  valueChoicesFor
} from '../../../client/src/features/workflows/editor/steps/stepValues';

/** The settings of a step: no ids, braces, paths or JSON to type. */

const mockI18n = i18next.createInstance();
jest.mock('react-i18next', () => ({
  useTranslation: () => ({ t: mockI18n.t.bind(mockI18n), i18n: mockI18n })
}));

beforeAll(async () => {
  await mockI18n.init({
    lng: 'en',
    fallbackLng: 'en',
    resources: { en: { translation: en } },
    interpolation: { escapeValue: false }
  });
});

const CREATE_ISSUE = {
  type: 'object',
  properties: {
    labels: { type: 'array', items: { type: 'string' }, description: 'Labels to set.' },
    issueType: { type: 'string', enum: ['Bug', 'Task'] },
    summary: { type: 'string', description: 'One line that says what it is about.' },
    priority: { type: 'integer' },
    notify: { type: 'boolean' },
    fields: { type: 'object' }
  },
  required: ['summary', 'issueType']
};
const CATALOG = {
  models: [],
  tools: [
    {
      id: 'jira_create',
      name: 'Create issue',
      description: 'Creates an issue.',
      integration: { instanceId: 'jira', label: 'Jira', action: 'create' },
      parameters: CREATE_ISSUE
    },
    {
      id: 'jira_comment',
      name: 'Comment',
      description: 'Adds a comment.',
      integration: { instanceId: 'jira', label: 'Jira', action: 'comment' },
      parameters: { type: 'object', properties: { summary: { type: 'string' } } }
    }
  ]
};

let latest;
function Form({ step: initial, above = [], ...props }) {
  const [step, setStep] = useState({ id: 'mine', after: [], ...initial });
  const workflow = { steps: [...above, step] };
  return (
    <StepForm
      catalog={CATALOG}
      {...props}
      step={step}
      workflow={workflow}
      choices={valueChoicesFor(workflow, 'mine')}
      onChange={next => {
        latest = next;
        setStep(next);
      }}
    />
  );
}
const START = { id: 'start', kind: 'start', inputs: { topic: { type: 'text' } } };
const choose = (element, value) => fireEvent.change(element, { target: { value } });
const optionsOf = select => [...select.querySelectorAll('option')].map(o => o.textContent);

beforeEach(() => {
  latest = undefined;
});

describe('the inputs of an action', () => {
  const step = { kind: 'action', action: 'jira:create' };

  it('are one field each, required ones first, in the kind their schema gives', () => {
    render(<Form step={step} above={[START]} />);
    const fields = within(screen.getByTestId('action-inputs'));
    expect(fields.getAllByTestId(/^action-input-/).map(row => row.dataset.testid)).toEqual([
      'action-input-issueType',
      'action-input-summary',
      'action-input-labels',
      'action-input-priority',
      'action-input-notify',
      'action-input-fields'
    ]);
    expect(fields.getByText('One line that says what it is about.')).toBeInTheDocument();
    choose(fields.getByLabelText(/^Issue type/), 'Bug');
    choose(fields.getByLabelText(/^Summary/), 'Broken');
    choose(fields.getByLabelText('Labels'), 'a\nb');
    choose(fields.getByLabelText('Priority'), '2');
    choose(fields.getByLabelText('Notify'), 'false');
    expect(latest.with).toEqual({
      issueType: 'Bug',
      summary: 'Broken',
      labels: ['a', 'b'],
      priority: 2,
      notify: false
    });
    choose(fields.getByLabelText('Notify'), '');
    expect(latest.with).not.toHaveProperty('notify');
  });

  it('can come from an earlier step, and do where a typed value would be JSON', () => {
    render(<Form step={step} above={[START]} />);
    choose(screen.getByLabelText('Where “Summary” comes from'), 'ref');
    choose(screen.getByLabelText(/^Summary/), 'input.topic');
    expect(latest.with).toEqual({ summary: { ref: 'input.topic' } });
    choose(screen.getByLabelText('Fields'), 'input.topic');
    expect(latest.with.fields).toEqual({ ref: 'input.topic' });
    choose(screen.getByLabelText('Where “Fields” comes from'), 'text');
    choose(screen.getByLabelText('Fields'), '{"team": "a"}');
    expect(latest.with.fields).toEqual({ team: 'a' });
  });

  it('show a stored object, and say themselves where a value comes from', () => {
    const { rerender } = render(
      <Form key="a" step={{ ...step, with: { fields: { team: 'a' } } }} above={[START]} />
    );
    expect(screen.getByLabelText('Fields')).toHaveValue('{\n  "team": "a"\n}');
    rerender(
      <Form key="b" step={{ ...step, with: { summary: { ref: 'input.topic' } } }} above={[START]} />
    );
    expect(screen.getByLabelText('Where “Summary” comes from')).toHaveValue('ref');
    rerender(<Form key="c" step={{ ...step, with: { summary: 'Fixed' } }} above={[START]} />);
    expect(screen.getByLabelText(/^Summary/)).toHaveValue('Fixed');
  });

  it('keep the typed value of a step when another step of the same action is shown', () => {
    const Shown = ({ shown }) => (
      <StepForm
        catalog={CATALOG}
        step={shown}
        workflow={{ steps: [START, shown] }}
        choices={valueChoicesFor({ steps: [START, shown] }, shown.id)}
        onChange={() => {}}
      />
    );
    const one = { ...step, id: 'one', with: { summary: { ref: 'input.topic' } } };
    const two = { ...step, id: 'two', with: { summary: 'Fixed title' } };
    const { rerender } = render(<Shown shown={one} />);
    rerender(<Shown shown={two} />);
    expect(screen.getByLabelText(/^Summary/)).toHaveValue('Fixed title');
  });

  it('are typed as what they are when they may also be null', () => {
    const tools = [
      {
        ...CATALOG.tools[1],
        parameters: {
          type: 'object',
          properties: { note: { anyOf: [{ type: 'string' }, { type: 'null' }] } }
        }
      }
    ];
    render(
      <Form step={{ kind: 'action', action: 'jira:comment' }} catalog={{ models: [], tools }} />
    );
    choose(screen.getByLabelText('Note'), 'Hello');
    expect(latest.with).toEqual({ note: 'Hello' });
  });

  it('leave out blank lines of a list, and keep them in the box', () => {
    render(<Form step={step} />);
    choose(screen.getByLabelText('Labels'), 'bug\n');
    expect(latest.with.labels).toEqual(['bug']);
    expect(screen.getByLabelText('Labels')).toHaveValue('bug\n');
  });

  it('keep what the next action also takes, and show values it does not know', () => {
    render(<Form step={{ ...step, with: { summary: 'Broken', issueType: 'Bug' } }} />);
    choose(screen.getByLabelText(/^Action/), 'jira:comment');
    expect(latest).toMatchObject({ action: 'jira:comment', with: { summary: 'Broken' } });
    expect(latest.with).not.toHaveProperty('issueType');
  });

  it('show a stored value under a name the action does not have', () => {
    render(<Form step={{ ...step, with: { old: 'x' } }} />);
    expect(screen.getByText('Values this action does not know')).toBeInTheDocument();
    expect(screen.getByLabelText('Name 1')).toHaveValue('old');
  });

  it('are named while a required one is empty', () => {
    const missing = values => missingActionInputs({ ...step, with: values }, CATALOG.tools);
    expect(missing(undefined)).toEqual(['Summary', 'Issue type']);
    expect(missing({ summary: { ref: '' }, issueType: 'Bug' })).toEqual(['Summary']);
    expect(missing({ summary: { ref: 'item' }, issueType: 'Bug' })).toEqual([]);
    // Nothing is claimed while the catalog is not loaded.
    expect(missingActionInputs(step, null)).toEqual([]);
    expect(parametersOfAction(null, 'memory.read-section').properties).toHaveProperty('section');
  });

  it('of a personal workflow: no notes, and a word when no action is allowed', () => {
    render(<Form step={{ kind: 'action', action: '' }} catalog={{ tools: [], personal: true }} />);
    expect(optionsOf(screen.getByLabelText(/^Action/))).toEqual(['Choose an action…']);
    expect(screen.getByText(/has not allowed any action/)).toBeInTheDocument();
  });
});

describe('values in a text', () => {
  const insert = () => screen.getByLabelText(/^Insert a value into/);

  it('are inserted by name, once per value', () => {
    render(<Form step={{ kind: 'agent-step', instructions: 'About ' }} above={[START]} />);
    choose(insert(), 'input.topic');
    expect(latest.instructions).toBe('About {{topic}}');
    expect(latest.variables).toEqual({ topic: { ref: 'input.topic' } });
    choose(insert(), 'input.topic');
    expect(Object.keys(latest.variables)).toEqual(['topic']);
    expect(latest.instructions.match(/\{\{topic\}\}/g)).toHaveLength(2);
  });

  it('are plain references in Write result', () => {
    render(<Form step={{ kind: 'write-result', template: '# ' }} above={[START]} />);
    choose(insert(), 'input.topic');
    expect(latest).toMatchObject({ template: '# {{topic}}', variables: { topic: 'input.topic' } });
  });

  it('take a new name into the text, and a name without a value is pointed out', () => {
    render(
      <Form
        step={{
          kind: 'agent-step',
          instructions: '{{topic}} and {{gone}}',
          variables: { topic: { ref: 'input.topic' } }
        }}
        above={[START]}
      />
    );
    expect(screen.getByTestId('missing-values-instructions')).toHaveTextContent('{{gone}}');
    choose(screen.getByLabelText('Name 1'), 'subject');
    expect(latest).toMatchObject({
      instructions: '{{subject}} and {{gone}}',
      variables: { subject: { ref: 'input.topic' } }
    });
  });

  it('never pass through a name the text uses for something else', () => {
    const template = '{{#each items}}{{this.title}}{{/each}} {{d}}';
    render(
      <Form
        step={{ kind: 'write-result', template, variables: { items: 'input.topic' } }}
        above={[START]}
      />
    );
    const name = () => screen.getByLabelText('Name 1');
    for (const typed of ['t', 'this', 'thisWeek', 'd', 'do']) choose(name(), typed);
    expect(latest.template).toBe('{{#each do}}{{this.title}}{{/each}} {{d}}');
  });

  it('write a list entry by entry into a template no model fills', () => {
    render(
      <Form
        step={{ kind: 'write-result', template: '' }}
        above={[START, { id: 'find', kind: 'find-documents', content: 'none' }]}
      />
    );
    choose(insert(), 'steps.find.output.documents');
    expect(latest.template).toBe('{{#each find}}\n- {{this.title}} · {{this.url}}\n{{/each}}\n');
    const texts = {
      type: 'array',
      items: { type: 'object', properties: { text: { type: 'string' } } }
    };
    expect(templateOfValue('notes', texts)).toBe('{{#each notes}}\n{{this.text}}\n\n{{/each}}\n');
    expect(templateOfValue('tags', { type: 'array', items: { type: 'string' } })).toBe(
      '{{#each tags}}\n- {{this}}\n{{/each}}\n'
    );
  });

  it('are read from blocks too', () => {
    const template =
      '{{#each records}}{{this.title}} {{@number}}{{/each}}{{#if note}}{{note}}{{/if}}';
    expect(missingValuesOf(template, { records: 'x' })).toEqual(['note']);
    expect(renameInText(template, 'records', 'rows')).toContain('{{#each rows}}');
    // A value named like the block keyword leaves the keyword alone.
    expect(renameInText('{{#each each}}', 'each', 'rows')).toBe('{{#each rows}}');
  });
});

describe('the fields of a result', () => {
  const schema = { type: 'object', properties: { summary: { type: 'string' } } };
  const extract = { kind: 'extract', documents: 'input.docs', instructions: 'x', schema };

  it('are rows, written as a JSON schema', () => {
    render(<Form step={extract} />);
    choose(screen.getByLabelText('Field 1'), 'title');
    fireEvent.click(screen.getByRole('button', { name: 'Add a field' }));
    choose(screen.getByLabelText('Type of field 2'), 'records');
    const inner = screen.getByText('Fields of each “field1”').closest('fieldset');
    fireEvent.click(within(inner).getByRole('button', { name: 'Add a field' }));
    choose(screen.getByLabelText('Field 2.1'), 'quote');
    expect(latest.schema).toEqual({
      type: 'object',
      properties: {
        title: { type: 'string' },
        field1: {
          type: 'array',
          items: {
            type: 'object',
            properties: { quote: { type: 'string' } },
            required: ['quote']
          }
        }
      },
      required: ['field1']
    });
    // The quotes to check are picked from these fields.
    const quotes = screen.getByLabelText('Field with quotes to check');
    expect(optionsOf(quotes)).toEqual(['Check no quotes', 'title', 'field1 → quote']);
    choose(quotes, 'field1[].quote');
    expect(latest.quotes).toBe('field1[].quote');
  });

  it('keep what a field carries beside its type, and stay JSON where rows cannot show them', () => {
    const limited = {
      type: 'object',
      properties: { topics: { type: 'array', items: { type: 'string' }, maxItems: 5 } }
    };
    render(<Form step={{ ...extract, schema: limited }} />);
    choose(screen.getByLabelText('What it holds'), 'The topics');
    expect(latest.schema.properties.topics).toEqual({
      type: 'array',
      items: { type: 'string' },
      maxItems: 5,
      description: 'The topics'
    });
    expect(
      canShowSchema({ type: 'object', properties: { a: { anyOf: [{ type: 'string' }] } } })
    ).toBe(false);
    expect(quotePathsOf(limited)).toEqual(['topics[]']);
  });

  it('can be used one by one by the steps below, also for each entry', () => {
    const plan = {
      id: 'plan',
      kind: 'agent-step',
      outputSchema: {
        type: 'object',
        properties: {
          tasks: {
            type: 'array',
            items: { type: 'object', properties: { title: { type: 'string' } } }
          }
        }
      }
    };
    const loop = { id: 'each', kind: 'for-each', items: 'steps.plan.output.data.tasks' };
    const steps = [START, plan, loop, { id: 'mine', kind: 'agent-step', parent: 'each' }];
    const refs = valueChoicesFor({ steps }, 'mine').map(choice => choice.ref);
    expect(refs).toEqual(
      expect.arrayContaining(['steps.plan.output.data.tasks', 'item', 'item.title', 'number'])
    );
  });

  it('offer the approved text of a text to approve, and of no other question', () => {
    const refsAfter = answer =>
      valueChoicesFor(
        {
          steps: [START, { id: 'ask', kind: 'ask-person', answer }, { id: 'mine', kind: 'action' }]
        },
        'mine'
      ).map(choice => choice.ref);
    expect(refsAfter('review')).toEqual(
      expect.arrayContaining(['steps.ask.output.answer', 'steps.ask.output.text'])
    );
    expect(refsAfter('text')).not.toContain('steps.ask.output.text');
  });

  it('are followed when one is renamed', () => {
    const plan = {
      id: 'plan',
      kind: 'agent-step',
      outputSchema: { type: 'object', properties: { tasks: { type: 'array' } } }
    };
    const steps = [
      START,
      plan,
      { id: 'each', kind: 'for-each', items: 'steps.plan.output.data.tasks' },
      {
        id: 'report',
        kind: 'write-result',
        template: 'input.topic',
        variables: { a: 'input.topic' }
      }
    ];
    const renamed = updateStep({ steps }, 'plan', {
      ...plan,
      outputSchema: { type: 'object', properties: { jobs: { type: 'array' } } }
    });
    expect(renamed.steps.find(step => step.id === 'each').items).toBe(
      'steps.plan.output.data.jobs'
    );
    const input = updateStep({ steps }, 'start', {
      ...START,
      inputs: { subject: { type: 'text' } }
    });
    const report = input.steps.find(step => step.id === 'report');
    expect(report.variables).toEqual({ a: 'input.subject' });
    // Prose is never taken for a reference.
    expect(report.template).toBe('input.topic');
  });

  it('are followed at any depth, through a For each, in the quotes and in the results', () => {
    const object = properties => ({ type: 'object', properties });
    const text = { type: 'string' };
    const schemaWith = name =>
      object({ findings: { type: 'array', items: object({ [name]: text }) }, amount: text });
    const extract = {
      id: 'extract',
      kind: 'extract',
      schema: schemaWith('quote'),
      quotes: 'findings[].quote'
    };
    const workflow = {
      steps: [
        START,
        extract,
        { id: 'each', kind: 'for-each', items: 'steps.extract.output.records' },
        {
          id: 'note',
          kind: 'agent-step',
          parent: 'each',
          variables: {
            sum: { ref: 'item.data.amount' },
            first: { ref: 'item.data.findings.0.quote' },
            other: { ref: 'item.document.title' }
          }
        }
      ],
      results: { first: 'steps.extract.output.records.0.data.amount' }
    };
    const nested = updateStep(workflow, 'extract', { ...extract, schema: schemaWith('words') });
    expect(nested.steps[1].quotes).toBe('findings[].words');
    expect(nested.steps[3].variables).toEqual({
      sum: { ref: 'item.data.amount' },
      first: { ref: 'item.data.findings.0.words' },
      other: { ref: 'item.document.title' }
    });
    const { amount, ...rest } = extract.schema.properties;
    const top = updateStep(workflow, 'extract', {
      ...extract,
      schema: object({ ...rest, total: amount })
    });
    expect(top.steps[3].variables.sum).toEqual({ ref: 'item.data.total' });
    expect(top.results).toEqual({ first: 'steps.extract.output.records.0.data.total' });
  });

  it('name the text to approve while it is missing', () => {
    expect(missingFieldsOf({ kind: 'ask-person', question: 'x', answer: 'review' })).toEqual([
      'draft'
    ]);
    expect(en.workflows.stepEditor.fieldNames.draft).toBeTruthy();
    expect(de.workflows.stepEditor.fieldNames.draft).toBeTruthy();
  });

  it('say so while a choice has nothing to choose from', () => {
    const choice = { type: 'object', properties: { kind: { type: 'string', enum: [] } } };
    expect(
      missingFieldsOf({ kind: 'agent-step', instructions: 'x', outputSchema: choice })
    ).toEqual(['choices']);
  });
});

describe('the condition of a Branch', () => {
  const check = { id: 'check', kind: 'check' };
  const ask = {
    id: 'ask',
    kind: 'ask-person',
    answer: 'choice',
    options: [
      { value: 'choice1', label: { en: 'Send it' } },
      { value: 'choice2', label: { en: 'Leave it' } }
    ]
  };

  it('offers the values a result can have', () => {
    render(
      <Form
        step={{ kind: 'branch', when: { exists: { ref: '' } }, ifTrue: [] }}
        above={[START, check, ask]}
      />
    );
    choose(screen.getByLabelText(/^This result/), 'steps.ask.output.answer');
    const compared = screen.getByLabelText(/^Value to compare with/);
    expect(optionsOf(compared)).toEqual(['Choose a value…', 'Send it', 'Leave it']);
    choose(compared, '1');
    expect(latest.when).toEqual({ equals: [{ ref: 'steps.ask.output.answer' }, 'choice2'] });
    choose(screen.getByLabelText(/^This result/), 'steps.check.output.verdict');
    expect(optionsOf(screen.getByLabelText(/^Value to compare with/))).toEqual([
      'Choose a value…',
      'Passed',
      'Failed'
    ]);
  });

  it('asks how much of each document to read only for the whole text', () => {
    render(<Form step={{ kind: 'find-documents', source: 'ifinder' }} above={[START]} />);
    const length = () => screen.queryByLabelText('Read at most this many characters');
    expect(length()).not.toBeInTheDocument();
    choose(screen.getByLabelText('What to read of each document'), 'full');
    choose(length(), '400000');
    expect(latest).toMatchObject({ content: 'full', maxChars: 400000 });
    choose(screen.getByLabelText('What to read of each document'), 'on-demand');
    expect(latest).toMatchObject({ content: 'on-demand', maxChars: 400000 });
    expect(screen.getByText(/Each text is loaded when/)).toBeInTheDocument();
    choose(screen.getByLabelText('What to read of each document'), 'none');
    expect(latest).not.toHaveProperty('maxChars');
  });

  it('offers no order for a list or an object', () => {
    const find = { id: 'find', kind: 'find-documents' };
    render(
      <Form
        step={{
          kind: 'branch',
          when: { exists: { ref: 'steps.find.output.documents' } },
          ifTrue: []
        }}
        above={[START, find]}
      />
    );
    expect(optionsOf(screen.getByLabelText(/^Holds when it/))).toEqual(['exists', 'contains']);
  });

  it('combines several comparisons without JSON', () => {
    render(
      <Form
        step={{
          kind: 'branch',
          when: { equals: [{ ref: 'input.topic' }, 'a'] },
          ifTrue: []
        }}
        above={[START]}
      />
    );
    fireEvent.click(screen.getByRole('button', { name: 'Add another condition' }));
    choose(screen.getByLabelText('The condition holds when'), 'or');
    expect(latest.when).toEqual({
      or: [{ equals: [{ ref: 'input.topic' }, 'a'] }, { exists: { ref: '' } }]
    });
    fireEvent.click(screen.getByRole('button', { name: 'Remove row 2' }));
    expect(latest.when).toEqual({ equals: [{ ref: 'input.topic' }, 'a'] });
  });
});

describe('Start and Find documents', () => {
  it('names a new input after its label, and leaves a stored name alone', () => {
    render(<Form step={{ ...START, id: 'mine' }} />);
    choose(screen.getByLabelText('Label'), 'Subject');
    expect(Object.keys(latest.inputs)).toEqual(['topic']);
    fireEvent.click(screen.getByRole('button', { name: 'Add an input' }));
    for (const text of ['Größe', 'Größe in m²']) choose(screen.getAllByLabelText('Label')[1], text);
    expect(Object.keys(latest.inputs)).toEqual(['topic', 'groesse_in_m']);
    expect(nameFromText('2. Straße')).toBe('_2_strasse');
  });

  it('sets the default, the help text and the files an input takes', () => {
    render(<Form step={{ ...START, id: 'mine' }} />);
    choose(screen.getByLabelText('Used when left empty'), 'Rivers');
    choose(screen.getByLabelText('Help text below the field'), 'One topic');
    expect(latest.inputs.topic).toEqual({
      type: 'text',
      default: 'Rivers',
      description: 'One topic'
    });
    choose(screen.getByLabelText('Type'), 'files');
    fireEvent.click(screen.getByLabelText('PDF'));
    choose(screen.getByLabelText('At most this many files'), '3');
    expect(latest.inputs.topic).toEqual({
      type: 'files',
      description: 'One topic',
      accept: ['pdf'],
      maxFiles: 3
    });
  });

  it('picks the source, and shows only the fields of that source', () => {
    const start = { ...START, inputs: { files: { type: 'project' }, scope: { type: 'search' } } };
    render(
      <Form
        step={{ kind: 'find-documents', source: 'ifinder', search: { ref: 'input.scope' } }}
        above={[start]}
      />
    );
    expect(screen.getByLabelText('Within a picked search')).toBeInTheDocument();
    choose(screen.getByLabelText(/^Where to search/), 'project');
    expect(latest).not.toHaveProperty('search');
    expect(screen.queryByLabelText('Within a picked search')).not.toBeInTheDocument();
    const project = screen.getByLabelText(/^The project to search/);
    expect(optionsOf(project)).toEqual(['Choose a project…', 'Asked at the start: “files”']);
    choose(project, 'project:input.files');
    expect(latest.project).toEqual({ ref: 'input.files' });
  });

  const PLACES = {
    ...CATALOG,
    projects: [{ id: 'prj_1', name: 'Rivers' }],
    profiles: [{ id: 'legal', name: 'Legal' }],
    loadProfiles: jest.fn()
  };

  it('searches always the same project, or the one of the file', () => {
    const { unmount } = render(
      <Form step={{ kind: 'find-documents', source: 'project' }} catalog={PLACES} />
    );
    choose(screen.getByLabelText(/^The project to search/), 'fixed:prj_1');
    expect(latest.project).toBe('prj_1');
    expect(screen.getByText(/Every run searches this project/)).toBeInTheDocument();
    unmount();
    render(
      <Form
        step={{ kind: 'find-documents', source: 'project', project: 'gone' }}
        catalog={PLACES}
      />
    );
    expect(screen.getByLabelText(/^The project to search/)).toHaveDisplayValue(
      'gone (not available)'
    );
  });

  it('offers a person’s own project in the simple view too', () => {
    render(
      <Form
        simple
        step={{ kind: 'find-documents', source: 'ifinder', queries: ['x'], profile: 'legal' }}
        catalog={PLACES}
      />
    );
    choose(screen.getByLabelText('Where should it look?'), 'fixed:prj_1');
    expect(latest).toMatchObject({ source: 'project', project: 'prj_1', limit: 1000 });
    expect(latest).not.toHaveProperty('profile');
    choose(screen.getByLabelText('Where should it look?'), 'words');
    expect(latest).toMatchObject({ source: 'ifinder', limit: 20 });
    expect(latest).not.toHaveProperty('project');
  });

  it('searches in a fixed profile, and leaves the choice out where there is none', () => {
    const step = { kind: 'find-documents', source: 'ifinder' };
    const { unmount } = render(<Form step={step} catalog={PLACES} />);
    expect(PLACES.loadProfiles).toHaveBeenCalled();
    choose(screen.getByLabelText('Search profile'), 'legal');
    expect(latest.profile).toBe('legal');
    choose(screen.getByLabelText(/^Where to search/), 'project');
    expect(latest).not.toHaveProperty('profile');
    unmount();
    render(<Form step={step} />);
    expect(screen.queryByLabelText('Search profile')).not.toBeInTheDocument();
  });

  it('searches again for what is missing', () => {
    render(<Form step={{ kind: 'find-documents', source: 'ifinder' }} />);
    fireEvent.click(screen.getByLabelText('Search again for what is missing'));
    expect(latest.refine).toEqual({ maxRounds: 2, judge: expect.stringContaining('topics') });
    choose(screen.getByLabelText(/^What the model looks for/), '');
    expect(missingFieldsOf(latest)).toContain('judge');
    fireEvent.click(screen.getByLabelText('Search again for what is missing'));
    expect(latest).not.toHaveProperty('refine');
  });
});

describe('a For each', () => {
  const BODY = [
    { id: 'ask', kind: 'ask-person', parent: 'mine', question: 'Good?', answer: 'confirm' },
    {
      id: 'draft',
      kind: 'agent-step',
      parent: 'mine',
      instructions: 'Write',
      outputSchema: { type: 'object', properties: { gaps: { type: 'array' } } }
    }
  ];
  const loop = { kind: 'for-each', items: 'input.topic' };

  it('has nothing to collect or repeat before a step is inside', () => {
    render(<Form step={loop} above={[START]} />);
    expect(screen.getByText(/^Add a step inside first/)).toBeInTheDocument();
    expect(screen.queryByLabelText('Collect from each entry')).not.toBeInTheDocument();
  });

  it('collects a result of a step inside, down to one field', () => {
    render(<Form step={loop} above={[START, ...BODY]} />);
    const collect = screen.getByLabelText('Collect from each entry');
    expect([...collect.options].map(option => option.value)).toEqual([
      '',
      'steps.ask.output.answer',
      'steps.draft.output.text',
      'steps.draft.output.data',
      'steps.draft.output.data.gaps'
    ]);
    choose(collect, 'steps.draft.output.data.gaps');
    expect(latest.collect).toBe('steps.draft.output.data.gaps');
    choose(collect, '');
    expect(latest).not.toHaveProperty('collect');
  });

  it('repeats until a result inside has a value', () => {
    render(<Form step={loop} above={[START, ...BODY]} />);
    fireEvent.click(screen.getByLabelText('Repeat the steps inside for each entry'));
    expect(missingFieldsOf(latest)).toEqual(['until']);
    choose(screen.getByLabelText(/^At most this many rounds/), '5');
    choose(screen.getByLabelText(/^This result/), 'steps.ask.output.answer');
    choose(screen.getByLabelText(/^Value to compare with/), '0');
    expect(latest.repeat).toEqual({
      maxRounds: 5,
      until: { equals: [{ ref: 'steps.ask.output.answer' }, true] }
    });
    fireEvent.click(screen.getByLabelText('Repeat the steps inside for each entry'));
    expect(latest).not.toHaveProperty('repeat');
  });

  const repeating = body => ({
    steps: [
      START,
      { id: 'mine', ...loop, repeat: { maxRounds: 2, until: { exists: { ref: '' } } } },
      ...body
    ]
  });

  it('offers the round before to the steps inside only while it repeats', () => {
    const refs = valueChoicesFor(repeating(BODY), 'ask').map(choice => choice.ref);
    expect(refs).toEqual(
      expect.arrayContaining(['round', 'previous.draft.output.text', 'previous.ask.output.answer'])
    );
    const once = { steps: [START, { id: 'mine', ...loop }, ...BODY] };
    expect(valueChoicesFor(once, 'ask').some(({ ref }) => /^(round|previous)/.test(ref))).toBe(
      false
    );
  });

  it('keeps repeating, and keeps a step, while the round before is used', () => {
    const reader = { ...BODY[1], variables: { last: { ref: 'previous.ask.output.answer' } } };
    const workflow = repeating([BODY[0], reader]);
    expect(removeStep(workflow, 'ask').error.key).toBe('removeUsed');
    const copy = duplicateStep(workflow, 'mine').workflow.steps;
    const copied = copy.find(step => step.kind === 'agent-step' && step.id !== 'draft');
    const asked = copy.find(step => step.kind === 'ask-person' && step.id !== 'ask');
    expect(copied.variables.last.ref).toBe(`previous.${asked.id}.output.answer`);
    render(<Form step={workflow.steps[1]} above={[START, BODY[0], reader]} />);
    expect(screen.getByLabelText('Repeat the steps inside for each entry')).toBeDisabled();
  });
});

describe('how a step runs', () => {
  it('limits the time and the length of work with a model', () => {
    render(<Form step={{ kind: 'extract' }} />);
    choose(screen.getByLabelText('Stop after this many seconds'), '90');
    choose(screen.getByLabelText('Longest answer, in tokens'), '500');
    expect(latest.limits).toEqual({ timeoutSeconds: 90, maxTokens: 500 });
    choose(screen.getByLabelText('Stop after this many seconds'), '');
    choose(screen.getByLabelText('Longest answer, in tokens'), '');
    expect(latest).not.toHaveProperty('limits');
  });

  it('shows a text while it runs, and keeps the condition of a stored one', () => {
    const when = { exists: { ref: 'input.topic' } };
    render(
      <Form step={{ kind: 'action', action: 'jira:create', progress: { message: 'Old', when } }} />
    );
    expect(screen.queryByLabelText('Stop after this many seconds')).not.toBeInTheDocument();
    choose(screen.getByLabelText('Text shown while it runs'), 'New');
    expect(latest.progress).toEqual({ message: 'New', when });
    choose(screen.getByLabelText('Text shown while it runs'), '');
    expect(latest).not.toHaveProperty('progress');
  });
});

describe('the tools of a personal Agent step', () => {
  const personal = { ...CATALOG, personal: true, modelChoice: false };
  const step = { kind: 'agent-step', instructions: 'Look it up' };

  it('are single actions and named search engines', () => {
    render(
      <Form
        simple
        step={step}
        catalog={{ ...personal, webSearchEngines: [{ id: 'brave', name: 'Brave Search' }] }}
      />
    );
    fireEvent.click(screen.getByRole('button', { name: 'Choose tools' }));
    expect(screen.queryByLabelText(/all actions/)).not.toBeInTheDocument();
    fireEvent.click(screen.getByLabelText('Web search with Brave Search'));
    fireEvent.click(screen.getByLabelText('Create issue'));
    expect(latest.tools).toEqual(['brave', 'jira:create']);
    expect(screen.getByText('Jira: Create issue')).toBeInTheDocument();
  });

  it('are left out where nothing is allowed', () => {
    render(<Form simple step={step} catalog={{ ...personal, tools: [], webSearchEngines: [] }} />);
    expect(screen.queryByTestId('step-tools')).not.toBeInTheDocument();
  });
});
