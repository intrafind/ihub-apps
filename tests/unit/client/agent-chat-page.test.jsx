// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The chat page of an agent (`/agents/:agentId/chats/…`): it loads the agent
 * as the app of its chats and hands it to the chat page with the agent's
 * address; an id that is not an agent's, or an agent the server does not
 * answer, is the not-found page. The line above the chat says whose agent it
 * is and that it runs as the person, in English and German.
 */

import '@testing-library/jest-dom';
import { render, screen, act, fireEvent } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';

const AGENT_ID = 'agt_' + 'a'.repeat(32);

const mockFetchAppDetails = jest.fn();
jest.mock('../../../client/src/api', () => ({
  __esModule: true,
  fetchAppDetails: (...args) => mockFetchAppDetails(...args)
}));

const mockAppChat = jest.fn(() => <div data-testid="app-chat" />);
jest.mock('../../../client/src/features/apps/pages/AppChat', () => ({
  __esModule: true,
  default: props => mockAppChat(props)
}));

jest.mock('../../../client/src/pages/error/NotFound', () => ({
  __esModule: true,
  default: () => <div data-testid="not-found" />
}));

jest.mock('../../../client/src/shared/components/LoadingSpinner', () => ({
  __esModule: true,
  default: () => <div data-testid="loading" />
}));

jest.mock('../../../client/src/shared/components/Icon', () => ({
  __esModule: true,
  default: () => null
}));

let mockLanguage = 'en';
jest.mock('react-i18next', () => {
  const { enT, deT } = require('./helpers/i18nMock');
  const translations = {
    en: { t: enT, i18n: { language: 'en' } },
    de: { t: deT, i18n: { language: 'de' } }
  };
  return { useTranslation: () => translations[mockLanguage] };
});

const AgentChatPage = require('../../../client/src/features/agents/pages/AgentChatPage').default;
const AgentChatLine =
  require('../../../client/src/features/agents/components/AgentChatLine').default;

async function renderAt(path) {
  await act(async () => {
    render(
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route path="/agents/:agentId/chats/new" element={<AgentChatPage />} />
          <Route path="/agents/:agentId/chats/:chatId" element={<AgentChatPage />} />
        </Routes>
      </MemoryRouter>
    );
  });
}

afterEach(() => {
  mockLanguage = 'en';
  mockFetchAppDetails.mockReset();
  mockAppChat.mockClear();
});

describe('AgentChatPage', () => {
  it('hands the agent to the chat page with its address', async () => {
    const app = {
      id: AGENT_ID,
      name: { en: 'Weekly report' },
      agent: { id: AGENT_ID, version: 2 }
    };
    mockFetchAppDetails.mockResolvedValue(app);
    await renderAt(`/agents/${AGENT_ID}/chats/new`);
    expect(mockFetchAppDetails).toHaveBeenCalledWith(AGENT_ID);
    expect(screen.getByTestId('app-chat')).toBeInTheDocument();
    expect(mockAppChat.mock.calls.at(-1)[0]).toMatchObject({
      agentId: AGENT_ID,
      preloadedApp: app
    });
  });

  it('shows the not-found page for an id that is not an agent’s and for a refused agent', async () => {
    await renderAt('/agents/not-an-agent/chats/new');
    expect(screen.getByTestId('not-found')).toBeInTheDocument();
    expect(mockFetchAppDetails).not.toHaveBeenCalled();

    mockFetchAppDetails.mockRejectedValue(Object.assign(new Error('Not found'), { status: 404 }));
    await renderAt(`/agents/${AGENT_ID}/chats/some-chat`);
    expect(screen.getAllByTestId('not-found').length).toBeGreaterThan(0);
  });

  it('shows an error with a way to try again when the agent fails to load for another reason', async () => {
    const app = { id: AGENT_ID, agent: { id: AGENT_ID, version: 1 } };
    mockFetchAppDetails
      .mockRejectedValueOnce(Object.assign(new Error('Server error'), { status: 503 }))
      .mockResolvedValueOnce(app);
    await renderAt(`/agents/${AGENT_ID}/chats/new`);
    expect(screen.queryByTestId('not-found')).not.toBeInTheDocument();
    expect(screen.getByText('The agent could not be loaded.')).toBeInTheDocument();

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    });
    expect(mockFetchAppDetails).toHaveBeenCalledTimes(2);
    expect(screen.getByTestId('app-chat')).toBeInTheDocument();
  });
});

describe('AgentChatLine', () => {
  const app = { id: AGENT_ID, name: { en: 'Weekly report' }, agent: { id: AGENT_ID, version: 1 } };

  it('says whose agent it is and that it runs as the person', () => {
    render(
      <MemoryRouter>
        <AgentChatLine app={app} />
      </MemoryRouter>
    );
    const line = screen.getByTestId('agent-chat-line');
    expect(line).toHaveTextContent('Weekly report');
    expect(screen.getByRole('link', { name: 'Weekly report' })).toHaveAttribute(
      'href',
      `/agents/${AGENT_ID}`
    );
    expect(line).toHaveTextContent('Conversation');
    expect(line).toHaveTextContent('Runs as you');
  });

  it('is German in German', () => {
    mockLanguage = 'de';
    render(
      <MemoryRouter>
        <AgentChatLine app={app} />
      </MemoryRouter>
    );
    expect(screen.getByTestId('agent-chat-line')).toHaveTextContent('Läuft als Sie');
  });

  it('shows nothing in a chat of an app', () => {
    const { container } = render(<AgentChatLine app={{ id: 'chat', name: { en: 'Chat' } }} />);
    expect(container).toBeEmptyDOMElement();
  });
});
