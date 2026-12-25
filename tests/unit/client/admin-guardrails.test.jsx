// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Admin → Guardrails and Usage Reports → Safety (#4432 slice 3).
 *
 * Pinned here: the list shows each guardrail with its hits of 7 days; turning
 * on a guardrail that blocks asks first and saves with the revision it read;
 * turning one off or on in observe mode saves at once; Try it marks each hit
 * without overlaps; a guardrail is sent without empty languages; the Safety
 * tab shows the counts and links an event to its request; the request log
 * marks a call a guardrail fired on and links back.
 */
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import '@testing-library/jest-dom';
import { MemoryRouter } from 'react-router-dom';
import AdminGuardrailsPage from '../../../client/src/features/admin/pages/AdminGuardrailsPage';
import SafetyPanel from '../../../client/src/features/admin/components/usage/SafetyPanel';
import RequestLog from '../../../client/src/features/admin/components/usage/RequestLog';
import GuardrailForm from '../../../client/src/features/admin/components/guardrails/GuardrailForm';
import { segmentsOf } from '../../../client/src/features/admin/components/guardrails/GuardrailTryIt';
import { foundCounts } from '../../../client/src/features/chat/utils/guardrailText';
import {
  modeSwitchText,
  overrideModeOf,
  toSaveable,
  toTestable
} from '../../../client/src/features/admin/components/guardrails/guardrailUi';
import {
  fetchGuardrails,
  fetchGuardrailTemplates,
  saveGuardrail
} from '../../../client/src/api/guardrailsAdminApi';
import { fetchEntityModels } from '../../../client/src/api/entityModelsAdminApi';
import {
  fetchGuardrailEvents,
  fetchGuardrailSummary,
  fetchUsageCalls
} from '../../../client/src/api/usageReportsAdminApi';

jest.mock('../../../client/src/api/entityModelsAdminApi', () => ({
  ...jest.requireActual('../../../client/src/api/entityModelsAdminApi'),
  fetchEntityModels: jest.fn(async () => [])
}));
let mockFlags = {};
jest.mock('../../../client/src/shared/hooks/useFeatureFlags', () => ({
  __esModule: true,
  default: () => ({ isEnabled: (id, fallback) => mockFlags[id] ?? fallback })
}));

jest.mock('react-i18next', () => {
  const interpolate = (text, values = {}) =>
    String(text).replace(/{{(\w+)}}/g, (_, name) => String(values[name] ?? ''));
  return {
    useTranslation: () => ({
      t: (key, fallback, values) =>
        typeof fallback === 'string'
          ? interpolate(fallback, values)
          : interpolate(fallback?.defaultValue || key, fallback),
      i18n: { language: 'en' }
    })
  };
});
jest.mock('../../../client/src/shared/components/Icon', () => ({
  __esModule: true,
  default: () => null
}));
jest.mock('../../../client/src/api/guardrailsAdminApi', () => ({
  fetchGuardrails: jest.fn(),
  fetchGuardrailTemplates: jest.fn(),
  saveGuardrail: jest.fn(),
  deleteGuardrail: jest.fn(),
  testGuardrail: jest.fn()
}));
jest.mock('../../../client/src/api/usageReportsAdminApi', () => ({
  fetchGuardrailSummary: jest.fn(),
  fetchGuardrailEvents: jest.fn(),
  fetchUsageCalls: jest.fn()
}));
jest.mock('../../../client/src/api/guardrailEvalAdminApi', () => ({
  fetchLastEvalResult: jest.fn(() => Promise.resolve(null)),
  fetchLastEvalResults: jest.fn(() => Promise.resolve({}))
}));
jest.mock('../../../client/src/api/adminApi', () => ({
  getAdminApiErrorMessage: error => error?.message || 'error',
  listCredentials: jest.fn(() =>
    Promise.resolve([
      { id: 'dlp-bearer', type: 'bearer', name: 'DLP sign-in' },
      { id: 'dlp-hmac', type: 'secret', name: 'DLP signing' }
    ])
  )
}));
jest.mock('../../../client/src/features/admin/components/usage/ChartSlot', () => ({
  __esModule: true,
  default: () => <div data-testid="chart" />
}));

const flush = () =>
  act(async () => {
    for (let i = 0; i < 10; i++) await Promise.resolve();
  });

