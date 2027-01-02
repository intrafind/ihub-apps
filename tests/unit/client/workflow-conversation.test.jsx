// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom';
import i18next from 'i18next';
import en from '../../../shared/i18n/en.json';
import WorkflowConversation from '../../../client/src/features/workflows/editor/steps/WorkflowConversation';

/**
 * The conversation says what is not in the workflow and what is not finished,
 * and sends a text another part of the page hands it, such as a failed test.
 */

const mockI18n = i18next.createInstance();
jest.mock('react-i18next', () => ({
  useTranslation: () => ({ t: mockI18n.t.bind(mockI18n), i18n: mockI18n })
}));
const mockAnnounce = jest.fn();
jest.mock('../../../client/src/shared/announce/AnnouncerProvider', () => ({
  useAnnounce: () => mockAnnounce
}));

beforeAll(() =>
  mockI18n.init({
    lng: 'en',
    resources: { en: { translation: en } },
    interpolation: { escapeValue: false }
  })
);
beforeEach(() => mockAnnounce.mockClear());

const ANSWER = {
  reply: 'Built.',
  added: 1,
  changed: 0,
  removed: 0,
  leftOut: [{ name: 'Mail it', reason: 'kind' }],
  unfinished: [{ id: 'a', kind: 'action', title: { en: 'Create a ticket' } }]
};
const conversation = props => (
  <WorkflowConversation onSend={jest.fn()} errorMessage={error => error.message} {...props} />
);

describe('the conversation of a workflow', () => {
  it('shows and announces what was left out and what is still to fill in', async () => {
    const onSend = jest.fn().mockResolvedValue(ANSWER);
    render(conversation({ onSend }));
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Mail a ticket' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    const notes = await screen.findAllByTestId('workflow-conversation-note');
    expect(notes.map(note => note.textContent)).toEqual([
      'Left out: “Mail it” (there is no such step).',
      'Still to fill in by you: “Create a ticket”.'
    ]);
    expect(mockAnnounce.mock.calls.at(-1)[0]).toContain('Left out: “Mail it”');
    expect(screen.getByRole('textbox')).toHaveValue('');
  });

  it('sends a request of the page once, and keeps what the person has written', async () => {
    const onSend = jest.fn().mockResolvedValue(ANSWER);
    const onRequestTaken = jest.fn();
    const { rerender } = render(conversation({ onSend, onRequestTaken }));
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Half a sen' } });
    const request = { key: 1, text: 'The test stopped.' };
    rerender(conversation({ onSend, onRequestTaken, request }));
    await screen.findByText('Built.');
    rerender(conversation({ onSend, onRequestTaken, request }));
    expect(onSend).toHaveBeenCalledTimes(1);
    expect(onSend).toHaveBeenCalledWith([{ role: 'user', text: 'The test stopped.' }]);
    expect(onRequestTaken).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('textbox')).toHaveValue('Half a sen');
  });

  it('keeps a request until a message can be sent, and what the person has written', async () => {
    let answer;
    const onSend = jest.fn(() => new Promise(resolve => (answer = resolve)));
    const onRequestTaken = jest.fn();
    const props = { onSend, onRequestTaken, request: { key: 1, text: 'The test stopped.' } };
    const { rerender } = render(conversation({ onSend }));
    const box = screen.getByRole('textbox');
    fireEvent.change(box, { target: { value: 'First' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    fireEvent.change(box, { target: { value: 'Half a sen' } });
    rerender(conversation(props));
    rerender(conversation({ ...props, disabled: true }));
    await act(async () => answer(ANSWER));
    expect(onSend).toHaveBeenCalledTimes(1);
    expect(onRequestTaken).not.toHaveBeenCalled();
    rerender(conversation(props));
    await waitFor(() => expect(onSend).toHaveBeenCalledTimes(2));
    expect(onSend.mock.calls[1][0].at(-1).text).toBe('The test stopped.');
    expect(onRequestTaken).toHaveBeenCalledTimes(1);
    await act(async () => answer(ANSWER));
    expect(box).toHaveValue('Half a sen');
  });
});
