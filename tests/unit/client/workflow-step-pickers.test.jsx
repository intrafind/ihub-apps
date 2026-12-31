// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useState } from 'react';
import { render, screen, within, fireEvent } from '@testing-library/react';
import '@testing-library/jest-dom';
import i18next from 'i18next';
import en from '../../../shared/i18n/en.json';
import StepForm from '../../../client/src/features/workflows/editor/steps/StepForm';

/** The model, the tools and the action of a step are picked, never typed. */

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

const action = (instanceId, label, name, title) => ({
  id: `${instanceId}_${name}`,
  name: title,
  description: `${title} in ${label}`,
  integration: { instanceId, label, action: name }
});

const CATALOG = {
  models: [
    { id: 'small', name: { en: 'Small model' } },
    { id: 'twin-a', name: { en: 'Twin' } },
    { id: 'twin-b', name: { en: 'Twin' } }
  ],
  tools: [
    { id: 'read_url', name: 'Read page' },
    action('jira', 'Jira', 'search', 'Search issues'),
    action('jira', 'Jira', 'create-issue', 'Jira: Create issue'),
    { ...action('jira', 'Jira', 'ask', 'Ask the person'), interactive: true },
    action('wiki', 'Wiki', 'find', 'Find pages')
  ]
};

let latest;
function Form({ initial, ...props }) {
  const [step, setStep] = useState(initial);
  return (
    <StepForm
      catalog={CATALOG}
      {...props}
      step={step}
      workflow={{ steps: [{ id: 'start', kind: 'start' }, step] }}
      choices={[]}
      onChange={next => {
        latest = next;
        setStep(next);
      }}
    />
  );
}

const agent = (extra = {}) => ({ id: 'a', kind: 'agent-step', instructions: 'Do it', ...extra });
const optionsOf = select => [...select.querySelectorAll('option')].map(o => o.textContent);

beforeEach(() => {
  latest = undefined;
});

describe('the model of a step', () => {
  it('is picked from the models, or the default one', () => {
    render(<Form initial={agent()} />);
    const model = screen.getByLabelText('Model');
    expect(optionsOf(model)).toEqual([
      'Default model of the installation',
      'Small model',
      'Twin (twin-a)',
      'Twin (twin-b)'
    ]);
    fireEvent.change(model, { target: { value: 'small' } });
    expect(latest.model).toBe('small');
    fireEvent.change(model, { target: { value: '' } });
    expect(latest).not.toHaveProperty('model');
  });

  it('keeps a model that is not in the list, and matches ids without case', () => {
    const { unmount } = render(<Form initial={agent({ model: 'gone' })} />);
    expect(screen.getByLabelText('Model')).toHaveDisplayValue('gone (not available)');
    unmount();
    render(<Form initial={agent({ model: 'SMALL' })} />);
    expect(screen.getByLabelText('Model')).toHaveDisplayValue('Small model');
  });

  it('does not call a model unavailable while the list is not loaded', () => {
    render(<Form initial={agent({ model: 'small' })} catalog={{ models: null, tools: null }} />);
    expect(screen.getByLabelText('Model')).toHaveDisplayValue('small');
  });

  it('is left out where the person may not choose one, unless the step names one', () => {
    const catalog = { ...CATALOG, modelChoice: false };
    const { unmount } = render(<Form simple initial={agent()} catalog={catalog} />);
    expect(screen.queryByLabelText('Model')).not.toBeInTheDocument();
    unmount();
    render(<Form simple initial={agent({ model: 'small' })} catalog={catalog} />);
    expect(screen.getByLabelText('Model')).toHaveValue('small');
  });
});

describe('the tools of an Agent step', () => {
  const open = () => fireEvent.click(screen.getByRole('button', { name: 'Choose tools' }));

  it('are ticked: web search, an integration or single actions of it', () => {
    render(<Form initial={agent()} />);
    open();
    fireEvent.click(screen.getByRole('checkbox', { name: 'Web search' }));
    fireEvent.click(screen.getByRole('button', { name: 'Actions of Jira' }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'Search issues' }));
    expect(latest.tools).toEqual(['web-search', 'jira:search']);
    // All of Jira covers the single action.
    fireEvent.click(screen.getByRole('checkbox', { name: 'Jira (all actions)' }));
    expect(latest.tools).toEqual(['web-search', 'jira']);
    const single = screen.getByRole('checkbox', { name: 'Create issue' });
    expect(single).toBeChecked();
    expect(single).toBeDisabled();
    expect(screen.queryByText('Ask the person')).not.toBeInTheDocument();
    // A platform tool belongs to no integration: a step cannot name it.
    expect(screen.queryByText('Read page')).not.toBeInTheDocument();
  });

  it('are found by the name of an action', () => {
    render(<Form initial={agent()} />);
    open();
    const search = screen.getByRole('searchbox', { name: 'Search tools' });
    fireEvent.change(search, { target: { value: 'create' } });
    const names = within(screen.getByTestId('step-tools'))
      .getAllByRole('checkbox')
      .map(box => box.closest('label').textContent);
    expect(names).toEqual(['Jira (all actions)', 'Create issue']);
    fireEvent.change(search, { target: { value: 'nothing like it' } });
    expect(screen.getByText('No tool matches.')).toBeInTheDocument();
  });

  it('keep an entry that is not available until it is removed', () => {
    render(<Form initial={agent({ tools: ['old:thing', 'wiki'] })} />);
    expect(screen.getByText('Wiki')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Remove old:thing (not available)' }));
    expect(latest.tools).toEqual(['wiki']);
  });
});

describe('the action of an Action step', () => {
  it('is picked by integration, and reads both notations', () => {
    render(<Form initial={{ id: 'b', kind: 'action', action: 'jira.create-issue' }} />);
    const field = screen.getByLabelText(/^Action/);
    expect(field).toHaveValue('jira:create-issue');
    expect(field).toHaveDisplayValue('Jira: Create issue');
    expect([...field.querySelectorAll('optgroup')].map(group => group.label)).toEqual([
      'Jira',
      'Wiki'
    ]);
    fireEvent.change(field, { target: { value: 'wiki:find' } });
    expect(latest.action).toBe('wiki:find');
    fireEvent.change(field, { target: { value: 'memory.read-section' } });
    expect(latest.action).toBe('memory.read-section');
  });

  it('keeps an action of the parliamentary inquiry workflow as it is', () => {
    render(<Form initial={{ id: 'b', kind: 'action', action: 'parliament.check-draft' }} />);
    expect(screen.getByRole('option', { name: 'parliament.check-draft' }).selected).toBe(true);
  });

  it('keeps an action that is not available', () => {
    render(<Form initial={{ id: 'b', kind: 'action', action: 'old.thing' }} />);
    expect(screen.getByLabelText(/^Action/)).toHaveDisplayValue('old.thing (not available)');
  });
});
