// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Starting a workflow in a chat with its form: when a form is needed, which
 * apps can take it, what the chat shows, and the choice in the start dialog.
 */
import '@testing-library/jest-dom';
import { act, fireEvent, render, screen } from '@testing-library/react';
import {
  appsForWorkflow,
  chatStartOf,
  formMessageOf,
  needsForm,
  resentFormOf
} from '../../../client/src/features/workflows/utils/workflowChatStart';

const mockFetchApps = jest.fn();
jest.mock('../../../client/src/api', () => ({
  __esModule: true,
  fetchApps: () => mockFetchApps()
}));
jest.mock('react-i18next', () => {
  const { enT } = require('./helpers/i18nMock');
  const value = { t: enT, i18n: { language: 'en' } };
  return { useTranslation: () => value };
});
const { useStartPlace } = require('../../../client/src/features/workflows/hooks/useStartPlace');
const StartPlaceField =
  require('../../../client/src/features/workflows/components/StartPlaceField').default;

const t = (key, fallback) => fallback ?? key;
const workflow = (inputs, extra = {}) => ({
  id: 'review',
  name: { en: 'Contract review' },
  schemaVersion: 2,
  chatIntegration: { enabled: true },
  steps: [{ id: 'start', kind: 'start', inputs }],
  ...extra
});
const TOPIC = { type: 'text', label: { en: 'Topic' } };

describe('needsForm', () => {
  it.each([
    ['no input', {}, false],
    ['one text', { topic: TOPIC }, false],
    ['a list of lines', { topics: { type: 'lines' } }, false],
    ['one file input', { contract: { type: 'files' } }, true],
    ['one choice', { depth: { type: 'select', options: ['a'] } }, true],
    ['structured data', { rows: { type: 'data' } }, true],
    ['two texts', { topic: TOPIC, goal: TOPIC }, true]
  ])('%s', (_name, inputs, expected) => {
    expect(needsForm(workflow(inputs))).toBe(expected);
  });
});

describe('the chat message of a form', () => {
  const full = workflow({
    topic: TOPIC,
    lines: { type: 'lines', label: { en: 'Countries' } },
    strict: { type: 'boolean', label: { en: 'Strict' } },
    contract: { type: 'files', label: { en: 'Contract' } },
    space: { type: 'project', label: { en: 'Project' } },
    notes: { type: 'text', label: { en: 'Notes' } }
  });
  const inputs = {
    topic: 'Liability',
    lines: ['Germany', 'France'],
    strict: true,
    contract: [
      { fileName: 'a.pdf', content: 'long' },
      { source: { kind: 'project', ref: { documentId: 'd1' } }, name: 'b.docx' }
    ],
    space: 'prj_123',
    notes: '  '
  };

  it('names the workflow and its answers, files by name, without ids and empty answers', () => {
    expect(formMessageOf(full, inputs, 'en', t)).toBe(
      'Contract review\nTopic: Liability\nCountries: Germany, France\nStrict: Yes\nContract: a.pdf, b.docx'
    );
  });

  it('sends the answers beside the text', () => {
    // What goes to the server: which fields hold files stays in the page.
    const { workflowStart } = chatStartOf(full, inputs, 'en', t);
    expect(JSON.parse(JSON.stringify(workflowStart))).toEqual({
      workflowId: 'review',
      inputs
    });
  });

  it('is a mention for a workflow without inputs', () => {
    expect(chatStartOf(workflow({}), { input: 'Be brief' }, 'en', t)).toEqual({
      text: '@review Be brief'
    });
  });
});

describe('resentFormOf', () => {
  const form = { workflowId: 'review', inputs: { topic: 'x' } };
  const messages = [
    { id: 'q1', role: 'user', workflowStart: form },
    { id: 'a1', role: 'assistant' },
    { id: 'q2', role: 'user' },
    { id: 'q3', role: 'user', workflowStart: { workflowId: 'review' } }
  ];
  it('finds the form of the question or of its answer', () => {
    expect(resentFormOf(messages, 'q1')).toBe(form);
    expect(resentFormOf(messages, 'a1')).toBe(form);
    expect(resentFormOf(messages, 'q2')).toBeNull();
    // Stored: the server has the answers.
    expect(resentFormOf(messages, 'q3')).toEqual({ workflowId: 'review' });
  });
});

describe('where a workflow starts', () => {
  const APPS = [
    { id: 'chat', name: { en: 'Chat' }, workflows: ['review'] },
    { id: 'legal', name: { en: 'Legal' }, workflows: ['review', 'other'] },
    { id: 'plain', name: { en: 'Plain' } },
    { id: 'link', name: { en: 'Link' }, type: 'redirect', workflows: ['review'] }
  ];
  const ids = apps => apps.map(app => app.id);

  it('takes the apps that list a company workflow that starts in chats', () => {
    expect(ids(appsForWorkflow(APPS, workflow({}), false))).toEqual(['chat', 'legal']);
    expect(ids(appsForWorkflow([{ id: 'x', workflows: ['REVIEW'] }], workflow({}), false))).toEqual(
      ['x']
    );
    expect(appsForWorkflow(APPS, workflow({}, { chatIntegration: undefined }), false)).toEqual([]);
  });

  it('takes every app with workflows for a personal one', () => {
    expect(ids(appsForWorkflow(APPS, { id: 'uwf_1' }, true))).toEqual(['chat', 'legal']);
  });

  const starting = { workflow: workflow({}), personal: false };
  function Dialog() {
    const { apps, place, appId, choose } = useStartPlace(starting);
    return (
      <>
        <output>{`${place}:${appId}`}</output>
        {apps.length > 0 && (
          <StartPlaceField apps={apps} place={place} appId={appId} onChange={choose} />
        )}
      </>
    );
  }
  const show = async () => {
    let view;
    await act(async () => {
      view = render(<Dialog />);
    });
    return view;
  };
  beforeEach(() => localStorage.clear());

  it('offers the chat first and keeps the last choice', async () => {
    mockFetchApps.mockResolvedValue(APPS);
    const view = await show();
    expect(screen.getByRole('status')).toHaveTextContent('chat:chat');
    fireEvent.change(screen.getByLabelText('App'), { target: { value: 'legal' } });
    expect(screen.getByRole('status')).toHaveTextContent('chat:legal');
    fireEvent.click(screen.getByLabelText('On its own run page'));
    view.unmount();
    await show();
    expect(screen.getByRole('status')).toHaveTextContent('run:legal');
  });

  it('starts on the run page when no app can take it', async () => {
    mockFetchApps.mockRejectedValue(new Error('down'));
    await show();
    expect(screen.getByRole('status')).toHaveTextContent('run:undefined');
    expect(screen.queryByTestId('workflow-start-place')).toBeNull();
  });
});
