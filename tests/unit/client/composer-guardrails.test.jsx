// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The browser check of the content guardrails (#4432, level 1).
 *
 * Pinned here: the composer finds what the server would find (same detector
 * code); masking numbers values per kind and keeps the rest of the text; in
 * active mode a line under the field says what it found and a message with a
 * finding asks first (Edit keeps the text, Send masked sends placeholders,
 * Send anyway sends it and answers the server's question for the same
 * guardrails); in test mode nobody is asked and only a count is reported.
 */
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom';
import { useState } from 'react';
import ChatInput from '../../../client/src/features/chat/components/ChatInput';
import {
  browserRefusalOf,
  addEntityFindings,
  checkComposerText,
  maskText
} from '../../../client/src/features/chat/utils/composerGuardrails';
import { GuardrailPromptProvider } from '../../../client/src/shared/contexts/GuardrailPromptContext';
import {
  BrowserMaskScopeContext,
  restoreForChat,
  resetBrowserMasks
} from '../../../client/src/features/chat/utils/browserMasks';
import { useGuardrailPrompt } from '../../../client/src/shared/contexts/guardrailPromptContextValue';

const mockConfig = { guardrails: [], browserModel: null };
const mockFindEntities = jest.fn();
const mockModel = { load: jest.fn(), retain: jest.fn(), late: jest.fn(), drop: jest.fn() };
const mockReports = [];

jest.mock('../../../client/src/api/endpoints/guardrails', () => ({
  fetchGuardrailClientConfig: jest.fn(async () => ({
    guardrails: mockConfig.guardrails,
    browserModel: mockConfig.browserModel
  })),
  reportGuardrailBrowserEvents: jest.fn(async items => {
    mockReports.push(...items);
  })
}));
// The entity model (#4437); `pii-model.test.jsx` covers the module itself.
jest.mock('../../../client/src/features/chat/utils/piiModel', () => ({
  retainPiiModel: model => {
    mockModel.retain(model);
    return () => {};
  },
  dropUnusedPiiModel: () => mockModel.drop(),
  loadPiiModel: async () => mockModel.load(),
  findEntities: (...args) => mockFindEntities(...args),
  reportLateModel: () => mockModel.late()
}));
jest.mock('react-i18next', () => ({
  useTranslation: () => ({
    i18n: { language: 'en' },
    t: (key, defaultOrOptions, options) => {
      if (key.startsWith('guardrails.kindCounts.')) {
        return `${defaultOrOptions.count} ${key.split('.').pop()}`;
      }
      return typeof defaultOrOptions === 'string'
        ? defaultOrOptions.replace(/{{(\w+)}}/g, (_, name) => options?.[name] ?? '')
        : (defaultOrOptions?.defaultValue ?? key);
    }
  })
}));
jest.mock('../../../client/src/shared/components/Icon', () => ({
  __esModule: true,
  default: ({ name }) => <span data-testid="icon" data-name={name} />
}));
jest.mock('../../../client/src/shared/contexts/UIConfigContext', () => ({
  useUIConfig: () => ({ uiConfig: {} })
}));
jest.mock('../../../client/src/shared/contexts/PlatformConfigContext', () => ({
  usePlatformConfig: () => ({ platformConfig: {} })
}));
jest.mock('../../../client/src/shared/hooks/useFeatureFlags', () => ({
  __esModule: true,
  default: () => ({ isEnabled: () => false, isBothEnabled: () => false })
}));
jest.mock('../../../client/src/shared/hooks/useEstimatedTokenCount.js', () => ({
  useEstimatedTokenCount: () => 0,
  useEstimatedTokensForFragments: () => 0
}));
jest.mock('../../../client/src/features/upload/components', () => ({
  UnifiedUploader: ({ children }) => children,
  CloudStoragePicker: () => null,
  AttachedFilesList: () => null
}));
jest.mock('../../../client/src/features/prompts/hooks/usePromptLauncher', () => () => ({
  launch: async () => null,
  dialog: null
}));
jest.mock('../../../client/src/features/chat/components/WorkflowMentionSearch', () => () => null);
jest.mock('../../../client/src/features/projects/components/ChatProjectChips', () => () => null);
jest.mock('../../../client/src/features/projects/components/ChatProjectPicker', () => ({
  __esModule: true,
  default: () => null,
  useOfferedProjects: () => []
}));
jest.mock('../../../client/src/features/chat/components/command-menu/CommandMenu', () => () => (
  <button type="button">+</button>
));
jest.mock('../../../client/src/features/chat/components/ModelHintBanner', () => () => null);
jest.mock('../../../client/src/features/voice/components', () => ({
  VoiceInputComponent: () => null
}));