const secrets = {
  id: 'installation-secrets',
  name: { en: 'Secrets of this installation' },
  enabled: false,
  stages: ['input', 'output'],
  detectors: [{ type: 'secrets' }],
  action: 'block',
  message: { en: 'No keys.' },
  appliesTo: { platform: true }
};
const personal = {
  id: 'personal-data',
  name: { en: 'Personal data' },
  enabled: true,
  stages: ['input'],
  detectors: [{ type: 'builtin', patterns: ['iban'] }],
  action: 'observe',
  message: { en: 'Personal data.' },
  appliesTo: { platform: true },
  browser: { enabled: true, mode: 'test' }
};

const row = (key, over = {}) => ({
  key,
  events: 0,
  blocked: 0,
  warned: 0,
  observed: 0,
  overridden: 0,
  errors: 0,
  people: 0,
  ...over
});

beforeEach(() => {
  jest.clearAllMocks();
  fetchEntityModels.mockResolvedValue([]);
  fetchGuardrails.mockResolvedValue({ items: [secrets, personal], etag: '"r1"' });
  fetchGuardrailTemplates.mockResolvedValue([]);
  saveGuardrail.mockResolvedValue({ guardrail: {}, etag: '"r2"' });
  fetchGuardrailSummary.mockResolvedValue({
    byGuardrail: [
      row('personal-data', { events: 12, observed: 12, people: 4 }),
      row('installation-secrets', { events: 3, observed: 3, people: 2 })
    ]
  });
});

