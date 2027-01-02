// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { render, screen, fireEvent } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import '@testing-library/jest-dom';

/**
 * The delegation setting in the app editor (#3196): while the `subAgents`
 * feature is on, the Tools section offers Off (the default, stored by
 * leaving the field out) and Extensive. With the feature off it is not shown.
 * Under the field stand the numbers the level means with the installation's
 * sub-agent limits (#4664).
 */

const mockApi = jest.fn();
jest.mock('../../../client/src/api/adminApi', () => ({
  makeAdminApiCall: (...args) => mockApi(...args)
}));

jest.mock('react-i18next', () => {
  const translate = (key, defaultValue, values) =>
    typeof defaultValue === 'string'
      ? defaultValue.replace(/{{(\w+)}}/g, (match, name) => values?.[name] ?? match)
      : key;
  const i18n = { language: 'en' };
  return { useTranslation: () => ({ t: translate, i18n }) };
});

import ToolsConfigSection from '../../../client/src/features/admin/components/app-form/ToolsConfigSection';

const renderSection = props =>
  render(
    <MemoryRouter>
      <ToolsConfigSection toolChoice={undefined} onToolChoiceChange={jest.fn()} {...props} />
    </MemoryRouter>
  );

const limit = (id, effective) => ({ id, effective });
/** The installation's sub-agent limits as `GET /admin/limits` gives them. */
const limitsOf = (maxPerRun, maxTokens, maxTokensPerAnswer) => ({
  data: {
    items: [
      limit(
        'runs.subAgents.maxPerRun',
        maxPerRun === null ? { mode: 'none', value: null } : { mode: 'set', value: maxPerRun }
      ),
      limit('runs.subAgents.maxTokens', { mode: 'set', value: maxTokens }),
      ...(maxTokensPerAnswer
        ? [limit('runs.subAgents.maxTokensPerAnswer', { mode: 'set', value: maxTokensPerAnswer })]
        : [])
    ]
  }
});

beforeEach(() => {
  mockApi.mockReset();
  mockApi.mockResolvedValue(limitsOf(null, 200000));
});

describe('the delegation setting of an app', () => {
  it('is not shown without the sub-agents feature', () => {
    renderSection({});
    expect(screen.queryByLabelText('Delegation to sub-agents')).not.toBeInTheDocument();
  });

  it('shows Off for an app that sets none, and stores Off by leaving it out', () => {
    const onDelegationChange = jest.fn();
    renderSection({ delegation: undefined, onDelegationChange });
    const select = screen.getByLabelText('Delegation to sub-agents');
    expect(select).toHaveValue('off');
    expect(screen.queryByTestId('app-delegation-numbers')).not.toBeInTheDocument();
    expect(select).toHaveAccessibleDescription(/work with the tools of the chat/);

    fireEvent.change(select, { target: { value: 'extensive' } });
    expect(onDelegationChange).toHaveBeenLastCalledWith('extensive');
    fireEvent.change(select, { target: { value: 'normal' } });
    expect(onDelegationChange).toHaveBeenLastCalledWith('normal');
    fireEvent.change(select, { target: { value: 'off' } });
    expect(onDelegationChange).toHaveBeenLastCalledWith(undefined);
  });

  it('shows the level an app sets', () => {
    renderSection({ delegation: 'extensive', onDelegationChange: jest.fn() });
    expect(screen.getByLabelText('Delegation to sub-agents')).toHaveValue('extensive');
  });

  it('names the numbers a level means with the limits in force', async () => {
    renderSection({ delegation: 'normal', onDelegationChange: jest.fn() });
    const numbers = await screen.findByTestId('app-delegation-numbers');
    expect(numbers).toHaveTextContent(
      'up to 3 sub-agents per answer, each with a budget of 100,000 tokens, so about 300,000 tokens per answer'
    );
    expect(screen.getByRole('link', { name: 'Change the limits' })).toHaveAttribute(
      'href',
      '/admin/limits'
    );
  });

  it('names the limits of Extensive, and a lower limit per answer', async () => {
    mockApi.mockResolvedValue(limitsOf(2, 200000));
    renderSection({ delegation: 'extensive', onDelegationChange: jest.fn() });
    expect(await screen.findByTestId('app-delegation-numbers')).toHaveTextContent(
      'up to 2 sub-agents per answer, each with a budget of 200,000 tokens, so about 400,000 tokens per answer'
    );
  });

  it('names at most the tokens all sub-agents of one answer may use together', async () => {
    mockApi.mockResolvedValue(limitsOf(null, 200000, 500000));
    renderSection({ delegation: 'extensive', onDelegationChange: jest.fn() });
    expect(await screen.findByTestId('app-delegation-numbers')).toHaveTextContent(
      'up to 10 sub-agents per answer, each with a budget of 200,000 tokens, so about 500,000 tokens per answer'
    );
  });

  it('names no budget of a sub-agent above what all of them may use together', async () => {
    mockApi.mockResolvedValue(limitsOf(null, 200000, 50000));
    renderSection({ delegation: 'normal', onDelegationChange: jest.fn() });
    expect(await screen.findByTestId('app-delegation-numbers')).toHaveTextContent(
      'up to 3 sub-agents per answer, each with a budget of 50,000 tokens, so about 50,000 tokens per answer'
    );
  });

  it('names no numbers when the app does not delegate or the limits cannot be read', async () => {
    renderSection({ delegation: 'off', onDelegationChange: jest.fn() });
    await screen.findByLabelText('Delegation to sub-agents');
    await Promise.resolve();
    expect(screen.queryByTestId('app-delegation-numbers')).not.toBeInTheDocument();

    mockApi.mockRejectedValue(new Error('offline'));
    renderSection({ delegation: 'normal', onDelegationChange: jest.fn() });
    await Promise.resolve();
    expect(screen.queryByTestId('app-delegation-numbers')).not.toBeInTheDocument();
  });
});