const IBAN = 'DE89 3704 0044 0532 0130 00';

const bankDetails = overrides => ({
  id: 'bank-details',
  name: 'Bank details',
  message: 'This message contains bank details.',
  mode: 'active',
  action: 'warn',
  choices: ['edit', 'sendMasked', 'sendAnyway'],
  detectors: [{ type: 'builtin', patterns: ['iban', 'email'] }],
  ...overrides
});

describe('composer guardrail helpers', () => {
  test('find what the server finds, and mask it per kind and value', () => {
    const text = `Pay ${IBAN} or DE89370400440532013000, mail a@b.de, then a@b.de again.`;
    const [result] = checkComposerText(text, [bankDetails()]);
    expect(result.kinds).toEqual({ iban: 2, email: 2 });
    expect(maskText(text, result.findings)).toBe(
      "Pay <pii type='iban' id='1'/> or <pii type='iban' id='2'/>, mail <pii type='email' id='1'/>, then <pii type='email' id='1'/> again."
    );
  });

  test('overlapping findings are masked as their union', () => {
    expect(
      maskText('abcdef', [
        { kind: 'word', start: 0, end: 4 },
        { kind: 'word', start: 2, end: 6 }
      ])
    ).toBe("<pii type='term' id='1'/>");
    expect(
      maskText('x abcdef y', [
        { kind: 'email', start: 2, end: 5 },
        { kind: 'word', start: 4, end: 8 }
      ])
    ).toBe("x <pii type='term' id='1'/> y");
  });

  test('Send masked is not offered when the browser found more than it can list', () => {
    const many = Array.from({ length: 60 }, (_, i) => `p${i}@example.org`).join(' ');
    const [result] = checkComposerText(many, [bankDetails()]);
    expect(result.complete).toBe(false);
    const byId = new Map([['bank-details', bankDetails()]]);
    expect(browserRefusalOf([result], byId).details.maskable).toBeUndefined();
    const [few] = checkComposerText(`mail a@b.de`, [bankDetails()]);
    expect(few.complete).toBe(true);
    expect(browserRefusalOf([few], byId).details.maskable).toBe(true);
  });

  test('a refusal of the browser says which choices all guardrails allow', () => {
    const byId = new Map([
      ['bank-details', bankDetails()],
      ['codenames', bankDetails({ id: 'codenames', action: 'block', choices: ['edit'] })]
    ]);
    const warn = browserRefusalOf([{ id: 'bank-details', kinds: { iban: 1 } }], byId);
    expect(warn.code).toBe('GUARDRAIL_WARNING');
    expect(warn.details).toMatchObject({
      source: 'browser',
      overridable: true,
      maskable: true,
      kinds: { iban: 1 }
    });
    const both = browserRefusalOf(
      [
        { id: 'bank-details', kinds: { iban: 1 } },
        { id: 'codenames', kinds: { word: 1 } }
      ],
      byId
    );
    expect(both.code).toBe('GUARDRAIL_BLOCKED');
    expect(both.details.overridable).toBeUndefined();
    expect(both.details.maskable).toBeUndefined();
  });
});

/** The composer with its own text state, as a page holds it. */
function Composer({ onSubmit, initial = '' }) {
  const [value, setValue] = useState(initial);
  return (
    <ChatInput
      app={{ id: 'desk' }}
      selectedModel="m1"
      value={value}
      onChange={event => setValue(event.target.value)}
      onSubmit={() => onSubmit(value)}
      isProcessing={false}
      onCancel={() => {}}
      showModelSelector={false}
    />
  );
}

/** Answers the server's question as the chat does, to see the pre-approval. */
let askServer = null;
function ServerQuestion() {
  const prompt = useGuardrailPrompt();
  askServer = prompt.ask;
  return null;
}

function renderComposer({ chatId = null, ...props }) {
  return render(
    <BrowserMaskScopeContext value={chatId}>
      <GuardrailPromptProvider>
        <Composer {...props} />
        <ServerQuestion />
      </GuardrailPromptProvider>
    </BrowserMaskScopeContext>
  );
}

const field = () => screen.getByRole('textbox');
const send = () => fireEvent.submit(field().closest('form'));

/**
 * Until the composer has the guardrails: the endpoints module is imported
 * lazily, so the config arrives some ticks after the first render.
 */
