// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * A failed run names its step, says why in the reader's language and offers
 * what can be done; the server's own message is only under a disclosure. An
 * error of a start never shows the text of the HTTP client.
 */
import { fireEvent, render, screen } from '@testing-library/react';
import '@testing-library/jest-dom';

let mockLanguage = 'en';
const mockTexts = {
  en: require('../../../shared/i18n/en.json'),
  de: require('../../../shared/i18n/de.json')
};
const mockT = (key, fallback, options = {}) => {
  const text = key.split('.').reduce((node, part) => node?.[part], mockTexts[mockLanguage]);
  if (typeof text !== 'string') throw new Error(`no ${mockLanguage} text for ${key}`);
  if (mockLanguage === 'en') expect(text).toBe(fallback);
  return Object.entries(options).reduce(
    (out, [name, value]) => out.replaceAll(`{{${name}}}`, String(value)),
    text
  );
};
jest.mock('react-i18next', () => ({
  useTranslation: () => ({ t: mockT, i18n: { language: mockLanguage } })
}));
jest.mock('../../../client/src/shared/components/Icon', () => ({
  __esModule: true,
  default: () => null
}));

const RunFailureCard =
  require('../../../client/src/features/workflows/components/RunFailureCard').default;
const {
  runFailureMessage,
  startFailureMessage
} = require('../../../client/src/features/workflows/utils/runFailure');

const FAILURE = {
  step: {
    id: 'find',
    kind: 'find-documents',
    title: { en: 'Find the leases', de: 'Mietverträge finden' }
  },
  code: 'RATE_LIMITED',
  category: 'model_unavailable'
};

const CODES = [
  'RATE_LIMITED',
  'NETWORK',
  'AUTH_FAILED',
  'INVALID_REQUEST',
  'MODEL_NOT_FOUND',
  'CONTEXT_WINDOW_EXCEEDED',
  'CONTENT_POLICY',
  'GUARDRAIL_BLOCKED',
  'QUOTA_EXCEEDED',
  'TIMEOUT',
  'STEP_TIMED_OUT',
  'STEP_OUTPUT_INVALID',
  'EMPTY_RESPONSE',
  'STEP_INPUT_MISSING',
  'STEP_SOURCE_FORBIDDEN',
  'STEP_SOURCE_GONE',
  'STEP_ACTION_NOT_APPROVED',
  'STEP_ACTION_NOT_CONNECTED',
  'ACTION_NOT_AVAILABLE',
  'LOOP_TOO_LARGE',
  'WORKFLOW_DEFINITION_MISSING'
];
const CATEGORIES = [
  'input',
  'model_unavailable',
  'model',
  'no_access',
  'tool',
  'limit',
  'server',
  'step'
];

describe.each(['en', 'de'])('a failed run in %s', language => {
  beforeEach(() => {
    mockLanguage = language;
  });

  it('names the step and the reason, and keeps the raw message under a disclosure', () => {
    render(<RunFailureCard failure={FAILURE} message="HTTP 429 from the provider" />);
    expect(screen.getByRole('heading', { level: 2 })).toHaveTextContent(
      FAILURE.step.title[language]
    );
    expect(screen.getByTestId('run-failed-reason')).toHaveTextContent(
      mockTexts[language].workflows.failure.modelBusy
    );
    const details = screen.getByTestId('run-failed-details');
    expect(details).not.toHaveAttribute('open');
    expect(details).toHaveTextContent('HTTP 429 from the provider');
    expect(details).toHaveTextContent('RATE_LIMITED');
  });

  it('has a text for every code and every category', () => {
    for (const code of CODES) expect(runFailureMessage({ code }, mockT)).toBeTruthy();
    for (const category of CATEGORIES) {
      expect(runFailureMessage({ code: 'OTHER', category }, mockT)).toBeTruthy();
    }
  });
});

describe('what can be done', () => {
  beforeEach(() => {
    mockLanguage = 'en';
  });

  it('resumes from the step or runs again with the same inputs', () => {
    const onResume = jest.fn();
    const onRunAgain = jest.fn();
    render(<RunFailureCard failure={FAILURE} onResume={onResume} onRunAgain={onRunAgain} />);
    fireEvent.click(screen.getByRole('button', { name: 'Resume from this step' }));
    fireEvent.click(screen.getByRole('button', { name: 'Run again with the same inputs' }));
    expect(onResume).toHaveBeenCalledTimes(1);
    expect(onRunAgain).toHaveBeenCalledTimes(1);
  });

  it('offers nothing the server does not allow, and names the item of a list', () => {
    render(<RunFailureCard failure={{ ...FAILURE, step: { ...FAILURE.step, item: 3 } }} />);
    expect(screen.queryByRole('button')).toBeNull();
    expect(screen.getByRole('heading')).toHaveTextContent('(item 3)');
  });

  it('still says that a run without a known step stopped', () => {
    render(<RunFailureCard message="The run stopped" />);
    expect(screen.getByRole('heading')).toHaveTextContent('The run stopped with an error.');
  });
});

describe('a start that was refused', () => {
  const failed = (status, data) =>
    Object.assign(new Error(`Request failed with status code ${status}`), {
      isAxiosError: true,
      response: { status, data }
    });

  beforeEach(() => {
    mockLanguage = 'en';
  });

  it.each([
    [failed(403, { code: 'FORBIDDEN', detail: 'Insufficient permissions' }), /may not run/],
    [failed(404, { code: 'NOT_FOUND' }), /does not exist any more/],
    [failed(429, { code: 'RUN_QUEUE_FULL' }), /Too many of your runs/],
    [failed(429, { code: 'RATE_LIMITED' }), /short time/],
    [failed(400, { code: 'BAD_REQUEST', detail: 'Topic is required' }), /^Topic is required$/],
    [failed(500, { code: 'INTERNAL_ERROR', detail: 'ENOENT /data' }), /could not be started/],
    [failed(400, undefined), /could not be started/],
    [Object.assign(new Error('Network Error'), { isAxiosError: true }), /could not be reached/],
    [{ originalError: failed(404, { code: 'NOT_FOUND' }), message: 'x' }, /does not exist/],
    [new Error('The file could not be read'), /could not be started/]
  ])('never shows the text of the HTTP client (%#)', (error, expected) => {
    const text = startFailureMessage(error, mockT);
    expect(text).toMatch(expected);
    expect(text).not.toMatch(/status code|Network Error/);
  });

  it('speaks of the run when it should go on', () => {
    expect(startFailureMessage(failed(500), mockT, { again: true })).toMatch(
      /The run could not be started again/
    );
  });
});