describe('Admin → Guardrails list', () => {
  test('shows each guardrail with its hits and what an observing one recorded', async () => {
    render(
      <MemoryRouter>
        <AdminGuardrailsPage />
      </MemoryRouter>
    );
    await flush();
    const personalRow = screen.getByTestId('guardrail-row-personal-data');
    expect(within(personalRow).getByText('Personal data')).toBeInTheDocument();
    expect(within(personalRow).getByText(/12 messages of 4 people/)).toBeInTheDocument();
    expect(within(personalRow).getByText(/Recorded 12 messages/)).toBeInTheDocument();
    expect(within(personalRow).getByText('Review hits').closest('a')).toHaveAttribute(
      'href',
      '/admin/usage?tab=safety&f_guardrail=personal-data'
    );
    const secretsRow = screen.getByTestId('guardrail-row-installation-secrets');
    expect(within(secretsRow).getByText('Off')).toBeInTheDocument();
    expect(within(secretsRow).getByText('Turn on in observe mode')).toBeInTheDocument();
  });

  test('turning on a guardrail that blocks asks first, with its hits, and saves with the revision', async () => {
    render(
      <MemoryRouter>
        <AdminGuardrailsPage />
      </MemoryRouter>
    );
    await flush();
    const secretsRow = screen.getByTestId('guardrail-row-installation-secrets');
    fireEvent.click(within(secretsRow).getByRole('switch'));
    expect(saveGuardrail).not.toHaveBeenCalled();
    expect(screen.getByText('Start blocking messages?')).toBeInTheDocument();
    expect(screen.getByText(/would have blocked 3 messages of 2 people/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Save and apply' }));
    await flush();
    expect(saveGuardrail).toHaveBeenCalledWith(
      'installation-secrets',
      expect.objectContaining({ enabled: true, action: 'block' }),
      '"r1"'
    );
  });

  test('without usage tracking the dialog says the impact is unknown', async () => {
    fetchGuardrailSummary.mockResolvedValueOnce({ recording: false, byGuardrail: [] });
    render(
      <MemoryRouter>
        <AdminGuardrailsPage />
      </MemoryRouter>
    );
    await flush();
    const secretsRow = screen.getByTestId('guardrail-row-installation-secrets');
    fireEvent.click(within(secretsRow).getByRole('switch'));
    expect(screen.getByText(/could not be loaded/)).toBeInTheDocument();
  });

  test('turning one off, or on in observe mode, saves at once', async () => {
    render(
      <MemoryRouter>
        <AdminGuardrailsPage />
      </MemoryRouter>
    );
    await flush();
    fireEvent.click(within(screen.getByTestId('guardrail-row-personal-data')).getByRole('switch'));
    await flush();
    expect(saveGuardrail).toHaveBeenLastCalledWith(
      'personal-data',
      expect.objectContaining({ enabled: false }),
      '"r1"'
    );
    fireEvent.click(screen.getByText('Turn on in observe mode'));
    await flush();
    expect(saveGuardrail).toHaveBeenLastCalledWith(
      'installation-secrets',
      expect.objectContaining({ enabled: true, action: 'observe' }),
      '"r1"'
    );
  });
});

describe('guardrail form helpers', () => {
  test('Try it cuts the sample at the findings and skips overlaps', () => {
    const text = 'mail max@example.com and DE89 3704';
    const segments = segmentsOf(text, [
      { kind: 'iban', start: 25, end: 34 },
      { kind: 'email', start: 5, end: 20 },
      { kind: 'phone', start: 27, end: 34 }
    ]);
    expect(segments.map(segment => [segment.text, segment.finding?.kind || null])).toEqual([
      ['mail ', null],
      ['max@example.com', 'email'],
      [' and ', null],
      ['DE89 3704', 'iban']
    ]);
  });

  test('a guardrail is sent without empty languages, empty lists or unused settings', () => {
    const saved = toSaveable({
      ...personal,
      name: { en: ' Personal data ', de: '' },
      stages: ['output'],
      scope: ['userMessage'],
      action: 'block',
      warnChoices: ['edit'],
      override: { allowed: false, groups: ['x'], reasonRequired: true },
      appliesTo: { platform: false, models: [], apps: ['chat'], groups: [] },
      detectors: [{ type: 'wordlist', label: 'w', words: [' a ', '', 'b'] }]
    });
    expect(saved.name).toEqual({ en: 'Personal data' });
    expect(saved).not.toHaveProperty('scope');
    expect(saved).not.toHaveProperty('warnChoices');
    expect(saved.override).toEqual({ allowed: false });
    expect(saved.appliesTo).toEqual({ apps: ['chat'] });
    expect(saved.detectors[0].words).toEqual(['a', 'b']);
  });

  test('a guardrail on tool calls keeps its tools and, when it masks arguments, restoreFor', () => {
    const saved = toSaveable({
      ...personal,
      action: 'mask',
      stages: ['toolArguments', 'output'],
      restoreFor: [' mcp:crm:* ', ''],
      appliesTo: { platform: true, tools: ['mcp:**', ' '] }
    });
    expect(saved.stages).toEqual(['toolArguments']);
    expect(saved.restoreFor).toEqual(['mcp:crm:*']);
    expect(saved.appliesTo).toEqual({ platform: true, tools: ['mcp:**'] });
    // Without a tool stage, tools and restoreFor go.
    const plain = toSaveable({
      ...personal,
      action: 'block',
      stages: ['input'],
      restoreFor: ['mcp:crm:*'],
      appliesTo: { platform: true, tools: ['mcp:**'] }
    });
    expect(plain).not.toHaveProperty('restoreFor');
    expect(plain.appliesTo).toEqual({ platform: true });
  });

  test('a guardrail without the stage input is saved with the browser check off', () => {
    const saved = toSaveable({
      ...personal,
      action: 'observe',
      stages: ['output'],
      browser: { enabled: true, mode: 'active' }
    });
    expect(saved.browser.enabled).toBe(false);
  });

  test('a built-in pattern shows its rule and copies its regex into an own pattern', () => {
    const onChange = jest.fn();
    render(
      <GuardrailForm
        value={personal}
        onChange={onChange}
        isNew={false}
        choices={{ apps: [], models: [], groups: {} }}
      />
    );
    const rule = screen.getByTestId('guardrail-rule-deVatId');
    expect(within(rule).getByText(/DE \?/)).toBeInTheDocument();
    fireEvent.click(within(rule).getByRole('button', { name: 'Copy as own pattern' }));
    const next = onChange.mock.calls.at(-1)[0];
    const copy = next.detectors.at(-1);
    expect(copy).toMatchObject({ type: 'regex', label: 'own_deVatId' });
    expect(new RegExp(copy.pattern).test('USt-IdNr. DE136695976')).toBe(true);
    // The provider key rule is longer than an own pattern may be.
    const keys = screen.getByTestId('guardrail-rule-providerKey');
    expect(within(keys).getByRole('button', { name: 'Copy as own pattern' })).toBeDisabled();
  });

  test('the tool fields show for a tool stage and test a tool id', () => {
    const onChange = jest.fn();
    render(
      <GuardrailForm
        value={{
          ...personal,
          action: 'mask',
          stages: ['toolArguments'],
          appliesTo: { platform: true, tools: ['mcp:crm:*'] }
        }}
        onChange={onChange}
        isNew={false}
        choices={{ apps: [], models: [], groups: {} }}
      />
    );
    const fields = screen.getByTestId('guardrail-tool-fields');
    fireEvent.change(within(fields).getByPlaceholderText('mcp:crm:send_mail'), {
      target: { value: 'mcp:crm:send_mail' }
    });
    expect(screen.getByTestId('guardrail-tools-tester-result')).toHaveTextContent(
      'Yes, by the pattern mcp:crm:*.'
    );
    fireEvent.change(within(fields).getByPlaceholderText('mcp:crm:send_mail'), {
      target: { value: 'tool:webSearch' }
    });
    expect(screen.getByTestId('guardrail-tools-tester-result')).toHaveTextContent(
      'No: none of the patterns matches.'
    );
    // A guardrail that masks arguments names the outside tools that keep the real values.
    expect(
      within(fields).getByText('Tools outside iHub that still get the real values')
    ).toBeInTheDocument();
  });

  test('the tester says when a tool keeps its real values, and a bad pattern is explained', () => {
    render(
      <GuardrailForm
        value={{
          ...personal,
          action: 'mask',
          stages: ['toolArguments'],
          appliesTo: { platform: true, tools: ['mcp:crm:*', 'crm:*'] },
          restoreFor: ['mcp:crm:*']
        }}
        onChange={jest.fn()}
        isNew={false}
        choices={{ apps: [], models: [], groups: {} }}
      />
    );
    const fields = screen.getByTestId('guardrail-tool-fields');
    fireEvent.change(within(fields).getByPlaceholderText('mcp:crm:send_mail'), {
      target: { value: 'mcp:crm:send_mail' }
    });
    expect(screen.getByTestId('guardrail-tools-tester-result')).toHaveTextContent(
      'But nothing is masked for it, because mcp:crm:* names it'
    );
    expect(within(fields).getByText(/"crm:\*" must start with one of/)).toBeInTheDocument();
  });

  test('a masking guardrail checks only what is sent and has no Send anyway', () => {
    const saved = toSaveable({
      ...personal,
      action: 'mask',
      stages: ['input', 'output'],
      warnChoices: ['edit'],
      override: { allowed: true },
      browser: { enabled: true },
      restore: false,
      nonText: 'block'
    });
    expect(saved.stages).toEqual(['input']);
    expect(saved).not.toHaveProperty('warnChoices');
    expect(saved).not.toHaveProperty('override');
    expect(saved.browser?.enabled).not.toBe(true);
    expect(saved.restore).toBe(false);
    expect(saved.nonText).toBe('block');
    const blocking = toSaveable({ ...personal, action: 'block', restore: false, nonText: 'block' });
    expect(blocking).not.toHaveProperty('restore');
    expect(blocking).not.toHaveProperty('nonText');
    const noStage = toSaveable({
      ...personal,
      action: 'mask',
      stages: [],
      scope: ['systemPrompt']
    });
    expect(noStage.stages).toEqual(['input']);
    expect(noStage.scope).toEqual(['systemPrompt']);
  });

  test('the switch dialog explains masking', () => {
    const t = (key, fallback) =>
      typeof fallback === 'string' ? fallback : fallback?.defaultValue || key;
    const text = modeSwitchText({
      next: { ...personal, action: 'mask' },
      stats: { events: 3, people: 2 },
      t
    });
    expect(text.title).toMatch(/mask/i);
  });

  test('"Only these groups" with no group picked lets nobody send anyway', () => {
    const saved = toSaveable({
      ...personal,
      action: 'warn',
      override: { allowed: true, groups: [] }
    });
    expect(saved.override).toEqual({ allowed: false });
  });

  test('removing the last group keeps "Only these groups" chosen', () => {
    expect(overrideModeOf({ allowed: true, groups: ['sales'] })).toBe('groups');
    expect(overrideModeOf({ allowed: true, groups: [] })).toBe('groups');
    expect(overrideModeOf({ allowed: true })).toBe('yes');
    expect(overrideModeOf({ allowed: false, groups: ['sales'] })).toBe('no');
    expect(overrideModeOf(undefined)).toBe('no');
  });

  test('Try it sends a draft without name, message or place with placeholders', () => {
    const sent = toTestable({
      ...personal,
      id: 'draft',
      name: { en: ' ' },
      message: {},
      appliesTo: { platform: false, models: [], apps: [], groups: [] }
    });
    expect(sent.id).toBeUndefined();
    expect(sent.name.en).toBeTruthy();
    expect(sent.message.en).toBeTruthy();
    expect(sent.appliesTo).toEqual({ platform: true });
    expect(sent.detectors).toEqual(personal.detectors);
    const german = toTestable({
      ...personal,
      name: { en: '', de: 'Test' },
      message: { de: 'Nein' }
    });
    expect(german.name).toEqual({ en: 'Test', de: 'Test' });
    expect(german.message).toEqual({ en: 'Nein', de: 'Nein' });
  });

  test('the switch dialog says the impact is unknown when the counts are not loaded', () => {
    const t = (key, fallback) =>
      typeof fallback === 'string' ? fallback : fallback?.defaultValue || key;
    const next = { ...personal, action: 'block' };
    expect(modeSwitchText({ next, stats: null, t }).message).toMatch(/could not be loaded/);
    expect(modeSwitchText({ next, stats: { events: 0, people: 0 }, t }).message).toMatch(
      /found nothing/
    );
  });
});

describe('Usage Reports → Safety', () => {
  const state = {
    range: '7d',
    rangeParams: { range: '7d' },
    safety: { guardrail: '', action: '', requestId: '' },
    update: jest.fn()
  };

  test('shows the counts against the previous period and links an event to its request', async () => {
    fetchGuardrailSummary.mockResolvedValue({
      granularity: 'day',
      totals: {
        events: 5,
        blocked: 1,
        warned: 0,
        observed: 3,
        overridden: 0,
        errors: 1,
        people: 2
      },
      previous: {
        events: 2,
        blocked: 0,
        warned: 0,
        observed: 2,
        overridden: 0,
        errors: 0,
        people: 1
      },
      series: [{ t: '2026-12-19T00:00:00.000Z', block: 1, warn: 0, observe: 3, error: 1 }],
      byGuardrail: [row('personal-data', { events: 4, observed: 3, errors: 1, people: 2 })],
      byApp: [row('chat', { events: 5 })],
      byModel: [],
      bySurface: [],
      byKind: [row('iban', { events: 3 })],
      browser: {
        wouldWarn: 7,
        masked: 2,
        edited: 1,
        people: 3,
        model: { loaded: 12, failed: 1, skipped: 4, late: 2 }
      }
    });
    fetchGuardrailEvents.mockResolvedValue({
      items: [
        {
          id: 'd:1',
          ts: new Date().toISOString(),
          type: 'hit',
          guardrailId: 'installation-secrets',
          action: 'block',
          stage: 'output',
          kinds: { secret: 1 },
          requestId: 'req-1'
        },
        {
          id: 'd:0',
          ts: new Date().toISOString(),
          type: 'hit',
          guardrailId: 'installation-secrets',
          action: 'block',
          stage: 'input',
          kinds: { secret: 1 },
          requestId: null
        }
      ],
      nextCursor: null
    });
    render(
      <MemoryRouter>
        <SafetyPanel state={state} />
      </MemoryRouter>
    );
    await flush();
    expect(within(screen.getByTestId('safety-kpi-events')).getByText('5')).toBeInTheDocument();
    // The browser check: what it would have warned about, and what people did.
    expect(
      within(screen.getByTestId('safety-browser-wouldWarn')).getByText('7')
    ).toBeInTheDocument();
    expect(within(screen.getByTestId('safety-browser-masked')).getByText('2')).toBeInTheDocument();
    expect(screen.getByTestId('safety-browser-model')).toHaveTextContent(
      'loaded 12 times, failed 1 times, skipped 4 times. 2 messages'
    );
    expect(
      within(screen.getByTestId('safety-guardrails')).getByText('Personal data')
    ).toBeInTheDocument();
    const events = screen.getByTestId('safety-events');
    expect(
      within(events).getAllByRole('cell', { name: 'Secrets of this installation' })
    ).toHaveLength(2);
    expect(within(events).getByText('Refused before the model call')).toBeInTheDocument();
    expect(fetchGuardrailEvents).toHaveBeenCalledWith(
      expect.objectContaining({ range: '7d', limit: 50 })
    );
    fireEvent.click(within(events).getByText('Open request'));
    expect(state.update).toHaveBeenCalledWith(
      expect.objectContaining({ tab: 'requests', f_request: 'req-1' })
    );
  });
});

describe('Check service (#4434 slice 3)', () => {
  const choices = { apps: [], models: [], groups: {} };
  const dlp = {
    ...personal,
    id: 'company-dlp',
    action: 'block',
    browser: undefined,
    detectors: [{ type: 'webhook', url: 'https://dlp.example.internal/check' }]
  };

  test('a check service is sent without empty fields', () => {
    const saved = toSaveable({
      ...dlp,
      detectors: [
        {
          type: 'webhook',
          url: '  https://dlp.example.internal/check ',
          credentialRef: '',
          signingCredentialRef: 'dlp-hmac',
          timeoutMs: undefined,
          includeUser: false
        }
      ]
    });
    expect(saved.detectors).toEqual([
      {
        type: 'webhook',
        url: 'https://dlp.example.internal/check',
        signingCredentialRef: 'dlp-hmac'
      }
    ]);
  });

  test('adds a check service, and then offers neither answers nor masking', async () => {
    const onChange = jest.fn();
    const inRouter = value => (
      <MemoryRouter>
        <GuardrailForm value={value} onChange={onChange} isNew={false} choices={choices} />
      </MemoryRouter>
    );
    const { rerender } = render(inRouter(personal));
    fireEvent.click(screen.getByText('Add a check service'));
    expect(onChange).toHaveBeenLastCalledWith(
      expect.objectContaining({
        detectors: [
          { type: 'builtin', patterns: ['iban'] },
          { type: 'webhook', url: '' }
        ]
      })
    );
    rerender(inRouter(dlp));
    await flush();
    const detector = screen.getByTestId('guardrail-webhook-detector');
    expect(within(detector).getByLabelText('Address')).toHaveValue(
      'https://dlp.example.internal/check'
    );
    expect(within(detector).getByLabelText('Sign in with')).toBeInTheDocument();
    expect(screen.getByRole('checkbox', { name: /^output/ })).toBeDisabled();
    expect(screen.getByRole('radio', { name: /^mask/ })).toBeDisabled();
    expect(screen.getByRole('radio', { name: /^block/ })).not.toBeDisabled();
    fireEvent.change(within(detector).getByLabelText('Address'), {
      target: { value: 'http://dlp.example.internal/check' }
    });
    expect(onChange).toHaveBeenLastCalledWith(
      expect.objectContaining({
        detectors: [{ type: 'webhook', url: 'http://dlp.example.internal/check' }]
      })
    );
  });

  test('says when an address would send the text in clear text', async () => {
    render(
      <MemoryRouter>
        <GuardrailForm
          value={{
            ...dlp,
            detectors: [{ type: 'webhook', url: 'http://dlp.example.internal/check' }]
          }}
          onChange={() => {}}
          isNew={false}
          choices={choices}
        />
      </MemoryRouter>
    );
    await flush();
    expect(
      screen.getByText('Use an https address. Plain http works only for this machine (localhost).')
    ).toBeInTheDocument();
  });

  test('switches the browser check off when only server detectors are left', async () => {
    const onChange = jest.fn();
    render(
      <MemoryRouter>
        <GuardrailForm
          value={{
            ...personal,
            detectors: [
              { type: 'builtin', patterns: ['iban'] },
              { type: 'webhook', url: 'https://dlp.example.internal/check' }
            ]
          }}
          onChange={onChange}
          isNew={false}
          choices={choices}
        />
      </MemoryRouter>
    );
    await flush();
    fireEvent.click(screen.getByRole('checkbox', { name: /^iban/ }));
    expect(onChange).toHaveBeenLastCalledWith(
      expect.objectContaining({
        detectors: [{ type: 'webhook', url: 'https://dlp.example.internal/check' }],
        browser: { enabled: false, mode: 'test' }
      })
    );
  });

  test('offers no fourth check service', async () => {
    render(
      <MemoryRouter>
        <GuardrailForm
          value={{
            ...dlp,
            detectors: ['one', 'two', 'three'].map(name => ({
              type: 'webhook',
              url: `https://${name}.example.internal/check`
            }))
          }}
          onChange={() => {}}
          isNew={false}
          choices={choices}
        />
      </MemoryRouter>
    );
    await flush();
    expect(screen.getByText('Add a check service').closest('button')).toBeDisabled();
    expect(screen.getByText('A guardrail asks at most 3 check services.')).toBeInTheDocument();
  });

  test('is not offered for a guardrail that checks answers', () => {
    render(
      <GuardrailForm
        value={{ ...personal, stages: ['input', 'output'] }}
        onChange={() => {}}
        isNew={false}
        choices={choices}
      />
    );
    expect(screen.getByText('Add a check service').closest('button')).toBeDisabled();
    expect(
      screen.getByText(
        'A check service works with Observe, Warn or Block, on messages and tools, not on answers.'
      )
    ).toBeInTheDocument();
  });
});

describe('Model check (#4435)', () => {
  test('a guardrail with a model check never refuses on a failed check', async () => {
    const onChange = jest.fn();
    const empty = { ...personal, detectors: [], onError: 'closed', browser: undefined };
    const inRouter = value => (
      <MemoryRouter>
        <GuardrailForm
          value={value}
          onChange={onChange}
          isNew={false}
          choices={{ apps: [], models: [], groups: {} }}
        />
      </MemoryRouter>
    );
    const { rerender } = render(inRouter(empty));
    fireEvent.click(screen.getByTestId('guardrail-add-model-check'));
    const added = onChange.mock.calls.at(-1)[0];
    expect(added).toEqual(expect.objectContaining({ action: 'observe', onError: 'open' }));
    rerender(inRouter(added));
    await flush();
    expect(screen.getByRole('radio', { name: /^Refuse the message/ })).toBeDisabled();
    expect(screen.getByRole('radio', { name: /^Let the message through/ })).toBeChecked();
  });
});

describe('Check in the browser', () => {
  const choices = { apps: [], models: [], groups: {} };

  test('switches between off, test mode and active, and says what the browser can read', () => {
    const onChange = jest.fn();
    const { rerender } = render(
      <GuardrailForm
        value={{ ...personal, browser: { enabled: false, mode: 'test' } }}
        onChange={onChange}
        isNew={false}
        choices={choices}
      />
    );
    const section = screen.getByTestId('guardrail-section-browser');
    expect(within(section).getByLabelText('Off')).toBeChecked();
    expect(screen.queryByTestId('guardrail-browser-exposed')).not.toBeInTheDocument();
    fireEvent.click(within(section).getByLabelText('Active'));
    expect(onChange).toHaveBeenLastCalledWith(
      expect.objectContaining({ browser: { enabled: true, mode: 'active' } })
    );
    rerender(
      <GuardrailForm value={personal} onChange={onChange} isNew={false} choices={choices} />
    );
    expect(within(section).getByLabelText('Test mode')).toBeChecked();
    expect(screen.getByTestId('guardrail-browser-exposed')).toBeInTheDocument();
  });

  test('is not offered for a guardrail with only secrets', () => {
    render(<GuardrailForm value={secrets} onChange={() => {}} isNew={false} choices={choices} />);
    const section = screen.getByTestId('guardrail-section-browser');
    expect(within(section).getByLabelText('Active')).toBeDisabled();
    expect(within(section).getByLabelText('Test mode')).toBeDisabled();
    expect(screen.getByTestId('guardrail-browser-unavailable')).toBeInTheDocument();
  });

  test('is not offered for a guardrail that reads only files', () => {
    render(
      <GuardrailForm
        value={{ ...personal, scope: ['attachments'] }}
        onChange={() => {}}
        isNew={false}
        choices={choices}
      />
    );
    const section = screen.getByTestId('guardrail-section-browser');
    expect(within(section).getByLabelText('Active')).toBeDisabled();
    expect(within(section).getByLabelText('Off')).toBeEnabled();
  });

  test('can still be turned off once it became impossible', () => {
    const onChange = jest.fn();
    render(
      <GuardrailForm
        value={{ ...secrets, browser: { enabled: true, mode: 'test' } }}
        onChange={onChange}
        isNew={false}
        choices={choices}
      />
    );
    const off = within(screen.getByTestId('guardrail-section-browser')).getByLabelText('Off');
    expect(off).toBeEnabled();
    fireEvent.click(off);
    expect(onChange).toHaveBeenLastCalledWith(
      expect.objectContaining({ browser: expect.objectContaining({ enabled: false }) })
    );
  });
});

describe('The entity model in the browser (#4437)', () => {
  const choices = { apps: [], models: [], groups: {} };
  const names = {
    ...personal,
    detectors: [{ type: 'entities', model: 'tiny' }],
    browser: { enabled: true, mode: 'active', model: true }
  };
  const tiny = {
    id: 'tiny',
    modelType: 'entities',
    provider: 'onnx',
    name: { en: 'Tiny' },
    enabled: true,
    entities: { kinds: { PER: 'name' }, browser: true },
    entityFiles: { state: 'installed' }
  };
  const show = async (value, onChange = jest.fn()) => {
    render(
      <MemoryRouter>
        <GuardrailForm value={value} onChange={onChange} isNew={false} choices={choices} />
      </MemoryRouter>
    );
    await flush();
    return onChange;
  };
  const checkbox = () =>
    screen.getByRole('checkbox', { name: 'Also find names and addresses in the browser' });

  beforeEach(() => {
    mockFlags = { guardrailBrowserModel: true };
    fetchEntityModels.mockResolvedValue([tiny]);
  });
  afterEach(() => {
    mockFlags = {};
  });

  test('a guardrail with only an entity model uses it as soon as the browser check is on', async () => {
    const onChange = await show({ ...names, browser: undefined });
    fireEvent.click(
      within(screen.getByTestId('guardrail-section-browser')).getByLabelText('Active')
    );
    expect(onChange).toHaveBeenLastCalledWith(
      expect.objectContaining({ browser: { enabled: true, mode: 'active', model: true } })
    );
  });

  test('says which model browsers use, and cannot be taken from a guardrail without patterns', async () => {
    await show(names);
    expect(checkbox()).toBeChecked();
    expect(checkbox()).toBeDisabled();
    expect(screen.getByTestId('guardrail-browser-model-state')).toHaveTextContent(
      'Browsers use Tiny.'
    );
    // No word lists or patterns to read.
    expect(screen.queryByTestId('guardrail-browser-exposed')).not.toBeInTheDocument();
  });

  test('says what is missing: the feature, or a model offered to browsers', async () => {
    mockFlags = {};
    await show(names);
    expect(screen.getByTestId('guardrail-browser-model-state')).toHaveTextContent(
      'the feature "Find names in the browser" is off'
    );
    cleanup();
    mockFlags = { guardrailBrowserModel: true };
    fetchEntityModels.mockResolvedValue([{ ...tiny, entities: { kinds: { PER: 'name' } } }]);
    await show(names);
    expect(screen.getByTestId('guardrail-browser-model-state')).toHaveTextContent(
      'no installed entity model is offered to browsers'
    );
  });

  test('a model browsers never get is not named', async () => {
    fetchEntityModels.mockResolvedValue([
      { ...tiny, id: 'a', provider: 'ner-service' },
      { ...tiny, id: 'b', entityFiles: { state: 'installed', bytes: 50_000_000 } },
      { ...tiny, id: 'c', entities: { ...tiny.entities, kinds: { DOB: 'dateOfBirth' } } }
    ]);
    await show(names);
    expect(screen.getByTestId('guardrail-browser-model-state')).toHaveTextContent(
      'no installed entity model is offered to browsers'
    );
  });

  test('says when the models could not be loaded, and tries again', async () => {
    fetchEntityModels.mockRejectedValue(new Error('offline'));
    await show(names);
    const state = await screen.findByTestId('guardrail-browser-model-state');
    expect(state).toHaveTextContent('Could not check which model browsers use.');
    fetchEntityModels.mockResolvedValue([tiny]);
    fireEvent.click(within(state).getByRole('button', { name: 'Retry' }));
    await flush();
    expect(screen.getByTestId('guardrail-browser-model-state')).toHaveTextContent(
      'Browsers use Tiny.'
    );
  });

  test('warns that names are checked only in browsers when the server has no entity model', async () => {
    const onChange = await show(personal);
    expect(checkbox()).not.toBeChecked();
    fireEvent.click(checkbox());
    expect(onChange).toHaveBeenLastCalledWith(
      expect.objectContaining({ browser: { enabled: true, mode: 'test', model: true } })
    );
    cleanup();
    await show({ ...personal, browser: { ...personal.browser, model: true } });
    expect(screen.getByTestId('guardrail-browser-model-only')).toBeInTheDocument();
  });
});

describe('Request log', () => {
  test('marks a call a guardrail fired on and links to its events', async () => {
    const update = jest.fn();
    fetchUsageCalls.mockResolvedValue({
      items: [
        {
          id: 'a',
          ts: new Date().toISOString(),
          surf: 'chat',
          st: 'blocked',
          pt: 1,
          ct: 0,
          rid: 'req-9',
          gr: { c: 2, h: 1, a: 'block' }
        }
      ],
      nextCursor: null
    });
    render(
      <RequestLog
        state={{
          rangeParams: { range: '7d' },
          filters: {
            user: '',
            app: '',
            model: '',
            surface: '',
            outcome: '',
            origin: '',
            requestId: ''
          },
          update
        }}
      />
    );
    await flush();
    expect(screen.getByTestId('request-guardrail-mark')).toBeInTheDocument();
    fireEvent.click(screen.getAllByRole('row')[1]);
    fireEvent.click(screen.getByText('Show the guardrail events'));
    expect(update).toHaveBeenCalledWith(
      expect.objectContaining({ tab: 'safety', f_request: 'req-9' })
    );
  });
});

describe('What a guardrail found, in the chat', () => {
  test('names the passages a check service flagged', () => {
    const t = (key, options) => `${key}:${options.count}`;
    expect(foundCounts(t, 'en', { flagged: 2, made_up: 1 })).toContain(
      'guardrails.kindCounts.flagged:2'
    );
    expect(foundCounts(t, 'en', { made_up: 1 })).toContain('guardrails.kindCounts.custom:1');
  });
});
