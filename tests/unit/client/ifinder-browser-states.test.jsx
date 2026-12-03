// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The browser's states (frontend.md 1.11, plan 4.4): every error code a
 * browser call can answer with renders its notice, chosen by `code`. A server
 * error shows its code and time for support, and the request id when the
 * server sent one (it does not yet; S1b adds the header). The server's
 * `detail` and the error's `message` are never rendered.
 *
 * The errors are the problem fixtures of S6a, rejected as the real API
 * function rejects them and kept as `browserErrorOf(...)`, as the hooks keep them.
 */
import { render, screen } from '@testing-library/react';
import { AxiosError, AxiosHeaders } from 'axios';

jest.mock('react-i18next', () => {
  const { enT } = require('./helpers/i18nMock');
  const translation = { t: enT, i18n: { language: 'en' } };
  return { useTranslation: () => translation };
});
// Icon pulls in runtimeBasePath (import.meta), which jest cannot load.
jest.mock('../../../client/src/shared/components/Icon', () => ({
  __esModule: true,
  default: ({ name }) =>
    require('react').createElement('svg', { 'data-icon': name, 'aria-hidden': 'true' })
}));

const { problemError, loadFixture } = require('./helpers/ifinderBrowserApiMock');
const { browserErrorOf } = require('../../../client/src/features/ifinder-browser/contract');
const {
  NOTICES,
  isQuerySyntaxError,
  listingNoticeKindOf,
  noticeKindOf
} = require('../../../client/src/features/ifinder-browser/errorStates');
const IFinderStateNotice =
  require('../../../client/src/features/ifinder-browser/components/IFinderStateNotice').default;
const { enT } = require('./helpers/i18nMock');

/**
 * Every problem fixture: the notice it shows and its English title. `null`:
 * nothing is shown (the search hook restarts page 1 on an expired cursor).
 */
const CASES = [
  ['auth-required', 'AUTH_REQUIRED', 'signedOut', 'Your session has ended.'],
  // iFinder's own 401 passed on: iHub's sign-in to iFinder was refused (decision 9).
  ['forbidden-upstream', 'FORBIDDEN', 'integrationAuth', 'Connect your iFinder account first.'],
  [
    'ifinder-facet-unavailable',
    'IFINDER_FACET_UNAVAILABLE',
    'unavailable',
    "iFinder can't be reached right now"
  ],
  [
    'integration-auth-required',
    'INTEGRATION_AUTH_REQUIRED',
    'integrationAuth',
    'Connect your iFinder account first.'
  ],
  [
    'integration-not-configured',
    'INTEGRATION_NOT_CONFIGURED',
    'notSetUp',
    'iFinder is not set up on this server.'
  ],
  [
    'integration-not-granted',
    'INTEGRATION_NOT_GRANTED',
    'forbidden',
    'Your account may not search iFinder.'
  ],
  ['integration-scope-not-allowed', 'INTEGRATION_SCOPE_NOT_ALLOWED', 'profileGone', null],
  ['invalid-cursor', 'INVALID_CURSOR', null, null],
  ['not-found', 'NOT_FOUND', 'invalidRequest', enT('ifinderBrowser.states.invalidRequest')],
  ['quota-files', 'QUOTA_FILES', 'noRoom', 'The project takes no more documents'],
  [
    'rate-limited',
    'RATE_LIMITED',
    'rateLimited',
    'Too many searches in a short time. Try again in 30 s.'
  ],
  [
    'service-unavailable',
    'SERVICE_UNAVAILABLE',
    'unavailable',
    "iFinder can't be reached right now"
  ],
  ['timeout', 'TIMEOUT', 'timeout', 'iFinder did not answer in time.'],
  ['upstream-error', 'UPSTREAM_ERROR', 'unavailable', "iFinder can't be reached right now"],
  [
    'validation-failed',
    'VALIDATION_FAILED',
    'invalidRequest',
    enT('ifinderBrowser.states.invalidRequest')
  ],
  [
    'validation-node-not-tree',
    'VALIDATION_FAILED',
    'invalidRequest',
    enT('ifinderBrowser.states.invalidRequest')
  ],
  [
    'validation-query-syntax',
    'VALIDATION_FAILED',
    'querySyntax',
    'iFinder cannot read this query. Check brackets and quotes.'
  ],
  [
    'validation-unsupported-characters',
    'VALIDATION_FAILED',
    'invalidRequest',
    enT('ifinderBrowser.states.invalidRequest')
  ]
];

