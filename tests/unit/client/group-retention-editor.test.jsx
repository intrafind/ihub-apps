// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The Retention section of a group (`group.retention`): every field starts on Default (the
 * installation's value, in words), Delete after starts from the value in force, Keep forever is
 * stored as 0, all-Default clears the key, and the installation cap is named on the fields it
 * limits.
 */
import '@testing-library/jest-dom';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import {
  reconcileForms,
  retentionFieldError,
  retentionFormOf,
  retentionOfForms
} from '../../../client/src/features/admin/components/GroupRetentionEditor';

const mockApi = jest.fn();
jest.mock('../../../client/src/api/adminApi', () => ({
  makeAdminApiCall: (...args) => mockApi(...args)
}));
jest.mock('react-i18next', () => {
  const { enT } = require('./helpers/i18nMock');
  const translation = { t: enT, i18n: { language: 'en' } };
  return { useTranslation: () => translation };
});

const GroupRetentionEditor =
  require('../../../client/src/features/admin/components/GroupRetentionEditor').default;

const item = (id, unit, none, effective) => ({ id, unit, none, effective });
const ITEMS = [
  item('retention.keptChats', 'days', 'forever', { mode: 'set', value: 90 }),
  item('retention.maxChatsPerUser', 'count', 'noLimit', { mode: 'set', value: 500 }),
  item('retention.temporaryChats', 'hours', null, { mode: 'set', value: 24 }),
  item('retention.originalFiles', 'days', 'withChat', { mode: 'set', value: 14 }),
  item('retention.groupMax', 'days', 'noLimit', { mode: 'set', value: 730 })
];

function renderEditor(value, onValidityChange = jest.fn()) {
  const onChange = jest.fn();
  const view = render(
    <MemoryRouter>
      <GroupRetentionEditor value={value} onChange={onChange} onValidityChange={onValidityChange} />
    </MemoryRouter>
  );
  onChange.rerender = next =>
    view.rerender(
      <MemoryRouter>
        <GroupRetentionEditor
          value={next}
          onChange={onChange}
          onValidityChange={onValidityChange}
        />
      </MemoryRouter>
    );
  return onChange;
}

beforeEach(() => {
  mockApi.mockReset();
  mockApi.mockResolvedValue({ data: { items: ITEMS } });
});

