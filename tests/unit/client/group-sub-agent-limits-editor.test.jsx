// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The Sub-agents section of a group (`group.runLimits.subAgents`, #4664):
 * every field starts empty and names the installation's value, a number is
 * stored under `subAgents`, an empty field removes it, the other run limits of
 * the group stay, and a number out of range is named and reported as invalid.
 */
import '@testing-library/jest-dom';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import {
  runLimitsWithSubAgents,
  subAgentFieldError
} from '../../../client/src/features/admin/components/GroupSubAgentLimitsEditor';

const mockApi = jest.fn();
jest.mock('../../../client/src/api/adminApi', () => ({
  makeAdminApiCall: (...args) => mockApi(...args)
}));
jest.mock('react-i18next', () => {
  const { enT } = require('./helpers/i18nMock');
  const translation = { t: enT, i18n: { language: 'en' } };
  return { useTranslation: () => translation };
});

const GroupSubAgentLimitsEditor =
  require('../../../client/src/features/admin/components/GroupSubAgentLimitsEditor').default;

const item = (id, unit, none, effective) => ({ id, unit, none, effective });
const ITEMS = [
  item('runs.subAgents.maxPerRun', 'count', 'byLevel', { mode: 'none', value: null }),
  item('runs.subAgents.maxTokens', 'tokens', null, { mode: 'set', value: 200000 })
];

function renderEditor(value, onValidityChange = jest.fn()) {
  const onChange = jest.fn();
  render(
    <MemoryRouter>
      <GroupSubAgentLimitsEditor
        value={value}
        onChange={onChange}
        onValidityChange={onValidityChange}
      />
    </MemoryRouter>
  );
  return onChange;
}

const input = key => within(screen.getByTestId(`group-sub-agents-${key}`)).getByRole('spinbutton');

beforeEach(() => {
  mockApi.mockReset();
  mockApi.mockResolvedValue({ data: { items: ITEMS } });
});

describe('the sub-agent limits of a group', () => {
  it('starts empty and names the value of the installation', async () => {
    renderEditor(undefined);
    expect(input('maxTokens')).toHaveValue(null);
    await waitFor(() =>
      expect(input('maxPerRun')).toHaveAttribute('placeholder', 'Default (As the level says)')
    );
    expect(input('maxTokens').getAttribute('placeholder')).toMatch(/^Default \(200/);
  });

  it('stores a number under subAgents and keeps the other run limits', () => {
    const onChange = renderEditor({ maxConcurrent: 2, subAgents: { maxPerRun: 1 } });
    expect(input('maxPerRun')).toHaveValue(1);
    fireEvent.change(input('maxTokens'), { target: { value: '50000' } });
    expect(onChange).toHaveBeenLastCalledWith({
      maxConcurrent: 2,
      subAgents: { maxPerRun: 1, maxTokens: 50000 }
    });
  });

  it('removes a limit when its field is emptied, and the key when nothing is left', () => {
    const onChange = renderEditor({ subAgents: { maxPerRun: 1 } });
    fireEvent.change(input('maxPerRun'), { target: { value: '' } });
    expect(onChange).toHaveBeenLastCalledWith(null);
  });

  it('names a number out of range and reports the section as invalid', async () => {
    const onValidityChange = jest.fn();
    renderEditor(undefined, onValidityChange);
    fireEvent.change(input('maxPerRun'), { target: { value: '51' } });
    expect(
      within(screen.getByTestId('group-sub-agents-maxPerRun')).getByText(
        'Enter a whole number from 0 to 50.'
      )
    ).toBeInTheDocument();
    await waitFor(() => expect(onValidityChange).toHaveBeenLastCalledWith(false));
  });

  it('keeps -1 from the file, and builds runLimits from the amounts', () => {
    expect(subAgentFieldError({ min: 1, max: 200 }, '-1')).toBeNull();
    expect(subAgentFieldError({ min: 1, max: 200 }, '0')).toBe('range');
    expect(runLimitsWithSubAgents({ subAgents: { maxTokens: 5 } }, {})).toBeNull();
    expect(runLimitsWithSubAgents(undefined, { maxToolRounds: '7' })).toEqual({
      subAgents: { maxToolRounds: 7 }
    });
  });
});
