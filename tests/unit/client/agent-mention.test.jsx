// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * `@agent` in the chat input: the `@` list offers the agents the chat can be
 * handed over to, and picking one hands the chat over (the dialog opens with
 * that agent and what was typed as the task). The dialog itself is in
 * `agent-handoff.test.jsx`.
 */

import '@testing-library/jest-dom';
import { createRef } from 'react';
import { render, screen, fireEvent } from '@testing-library/react';

const AGENT_ID = 'agt_' + 'a'.repeat(32);
const mockFetchAgents = jest.fn();
jest.mock('../../../client/src/api', () => ({
  __esModule: true,
  fetchAgents: (...args) => mockFetchAgents(...args)
}));
jest.mock('../../../client/src/api/client', () => ({
  __esModule: true,
  apiClient: { get: jest.fn().mockResolvedValue({ data: { items: [] } }) }
}));
jest.mock('../../../client/src/api/endpoints/userWorkflows', () => ({
  __esModule: true,
  fetchUserWorkflows: jest.fn().mockResolvedValue({ items: [] })
}));
// One object, as the real hook keeps it between renders.
const mockFlags = { isEnabled: () => false };
jest.mock('../../../client/src/shared/hooks/useFeatureFlags', () => ({
  __esModule: true,
  default: () => mockFlags
}));
jest.mock('../../../client/src/shared/components/Icon', () => ({
  __esModule: true,
  default: () => null
}));
jest.mock('react-i18next', () => {
  const { enT } = require('./helpers/i18nMock');
  return { useTranslation: () => ({ t: enT, i18n: { language: 'en' } }) };
});

const { enT: t } = require('./helpers/i18nMock');
const WorkflowMentionSearch =
  require('../../../client/src/features/chat/components/WorkflowMentionSearch').default;

beforeAll(() => {
  // jsdom has no layout: the list scrolls the chosen row into view.
  Element.prototype.scrollIntoView = jest.fn();
});

beforeEach(() => {
  mockFetchAgents.mockReset();
});

function renderList(props = {}) {
  const ref = createRef();
  const handlers = { onSelect: jest.fn(), onSelectAgent: jest.fn(), onClose: jest.fn() };
  render(<WorkflowMentionSearch ref={ref} isOpen query="" app={{}} {...handlers} {...props} />);
  return { ref, ...handlers };
}

describe('@agent in the chat input', () => {
  it('lists only the agents the chat can be handed over to, and hands it to the one picked', async () => {
    mockFetchAgents.mockResolvedValue({
      items: [
        { id: AGENT_ID, name: 'Trip planner', goal: 'Plan trips', access: 'owner' },
        { id: 'agt_' + 'b'.repeat(32), name: 'Reader only', access: 'chatAccess' },
        { id: 'agt_' + 'c'.repeat(32), name: 'Fixed', access: 'owner', mode: 'fixed' }
      ]
    });
    const { onSelectAgent, onSelect } = renderList({ agentsEnabled: true });
    const item = await screen.findByText('Trip planner');
    expect(screen.getByText(t('mentions.agent'))).toBeInTheDocument();
    expect(screen.queryByText('Reader only')).not.toBeInTheDocument();
    expect(screen.queryByText('Fixed')).not.toBeInTheDocument();
    fireEvent.mouseDown(item);
    expect(onSelectAgent).toHaveBeenCalledWith(AGENT_ID);
    expect(onSelect).not.toHaveBeenCalled();
  });

  it('offers no agent where the chat cannot be handed over', async () => {
    mockFetchAgents.mockResolvedValue({ items: [{ id: AGENT_ID, name: 'Trip planner' }] });
    renderList({ agentsEnabled: false });
    expect(await screen.findByText(t('mentions.empty'))).toBeInTheDocument();
    expect(mockFetchAgents).not.toHaveBeenCalled();
  });

  it('picks an agent with Enter from the keyboard', async () => {
    mockFetchAgents.mockResolvedValue({
      items: [{ id: AGENT_ID, name: 'Trip planner', access: 'owner' }]
    });
    const { ref, onSelectAgent } = renderList({ agentsEnabled: true });
    await screen.findByText('Trip planner');
    const event = { key: 'Enter', preventDefault: jest.fn() };
    expect(ref.current.handleKeyDown(event)).toBe(true);
    expect(onSelectAgent).toHaveBeenCalledWith(AGENT_ID);
  });
});