async function configLoaded() {
  const { fetchGuardrailClientConfig } = require('../../../client/src/api/endpoints/guardrails');
  await waitFor(() => expect(fetchGuardrailClientConfig).toHaveBeenCalled());
  await act(() => new Promise(resolve => setTimeout(resolve, 0)));
}

/** Until the line under the field shows the findings of the initial text. */
async function findingsShown() {
  await configLoaded();
  await screen.findByTestId('composer-guardrail-findings');
}

beforeEach(() => {
  require('../../../client/src/api/endpoints/guardrails').fetchGuardrailClientConfig.mockClear();
  mockReports.length = 0;
  mockConfig.guardrails = [bankDetails()];
  mockConfig.browserModel = null;
  for (const mock of [mockFindEntities, ...Object.values(mockModel)]) mock.mockReset();
});

test('active mode: a line under the field says what it found while typing', async () => {
  renderComposer({ onSubmit: () => {} });
  fireEvent.change(field(), { target: { value: `Pay ${IBAN} please` } });
  expect(await screen.findByTestId('composer-guardrail-findings')).toHaveTextContent(
    'Looks like: 1 iban'
  );
  fireEvent.change(field(), { target: { value: 'Pay later please' } });
  await waitFor(() =>
    expect(screen.queryByTestId('composer-guardrail-findings')).not.toBeInTheDocument()
  );
});

test('Send masked sends placeholders and reports kinds only', async () => {
  const onSubmit = jest.fn();
  renderComposer({ onSubmit, initial: `Pay ${IBAN} please` });
  await findingsShown();
  send();
  fireEvent.click(await screen.findByTestId('guardrail-send-masked'));
  await waitFor(() =>
    expect(onSubmit).toHaveBeenCalledWith("Pay <pii type='iban' id='1'/> please")
  );
  expect(mockReports).toEqual([
    {
      guardrailId: 'bank-details',
      type: 'masked_in_browser',
      kinds: { iban: 1 },
      appId: 'desk',
      modelId: 'm1'
    }
  ]);
  expect(JSON.stringify(mockReports)).not.toContain('3704');
});

test('Send masked in a chat keeps the values in this tab, so the answer shows them (#4434 Q5)', async () => {
  window.sessionStorage.clear();
  resetBrowserMasks();
  const onSubmit = jest.fn();
  const OTHER = 'GB33 BUKB 2020 1555 5555 55';
  const { unmount } = renderComposer({ onSubmit, chatId: 'chat-1', initial: `Pay ${IBAN} please` });
  await findingsShown();
  send();
  fireEvent.click(await screen.findByTestId('guardrail-send-masked'));
  await waitFor(() =>
    expect(onSubmit).toHaveBeenCalledWith("Pay <pii type='iban' id='1'/> please")
  );
  unmount();
  // The next message of the chat numbers on, and the same value keeps its placeholder.
  renderComposer({ onSubmit, chatId: 'chat-1', initial: `${OTHER} and ${IBAN}` });
  await findingsShown();
  send();
  fireEvent.click(await screen.findByTestId('guardrail-send-masked'));
  await waitFor(() =>
    expect(onSubmit).toHaveBeenCalledWith("<pii type='iban' id='2'/> and <pii type='iban' id='1'/>")
  );
  expect(
    restoreForChat('Paid <pii type=\'iban\' id=\'1\'/>; <pii type="IBAN" id="2" /> next.', 'chat-1')
  ).toBe(`Paid ${IBAN}; ${OTHER} next.`);
  // Another chat knows none of them; the server never got them.
  expect(restoreForChat("Paid <pii type='iban' id='1'/>", 'chat-2')).toBe(
    "Paid <pii type='iban' id='1'/>"
  );
  expect(JSON.stringify(onSubmit.mock.calls)).not.toContain('3704');
  // A reload of the tab reads them back.
  resetBrowserMasks();
  expect(restoreForChat("<pii type='iban' id='1'/>", 'chat-1')).toBe(IBAN);
});

test('Edit keeps the text and sends nothing', async () => {
  const onSubmit = jest.fn();
  renderComposer({ onSubmit, initial: `Pay ${IBAN} please` });
  await findingsShown();
  send();
  fireEvent.click(await screen.findByTestId('guardrail-edit'));
  await waitFor(() => expect(mockReports.map(report => report.type)).toEqual(['edited']));
  expect(onSubmit).not.toHaveBeenCalled();
  expect(field()).toHaveValue(`Pay ${IBAN} please`);
});

