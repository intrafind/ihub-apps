// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';
import '@testing-library/jest-dom';

/**
 * The chat input of an app outside the app (`AppChatStarter`), shared by the
 * start page and the project page: it starts the chat in the app with the
 * caller's query parameters, runs the caller's hook right before, and
 * refuses a message the start link could not carry. The `+` menu features
 * are covered in start-page-chat-features.test.jsx.
 */

jest.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key, defaultValue) => defaultValue ?? key,
    i18n: { language: 'en' }
  })
}));

const mockNavigate = jest.fn();
jest.mock('react-router-dom', () => ({
  useNavigate: () => mockNavigate,
  // The project chips link to their projects.
  Link: ({ to, children, ...rest }) => (
    <a href={to} {...rest}>
      {children}
    </a>
  )
}));

// The viewer's projects, for the project picker (off unless a test turns it on).
let mockUserProjects = { enabled: false, projects: [] };
jest.mock('../../../client/src/features/projects/hooks/useProjects', () => ({
  useProjectsAvailability: () => ({ userProjectsEnabled: mockUserProjects.enabled }),
  useMyProjects: () => ({ projects: mockUserProjects.projects })
}));

const mockApp = {
  id: 'chat',
  name: { en: 'Chat' },
  description: { en: 'General chat' },
  color: '#4f46e5',
  icon: 'chat',
  integrations: { braveSearch: {}, jira: {} },
  websearch: { enabled: true, enabledByDefault: false },
  features: { magicPrompt: { enabled: true } }
};

const mockModelList = [{ id: 'gpt', name: { en: 'GPT' } }];

jest.mock('../../../client/src/api', () => ({
  fetchAppDetails: jest.fn(() => Promise.resolve(mockApp)),
  fetchModels: jest.fn(() => Promise.resolve(mockModelList)),
  generateMagicPrompt: jest.fn(() => Promise.resolve({ prompt: 'enhanced' }))
}));

jest.mock('../../../client/src/shared/contexts/AuthContext', () => ({
  useAuth: () => ({ user: { id: 'u1', name: 'Ada' } })
}));

jest.mock('../../../client/src/shared/contexts/UIConfigContext', () => ({
  useUIConfig: () => ({ uiConfig: {}, resetHeaderColor: jest.fn(), setHeaderColor: jest.fn() })
}));

jest.mock('../../../client/src/shared/contexts/PlatformConfigContext', () => ({
  usePlatformConfig: () => ({ platformConfig: { features: {} } })
}));

jest.mock('../../../client/src/shared/hooks/useApps', () => ({
  __esModule: true,
  default: () => ({ apps: [{ id: 'chat', name: { en: 'Chat' }, icon: 'chat' }], loading: false })
}));

jest.mock('../../../client/src/shared/hooks/useAuthKey', () => ({
  __esModule: true,
  default: () => 'anon'
}));

jest.mock('../../../client/src/shared/hooks/useFavorites', () => ({
  __esModule: true,
  default: () => ({ favorites: [] })
}));

// `runtimeBasePath` reads `import.meta.env`, which the CJS test transform
// cannot parse.
jest.mock('../../../client/src/utils/runtimeBasePath', () => ({
  buildAssetUrl: path => path,
  getBasePath: () => '',
  KNOWN_ROUTES: []
}));

// The server's integration default answers at once with none; unmocked, its request to
// a server that is not there settles at a time of its own, and a send before that does nothing.
jest.mock('../../../client/src/features/integrations/picker/useIntegrationDefaults', () => ({
  ...jest.requireActual('../../../client/src/features/integrations/picker/useIntegrationDefaults'),
  __esModule: true,
  default: () => ({ loading: false, preferences: null, stored: false })
}));

// Leaf components that reach for browser APIs jsdom does not provide.
jest.mock('../../../client/src/features/voice/components', () => ({
  VoiceInputComponent: () => null
}));
// The command menu ("+" and "/") is tested in chat-input-command-menu.test.jsx.
jest.mock('../../../client/src/features/chat/components/command-menu/CommandMenu', () => () => (
  <button type="button">+</button>
));
jest.mock('../../../client/src/features/chat/components/WorkflowMentionSearch', () => () => null);
jest.mock('../../../client/src/features/upload/components', () => ({
  UnifiedUploader: () => null,
  CloudStoragePicker: () => null,
  AttachedFilesList: () => null
}));

const AppChatStarter =
  require('../../../client/src/features/chat/components/AppChatStarter').default;
const {
  MAX_START_PATH_LENGTH
} = require('../../../client/src/features/chat/components/AppChatStarter');
const { consumePendingChatStart } = require('../../../client/src/features/chat/startChatHandoff');

async function renderStarter(props = {}) {
  const utils = render(<AppChatStarter app={{ id: 'chat' }} {...props} />);
  await waitFor(() => expect(screen.getByRole('textbox')).toBeInTheDocument());
  return utils;
}

async function send(text) {
  fireEvent.change(screen.getByRole('textbox'), { target: { value: text } });
  await act(async () => {
    fireEvent.submit(screen.getByRole('textbox').closest('form'));
  });
}

beforeEach(() => {
  mockUserProjects = { enabled: false, projects: [] };
  mockNavigate.mockClear();
  sessionStorage.clear();
  consumePendingChatStart('chat');
});

it('starts the chat with the caller’s parameters and runs its hook first', async () => {
  const onBeforeStart = jest.fn(() => expect(mockNavigate).not.toHaveBeenCalled());
  await renderStarter({ startParams: { project: 'prj_case' }, onBeforeStart });

  await send('Summarize the lease');

  expect(onBeforeStart).toHaveBeenCalledWith('chat');
  expect(mockNavigate).toHaveBeenCalledWith(
    '/apps/chat?project=prj_case&prefill=Summarize+the+lease&send=true'
  );
  expect(consumePendingChatStart('chat')).toMatchObject({ appId: 'chat' });
});