/** An axios error of a problem fixture with an `X-Request-Id` header. */
function withRequestId(problemName, requestId) {
  const data = loadFixture(`errors/${problemName}`);
  const headers = new AxiosHeaders({
    'content-type': 'application/problem+json',
    'x-request-id': requestId
  });
  const response = { status: data.status, data, headers, config: {} };
  return new AxiosError('Request failed', AxiosError.ERR_BAD_RESPONSE, {}, {}, response);
}

describe('every error code renders its notice', () => {
  test('Given the fixtures, then the table covers every problem fixture of the browser', () => {
    const fs = require('fs');
    const path = require('path');
    const names = fs
      .readdirSync(path.resolve('tests/fixtures/ifinder-browser/errors'))
      .map(name => name.replace(/\.json$/, ''))
      .sort();
    expect(CASES.map(([name]) => name).sort()).toEqual(names);
  });

  test.each(CASES)(
    'Given the server answers %s (%s), when the hook keeps the error, then the notice is %s',
    (name, code, kind, title) => {
      const raw = problemError(name);
      const error = browserErrorOf(raw);
      expect(error.code).toBe(code);
      expect(noticeKindOf(error)).toBe(kind);
      if (!kind) return;

      const params = kind === 'profileGone' ? { profile: 'Angebote', fallback: 'Verträge' } : {};
      const { container } = render(
        <IFinderStateNotice kind={kind} error={error} params={params} onRetry={() => {}} />
      );
      const expectedTitle =
        title ?? 'Angebote is no longer available to you. Searching in Verträge instead.';
      expect(screen.getByText(expectedTitle)).toBeTruthy();

      // Never the server's detail, the validation messages or the axios message.
      const fixture = loadFixture(`errors/${name}`);
      const text = container.textContent;
      if (fixture.detail && fixture.detail !== expectedTitle)
        expect(text).not.toContain(fixture.detail);
      for (const entry of fixture.errors ?? []) expect(text).not.toContain(entry.message);
      expect(text).not.toContain(raw.message);

      // Support line: the code and the time, for the kinds that show it.
      if (NOTICES[kind].showCode) {
        expect(text).toContain(`Error code ${code}`);
      } else {
        expect(text).not.toContain('Error code');
      }
      // "Try again" only where a retry can help.
      expect(Boolean(screen.queryByRole('button', { name: 'Try again' }))).toBe(
        Boolean(NOTICES[kind].retry)
      );
    }
  );

  test('Given a query syntax error, then it belongs under the query field and nothing else', () => {
    const error = browserErrorOf(problemError('validation-query-syntax'));
    expect(isQuerySyntaxError(error)).toBe(true);
    expect(NOTICES.querySyntax.field).toBe('q');
    expect(isQuerySyntaxError(browserErrorOf(problemError('validation-failed')))).toBe(false);
  });

  test('Given no answer at all (network) or a timeout of the request itself, then "unavailable" and "timeout"', () => {
    const network = browserErrorOf(new AxiosError('Network Error', AxiosError.ERR_NETWORK, {}, {}));
    expect(noticeKindOf(network)).toBe('unavailable');
    const timedOut = browserErrorOf(
      new AxiosError('timeout of 30000ms exceeded', 'ECONNABORTED', {}, {})
    );
    expect(noticeKindOf(timedOut)).toBe('timeout');
  });

  test('Given status-only errors without a code, then 504, 429, 401, 5xx and other 4xx map to their notices', () => {
    const base = {
      code: null,
      detail: null,
      details: null,
      errors: [],
      retryAfter: null,
      timeout: false,
      requestId: null
    };
    expect(noticeKindOf({ ...base, status: 504 })).toBe('timeout');
    expect(noticeKindOf({ ...base, status: 429 })).toBe('rateLimited');
    expect(noticeKindOf({ ...base, status: 401 })).toBe('signedOut');
    expect(noticeKindOf({ ...base, status: 500 })).toBe('unavailable');
    expect(noticeKindOf({ ...base, status: 418 })).toBe('invalidRequest');
    expect(noticeKindOf({ ...base, code: 'INTEGRATION_NOT_FOUND', status: 404 })).toBe('notSetUp');
  });

  test('Given a profile listing with a hint, then the matching notice is shown instead of the browser', () => {
    const listing = items => ({
      items,
      defaultProfile: null,
      fixed: false,
      hint: null,
      capabilities: {}
    });
    expect(listingNoticeKindOf({ ...listing([]), hint: 'forbidden' })).toBe('forbidden');
    expect(listingNoticeKindOf({ ...listing([]), hint: 'no-profiles' })).toBe('noProfiles');
    expect(listingNoticeKindOf({ ...listing([]), hint: 'unavailable' })).toBe('unavailable');
    expect(
      listingNoticeKindOf({ ...listing([{ id: 'a', name: 'A' }]), hint: 'unavailable' })
    ).toBeNull();
    expect(listingNoticeKindOf(listing([]))).toBe('noProfiles');
  });
});