test('Send anyway sends the text and answers the server for the same guardrail', async () => {
  mockConfig.guardrails = [bankDetails({ reasonRequired: true })];
  const onSubmit = jest.fn();
  renderComposer({ onSubmit, initial: `Pay ${IBAN} please` });
  await findingsShown();
  send();
  fireEvent.change(await screen.findByTestId('guardrail-reason'), {
    target: { value: 'Customer asked' }
  });
  fireEvent.click(screen.getByTestId('guardrail-send-anyway'));
  await waitFor(() => expect(onSubmit).toHaveBeenCalledWith(`Pay ${IBAN} please`));

  // The server warns about the same guardrail: no second dialog.
  let answer;
  await act(async () => {
    answer = await askServer({
      code: 'GUARDRAIL_WARNING',
      details: {
        guardrails: [{ id: 'bank-details' }],
        overridable: true,
        reasonRequired: true,
        confirmation: 'token'
      },
      text: `Pay ${IBAN} please`
    });
  });
  expect(answer).toEqual({ choice: 'sendAnyway', reason: 'Customer asked' });
  expect(screen.queryByTestId('guardrail-warning-dialog')).not.toBeInTheDocument();

  // Another message (files alone, say) is asked about as usual.
  let other;
  await act(async () => {
    other = askServer({
      code: 'GUARDRAIL_WARNING',
      details: { guardrails: [{ id: 'bank-details' }], overridable: true, confirmation: 't2' },
      text: ''
    });
  });
  expect(screen.getByTestId('guardrail-warning-dialog')).toBeInTheDocument();
  fireEvent.click(screen.getByTestId('guardrail-edit'));
  await expect(other).resolves.toEqual({ choice: 'edit' });
});

test('test mode asks nobody and only reports what it would have warned about', async () => {
  mockConfig.guardrails = [bankDetails({ mode: 'test' })];
  const onSubmit = jest.fn();
  renderComposer({ onSubmit, initial: `Pay ${IBAN} please` });
  await configLoaded();
  send();
  await waitFor(() => expect(onSubmit).toHaveBeenCalledWith(`Pay ${IBAN} please`));
  expect(screen.queryByTestId('guardrail-warning-dialog')).not.toBeInTheDocument();
  expect(screen.queryByTestId('composer-guardrail-findings')).not.toBeInTheDocument();
  await waitFor(() =>
    expect(mockReports).toEqual([
      expect.objectContaining({ guardrailId: 'bank-details', type: 'browser_would_warn' })
    ])
  );
});

test('the same question from several chats at once gets one dialog and one answer', async () => {
  renderComposer({ onSubmit: () => {} });
  const question = {
    code: 'GUARDRAIL_WARNING',
    details: { guardrails: [{ id: 'bank-details' }], overridable: true, confirmation: 'token' }
  };
  let first;
  let second;
  await act(async () => {
    first = askServer(question);
    second = askServer({ ...question, details: { ...question.details, confirmation: 'other' } });
  });
  expect(screen.getAllByTestId('guardrail-warning-dialog')).toHaveLength(1);
  fireEvent.click(screen.getByTestId('guardrail-send-anyway'));
  await expect(first).resolves.toEqual({ choice: 'sendAnyway', reason: '' });
  await expect(second).resolves.toEqual({ choice: 'sendAnyway', reason: '' });
});