it('starts an app that binds iFinder with the iFinder tools on', async () => {
  // The upgraded iFinder Search app: an `ifinder` binding. The
  // binding is the reference that keeps its tools in the chat's narrowing.
  const api = require('../../../client/src/api');
  api.fetchAppDetails.mockResolvedValueOnce({
    ...mockApp,
    integrations: { ifinder: { scopePicker: 'menu' }, iassistant: {} }
  });
  await renderStarter();
  await send('Find the lease');
  expect(consumePendingChatStart('chat')).toMatchObject({
    settings: { enabledTools: ['ifinder'] }
  });
});

it('takes a long message where no limit is set, as the start page does', async () => {
  await renderStarter();
  await send('x'.repeat(MAX_START_PATH_LENGTH));
  expect(screen.queryByRole('alert')).toBeNull();
  expect(mockNavigate).toHaveBeenCalledTimes(1);
});

it('shows an error when the link would be too long, and starts nothing', async () => {
  const onBeforeStart = jest.fn();
  await renderStarter({ onBeforeStart, maxPathLength: MAX_START_PATH_LENGTH });

  await send('x'.repeat(MAX_START_PATH_LENGTH));

  expect(screen.getByRole('alert')).toHaveTextContent(
    'This message is too long to send from here.'
  );
  expect(mockNavigate).not.toHaveBeenCalled();
  expect(onBeforeStart).not.toHaveBeenCalled();

  // Editing clears the error; about 7,000 characters of ordinary text go out.
  fireEvent.change(screen.getByRole('textbox'), { target: { value: 'word' } });
  expect(screen.queryByRole('alert')).toBeNull();
  await send('word '.repeat(1400).trim());
  expect(mockNavigate).toHaveBeenCalledTimes(1);
});

it('starts another app on its own model, not the one picked for the previous app', async () => {
  const api = require('../../../client/src/api');
  api.fetchModels.mockResolvedValueOnce([
    { id: 'gpt', name: { en: 'GPT' } },
    { id: 'claude', name: { en: 'Claude' } }
  ]);
  api.fetchAppDetails.mockImplementation(id =>
    // Without tools, so both models suit both apps.
    Promise.resolve({
      ...mockApp,
      id,
      integrations: undefined,
      websearch: { enabled: false },
      preferredModel: id === 'chat' ? 'gpt' : 'claude'
    })
  );
  try {
    const { rerender } = await renderStarter();
    await send('first');
    expect(mockNavigate).toHaveBeenLastCalledWith('/apps/chat?prefill=first&send=true');
    rerender(<AppChatStarter app={{ id: 'summarizer' }} />);
    // The new app's input, once its config has loaded.
    await waitFor(() => expect(api.fetchAppDetails).toHaveBeenLastCalledWith('summarizer'));
    await waitFor(() => expect(screen.getByRole('textbox')).toBeInTheDocument());

    await send('hello');

    // Its preferred model is the default, so no `model=` rides along.
    expect(mockNavigate).toHaveBeenLastCalledWith('/apps/summarizer?prefill=hello&send=true');
  } finally {
    api.fetchAppDetails.mockImplementation(() => Promise.resolve(mockApp));
  }
});

it('attaches the projects ticked in its project picker to the chat it starts', async () => {
  mockUserProjects = {
    enabled: true,
    projects: [
      { id: 'prj_case', ownership: 'user', name: 'Case 2026-114', permissions: { isOwner: true } },
      { id: 'policies', ownership: 'admin', name: { en: 'Policies' }, subscribed: true },
      // Comes with an app, not added: not offered.
      { id: 'faq', ownership: 'admin', name: { en: 'FAQ' } }
    ]
  };
  await renderStarter({ pickProjects: true });

  fireEvent.click(screen.getByRole('button', { name: 'Projects for this chat' }));
  expect(screen.queryByRole('option', { name: 'FAQ' })).toBeNull();
  fireEvent.click(screen.getByRole('option', { name: 'Case 2026-114' }));
  fireEvent.click(screen.getByRole('option', { name: 'Policies' }));
  // Ticked, they show as chips beside the input.
  // (This `t` does not interpolate the names.)
  expect(screen.getAllByRole('button', { name: /^Remove .* from this chat$/ })).toHaveLength(2);

  await send('What changed?');

  expect(mockNavigate).toHaveBeenCalledWith(
    '/apps/chat?attachProject=prj_case&attachProject=policies&prefill=What+changed%3F&send=true'
  );
});

it('offers no project picker unless the caller asks for one', async () => {
  mockUserProjects = {
    enabled: true,
    projects: [{ id: 'prj_case', ownership: 'user', name: 'Case', permissions: { isOwner: true } }]
  };
  await renderStarter();
  expect(screen.queryByRole('button', { name: 'Projects for this chat' })).toBeNull();
});

describe('the focus when the message box appears', () => {
  afterEach(() => document.body.replaceChildren());

  it('takes the focus when nobody moved it while the app loaded', async () => {
    await renderStarter();
    expect(screen.getByRole('textbox')).toHaveFocus();
  });

  it('leaves the focus on a control the person moved to while the app loaded', async () => {
    // A project page: "Add documents" reached before the composer has loaded.
    const button = document.createElement('button');
    button.textContent = 'Add documents';
    document.body.appendChild(button);
    render(<AppChatStarter app={{ id: 'chat' }} />);
    button.focus();
    await waitFor(() => expect(screen.getByRole('textbox')).toBeInTheDocument());
    expect(button).toHaveFocus();
  });
});