describe('the request id of a server error', () => {
  test('Given a 5xx with an X-Request-Id header, then the notice shows code, time and request id', () => {
    const error = browserErrorOf(withRequestId('upstream-error', 'req-7f3a9c'));
    expect(error.requestId).toBe('req-7f3a9c');
    const { container } = render(<IFinderStateNotice kind="unavailable" error={error} />);
    const line = container.querySelector('.font-mono').textContent;
    expect(line).toMatch(/^Error code UPSTREAM_ERROR · \d{1,2}:\d{2}(?: [AP]M)? · req-7f3a9c$/);
  });

  test('Given a 5xx without a request id (the server sends none before S1b), then the line has code and time only', () => {
    const error = browserErrorOf(problemError('service-unavailable'));
    expect(error.requestId).toBeNull();
    const { container } = render(<IFinderStateNotice kind="unavailable" error={error} />);
    expect(container.querySelector('.font-mono').textContent).toMatch(
      /^Error code SERVICE_UNAVAILABLE · \d{1,2}:\d{2}(?: [AP]M)?$/
    );
  });

  test('Given a request id that is not a plain token, then it is dropped, not rendered', () => {
    const error = browserErrorOf(withRequestId('upstream-error', '<img src=x onerror=alert(1)>'));
    expect(error.requestId).toBeNull();
  });
});

describe('notice details', () => {
  test('Given iFinder is unreachable with 3 selected, then the body says the selection is kept and offers Upload files instead', () => {
    const onUploadInstead = jest.fn();
    render(
      <IFinderStateNotice
        kind="unavailable"
        error={browserErrorOf(problemError('upstream-error'))}
        selectionCount={3}
        onUploadInstead={onUploadInstead}
      />
    );
    expect(screen.getByText(/Your 3 selected documents are kept/)).toBeTruthy();
    screen.getByRole('button', { name: 'Upload files instead' }).click();
    expect(onUploadInstead).toHaveBeenCalled();
  });

  test('Given a rate limit of 30 s, then "Try again" waits and the seconds count down', () => {
    jest.useFakeTimers();
    try {
      const { act } = require('@testing-library/react');
      render(
        <IFinderStateNotice
          kind="rateLimited"
          error={browserErrorOf(problemError('rate-limited'))}
          onRetry={() => {}}
        />
      );
      expect(screen.getByRole('button', { name: 'Try again' }).disabled).toBe(true);
      // One tick per second: each re-render schedules the next one.
      for (let second = 0; second < 29; second += 1) act(() => jest.advanceTimersByTime(1000));
      expect(screen.getByText('Too many searches in a short time. Try again in 1 s.')).toBeTruthy();
      act(() => jest.advanceTimersByTime(1000));
      expect(screen.getByRole('button', { name: 'Try again' }).disabled).toBe(false);
    } finally {
      jest.useRealTimers();
    }
  });

  test('Given any notice, then status is told with an icon and words, with dark mode classes', () => {
    for (const kind of Object.keys(NOTICES)) {
      const { container, unmount } = render(
        <IFinderStateNotice kind={kind} params={{ profile: 'A', fallback: 'B' }} />
      );
      const box = container.firstChild;
      expect(box.className).toMatch(/dark:/);
      expect(box.querySelector('svg, [aria-hidden="true"]')).not.toBeNull();
      expect(box.textContent.trim().length).toBeGreaterThan(0);
      unmount();
    }
  });
});