describe('with the entity model in the browser (#4437)', () => {
  const NAME = 'Anna Berg';
  const people = () => bankDetails({ id: 'people', entities: { kinds: ['name'] } });
  const findName = async text => {
    const start = text.indexOf(NAME);
    const found = start < 0 ? [] : [{ kind: 'name', start, end: start + NAME.length, score: 0.9 }];
    return { found, complete: true };
  };

  beforeEach(() => {
    mockConfig.guardrails = [people()];
    mockConfig.browserModel = { id: 'tiny', version: 'v1', files: [], settings: {} };
    mockFindEntities.mockImplementation(findName);
  });

  test('loads when the person clicks into the field, not with the page', async () => {
    renderComposer({ onSubmit: () => {} });
    await configLoaded();
    fireEvent.focus(field());
    expect(mockModel.load).not.toHaveBeenCalled();
    fireEvent.pointerDown(field());
    await waitFor(() => expect(mockModel.load).toHaveBeenCalledTimes(1));
  });

  test('is not loaded where no guardrail uses it', async () => {
    mockConfig.guardrails = [bankDetails()];
    mockConfig.browserModel = null;
    renderComposer({ onSubmit: () => {}, initial: `Pay ${IBAN}` });
    await findingsShown();
    expect(mockModel.retain).not.toHaveBeenCalled();
    expect(mockFindEntities).not.toHaveBeenCalled();
    // Loaded for another app before: it ends at once.
    expect(mockModel.drop).toHaveBeenCalled();
  });

  test('names count with what the patterns find, and Send masked replaces both', async () => {
    const onSubmit = jest.fn();
    renderComposer({ onSubmit, initial: `Pay ${NAME} at ${IBAN}` });
    await findingsShown();
    await waitFor(() =>
      expect(screen.getByTestId('composer-guardrail-findings')).toHaveTextContent('1 name')
    );
    expect(screen.getByTestId('composer-guardrail-findings')).toHaveTextContent('1 iban');
    send();
    fireEvent.click(await screen.findByTestId('guardrail-send-masked'));
    await waitFor(() =>
      expect(onSubmit).toHaveBeenCalledWith(
        "Pay <pii type='name' id='1'/> at <pii type='iban' id='1'/>"
      )
    );
    expect(mockReports[0].kinds).toEqual({ iban: 1, name: 1 });
    expect(JSON.stringify(mockReports)).not.toContain('Anna');
  });

  test('a message sent before the model has read it goes on with the patterns, and is counted', async () => {
    mockFindEntities.mockResolvedValue({ found: [], complete: false });
    const onSubmit = jest.fn();
    renderComposer({ onSubmit, initial: `Ask ${NAME}` });
    await configLoaded();
    send();
    await waitFor(() => expect(onSubmit).toHaveBeenCalledWith(`Ask ${NAME}`));
    expect(mockFindEntities).toHaveBeenCalledWith(`Ask ${NAME}`, { waitMs: 500 });
    expect(mockModel.late).toHaveBeenCalled();
  });

  test('Send masked is not offered while the model has not read all of the text', async () => {
    mockFindEntities.mockImplementation(async text => ({
      ...(await findName(text)),
      complete: false,
      unread: true
    }));
    renderComposer({ onSubmit: jest.fn(), initial: `Ask ${NAME} and another person` });
    await findingsShown();
    send();
    expect(await screen.findByTestId('guardrail-warning-dialog')).toBeInTheDocument();
    expect(screen.queryByTestId('guardrail-send-masked')).not.toBeInTheDocument();
  });

  test('nor when a guardrail beside it still waits for the model', async () => {
    mockConfig.guardrails = [bankDetails(), { ...people(), detectors: [] }];
    mockFindEntities.mockResolvedValue({ found: [], complete: false, unread: true });
    renderComposer({ onSubmit: jest.fn(), initial: `Pay ${NAME} at ${IBAN}` });
    await findingsShown();
    send();
    expect(await screen.findByTestId('guardrail-warning-dialog')).toBeInTheDocument();
    expect(screen.queryByTestId('guardrail-send-masked')).not.toBeInTheDocument();
  });

  test('overlapping finds of one kind are one, however many there are', () => {
    const add = (entities, text = 'Anna Berg') =>
      addEntityFindings([], text, entities, [people()])[0];
    const name = (start, end) => ({ kind: 'name', start, end });
    expect(add([name(0, 4), name(5, 9), name(0, 9)]).kinds).toEqual({ name: 1 });
    const many = Array.from({ length: 20_000 }, (_, i) => name(i * 5, i * 5 + 4));
    const started = performance.now();
    expect(add(many, 'Anna '.repeat(20_000)).kinds).toEqual({ name: 20_000 });
    expect(performance.now() - started).toBeLessThan(1000);
  });

  test('a name masked before in this chat is found again without the model', async () => {
    resetBrowserMasks();
    const onSubmit = jest.fn();
    const { unmount } = renderComposer({ chatId: 'c1', onSubmit, initial: `Ask ${NAME}` });
    await findingsShown();
    send();
    fireEvent.click(await screen.findByTestId('guardrail-send-masked'));
    await waitFor(() => expect(onSubmit).toHaveBeenCalledWith("Ask <pii type='name' id='1'/>"));
    unmount();
    mockFindEntities.mockResolvedValue({ found: [], complete: true });
    renderComposer({ chatId: 'c1', onSubmit, initial: `And ${NAME}, not ${NAME}er` });
    await findingsShown();
    send();
    fireEvent.click(await screen.findByTestId('guardrail-send-masked'));
    await waitFor(() =>
      expect(onSubmit).toHaveBeenCalledWith(`And <pii type='name' id='1'/>, not ${NAME}er`)
    );
  });
});