describe('GroupRetentionEditor', () => {
  it('shows every field on Default with the installation value', async () => {
    renderEditor(undefined);
    const kept = screen.getByTestId('group-retention-keptChatsDays');
    await waitFor(() => expect(within(kept).getByLabelText('Default (90 days)')).toBeChecked());
    expect(mockApi).toHaveBeenCalledWith('/admin/limits');
    expect(within(kept).getByRole('spinbutton')).toBeDisabled();
    // Temporary chats always expire: no Keep forever.
    const temporary = screen.getByTestId('group-retention-temporaryChatsHours');
    expect(within(temporary).getAllByRole('radio')).toHaveLength(2);
  });

  it('starts Delete after from the value in force and saves the typed number', async () => {
    const onChange = renderEditor(undefined);
    const kept = screen.getByTestId('group-retention-keptChatsDays');
    await screen.findByLabelText('Default (90 days)');
    fireEvent.click(within(kept).getByLabelText('Delete after'));
    expect(onChange).toHaveBeenLastCalledWith({ keptChatsDays: 90 });
    fireEvent.change(within(kept).getByRole('spinbutton'), { target: { value: '365' } });
    expect(onChange).toHaveBeenLastCalledWith({ keptChatsDays: 365 });
  });

  it('stores Keep forever as 0 and clears the key when all are Default again', async () => {
    const onChange = renderEditor({ keptChatsDays: 365 });
    const kept = screen.getByTestId('group-retention-keptChatsDays');
    expect(within(kept).getByRole('spinbutton')).toHaveValue(365);
    fireEvent.click(within(kept).getByLabelText('Keep forever'));
    expect(onChange).toHaveBeenLastCalledWith({ keptChatsDays: 0 });
    await screen.findByLabelText('Default (90 days)');
    fireEvent.click(within(kept).getByLabelText('Default (90 days)'));
    expect(onChange).toHaveBeenLastCalledWith(null);
  });

  it('names the installation cap on kept chats and original files only', async () => {
    renderEditor(undefined);
    const kept = screen.getByTestId('group-retention-keptChatsDays');
    await waitFor(() =>
      expect(kept).toHaveTextContent('This installation allows at most 730 days.')
    );
    expect(screen.getByTestId('group-retention-originalFilesDays')).toHaveTextContent(
      'at most 730 days'
    );
    expect(screen.getByTestId('group-retention-maxChats')).not.toHaveTextContent('at most');
  });

  it('says the section is invalid while a chosen number is empty', async () => {
    const onValidityChange = jest.fn();
    renderEditor({ keptChatsDays: 365 }, onValidityChange);
    const kept = screen.getByTestId('group-retention-keptChatsDays');
    expect(onValidityChange).toHaveBeenLastCalledWith(true);
    fireEvent.change(within(kept).getByRole('spinbutton'), { target: { value: '' } });
    expect(onValidityChange).toHaveBeenLastCalledWith(false);
    expect(kept).toHaveTextContent('Enter a number.');
    await screen.findByLabelText('Default (90 days)');
    fireEvent.click(within(kept).getByLabelText('Default (90 days)'));
    expect(onValidityChange).toHaveBeenLastCalledWith(true);
  });

  it('follows a change made in the JSON editor', async () => {
    const onChange = renderEditor({ keptChatsDays: 30 });
    const kept = screen.getByTestId('group-retention-keptChatsDays');
    expect(within(kept).getByRole('spinbutton')).toHaveValue(30);
    onChange.rerender({ keptChatsDays: 90, maxChats: 0 });
    expect(within(kept).getByRole('spinbutton')).toHaveValue(90);
    const chats = screen.getByTestId('group-retention-maxChats');
    expect(within(chats).getByLabelText('No limit')).toBeChecked();
    // Another field changed now publishes the JSON editor's values, not stale ones.
    await screen.findByLabelText('Default (500)');
    fireEvent.click(within(chats).getByLabelText('Limit to'));
    expect(onChange).toHaveBeenLastCalledWith({ keptChatsDays: 90, maxChats: 500 });
  });

  it('works without the installation values', async () => {
    mockApi.mockRejectedValue(new Error('down'));
    renderEditor({ temporaryChatsHours: 72 });
    const temporary = screen.getByTestId('group-retention-temporaryChatsHours');
    expect(within(temporary).getByRole('spinbutton')).toHaveValue(72);
    expect(screen.getAllByLabelText('Default')).toHaveLength(4);
    expect(within(temporary).getByLabelText('Default')).not.toBeChecked();
  });
});

describe('retention form helpers', () => {
  it('reads a saved value', () => {
    expect(retentionFormOf(undefined)).toEqual({ mode: 'default', amount: '' });
    expect(retentionFormOf(0)).toEqual({ mode: 'none', amount: '' });
    expect(retentionFormOf(30)).toEqual({ mode: 'set', amount: '30' });
  });

  it('builds the saved object', () => {
    expect(
      retentionOfForms({
        keptChatsDays: { mode: 'set', amount: '30' },
        maxChats: { mode: 'none', amount: '' },
        temporaryChatsHours: { mode: 'default', amount: '' },
        originalFilesDays: { mode: 'set', amount: '' }
      })
    ).toEqual({ keptChatsDays: 30, maxChats: 0 });
    expect(retentionOfForms({})).toBeNull();
  });

  it('reads again only the fields whose saved value changed', () => {
    const forms = {
      keptChatsDays: { mode: 'set', amount: '' },
      maxChats: { mode: 'set', amount: '50' }
    };
    expect(reconcileForms(forms, { maxChats: 50 })).toBe(forms);
    expect(reconcileForms(forms, { maxChats: 0 }).maxChats).toEqual({ mode: 'none', amount: '' });
    expect(reconcileForms(forms, { maxChats: 0 }).keptChatsDays).toEqual({
      mode: 'set',
      amount: ''
    });
  });

  it('names a missing or out-of-range number', () => {
    const field = { min: 1, max: 720 };
    expect(retentionFieldError(field, { mode: 'set', amount: '' })).toBe('required');
    expect(retentionFieldError(field, { mode: 'set', amount: '721' })).toBe('range');
    expect(retentionFieldError(field, { mode: 'set', amount: '1.5' })).toBe('range');
    expect(retentionFieldError(field, { mode: 'set', amount: '24' })).toBeNull();
    expect(retentionFieldError(field, { mode: 'default', amount: '' })).toBeNull();
  });
});
