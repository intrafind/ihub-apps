// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Error mapping beyond the S6a problem fixtures (frontend.md 1.11, plan 4.4)
 * and the request id of the support line (plan S6b acceptance 5).
 *
 * - Codes that have no fixture (`INTEGRATION_NOT_FOUND`, codes the client does
 *   not know yet, a problem body from someone else, a proxy's HTML page) map
 *   by status, and every notice renders real words, never a key, a detail or
 *   the axios message.
 * - Every 5xx fixture shows the request id on its support line, from the
 *   `X-Request-Id` header or from the problem's `requestId`.
 * - The request id is shown only when it is a plain token of 1–64 characters
 *   `[A-Za-z0-9._-]`; anything else, including a newline at the end, is dropped.
 * - The browser shows the request id of a failed search end to end.
 */
import { act, fireEvent, render, screen } from '@testing-library/react';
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
const mockAnnounce = jest.fn();
jest.mock('../../../client/src/shared/announce/AnnouncerProvider', () => ({
  __esModule: true,
  useAnnounce: () => mockAnnounce
}));
jest.mock('../../../client/src/features/documentPreview/components/DocumentPreviewModal', () => ({
  __esModule: true,
  default: () => null
}));
jest.mock('../../../client/src/api/endpoints/ifinderBrowser', () =>
  require('./helpers/ifinderBrowserApiMock').sharedIFinderBrowserApiMock()
);

const api = require('../../../client/src/api/endpoints/ifinderBrowser');
const { enhanceApiError } = require('../../../client/src/api/utils/apiErrors');
const {
  PROBLEM_TYPE_PREFIX,
  browserErrorOf
} = require('../../../client/src/features/ifinder-browser/contract');
const {
  NOTICES,
  noticeKindOf,
  noticeTitleOf,
  supportLineOf
} = require('../../../client/src/features/ifinder-browser/errorStates');
const IFinderStateNotice =
  require('../../../client/src/features/ifinder-browser/components/IFinderStateNotice').default;
const IFinderBrowser =
  require('../../../client/src/features/ifinder-browser/components/IFinderBrowser').default;
const { enT, deT } = require('./helpers/i18nMock');
const { loadFixture } = require('./helpers/ifinderBrowserApiMock');

const AT = new Date('2026-12-03T09:41:00Z');
const SECRET_DETAIL = 'iFinder said: query "geheim-7f3a" failed at node 4';

/**
 * The error a real API function rejects with for an answer of `status` with
 * `data`, through `enhanceApiError` as `handleApiResponse` throws it.
 */
function answerError(status, data, headers = {}) {
  const response = {
    status,
    data,
    headers: new AxiosHeaders({ 'content-type': 'application/problem+json', ...headers }),
    config: {}
  };
  return enhanceApiError(
    new AxiosError(
      `Request failed with status code ${status} for q=geheim-7f3a`,
      status >= 500 ? AxiosError.ERR_BAD_RESPONSE : AxiosError.ERR_BAD_REQUEST,
      {},
      {},
      response
    )
  );
}

/** An iHub problem body. */
function problem(code, status, extra = {}) {
  return {
    type: `${PROBLEM_TYPE_PREFIX}${code.toLowerCase()}`,
    title: 'Something',
    status,
    detail: SECRET_DETAIL,
    code,
    ...extra
  };
}

describe('codes without a fixture', () => {
  test.each([
    ['INTEGRATION_NOT_FOUND', 404, 'notSetUp'],
    ['IFINDER_SOMETHING_NEW', 400, 'invalidRequest'],
    ['IFINDER_SOMETHING_NEW', 403, 'invalidRequest'],
    ['IFINDER_SOMETHING_NEW', 404, 'invalidRequest'],
    ['IFINDER_SOMETHING_NEW', 413, 'invalidRequest'],
    ['IFINDER_SOMETHING_NEW', 401, 'signedOut'],
    ['IFINDER_SOMETHING_NEW', 429, 'rateLimited'],
    ['IFINDER_SOMETHING_NEW', 500, 'unavailable'],
    ['IFINDER_SOMETHING_NEW', 502, 'unavailable'],
    ['IFINDER_SOMETHING_NEW', 503, 'unavailable'],
    ['IFINDER_SOMETHING_NEW', 504, 'timeout'],
    ['INTERNAL_ERROR', 500, 'unavailable'],
    // S6c: a smart collection that takes no more documents is "no room", as QUOTA_FILES is.
    ['QUOTA_COLLECTION_DOCUMENTS', 413, 'noRoom']
  ])(
    'Given %s with status %i, then the notice is %s, in words, without the detail or the message',
    (code, status, kind) => {
      const raw = answerError(status, problem(code, status));
      const error = browserErrorOf(raw);
      expect(error.code).toBe(code);
      expect(noticeKindOf(error)).toBe(kind);

      const { container } = render(
        <IFinderStateNotice kind={kind} error={error} onRetry={() => {}} />
      );
      const text = container.textContent;
      expect(text).toContain(noticeTitleOf(kind, { count: 0, seconds: 0 }, enT));
      expect(text).not.toMatch(/ifinderBrowser\./);
      expect(text).not.toContain('geheim-7f3a');
      expect(text).not.toContain(SECRET_DETAIL);
    }
  );

  test.each([
    ['a proxy HTML page', 502, '<html><body>Bad Gateway</body></html>', 'unavailable'],
    ['a proxy JSON body', 503, { message: 'upstream connect error' }, 'unavailable'],
    ['a proxy HTML page on 404', 404, '<html>Not Found</html>', 'invalidRequest'],
    [
      'a problem of another service (foreign type) that says TIMEOUT',
      400,
      { type: 'https://example.com/problems/x', code: 'TIMEOUT', status: 400 },
      'invalidRequest'
    ],
    [
      'an iHub problem whose code is not a string',
      500,
      { type: `${PROBLEM_TYPE_PREFIX}x`, code: 42, status: 500 },
      'unavailable'
    ]
  ])('Given %s with status %i, then it maps by status to %s', (_name, status, data, kind) => {
    const error = browserErrorOf(answerError(status, data));
    expect(error.code).toBeNull();
    expect(noticeKindOf(error)).toBe(kind);
    const { container } = render(<IFinderStateNotice kind={kind} error={error} />);
    expect(container.textContent).not.toContain('Bad Gateway');
    expect(container.textContent).not.toContain('upstream connect error');
    if (NOTICES[kind].showCode) {
      expect(container.querySelector('.font-mono').textContent).toMatch(
        new RegExp(`^Error code HTTP ${status} · `)
      );
    }
  });

  test('Given an error that is no axios error at all, then it is "unavailable" and nothing of it is shown', () => {
    const error = browserErrorOf(new TypeError('Failed to fetch https://ifinder?q=geheim-7f3a'));
    expect(noticeKindOf(error)).toBe('unavailable');
    const { container } = render(<IFinderStateNotice kind="unavailable" error={error} />);
    expect(container.textContent).not.toContain('geheim-7f3a');
    // No code and no status: the support line has the time only.
    expect(container.querySelector('.font-mono').textContent).toMatch(/^\d{1,2}:\d{2}(?: [AP]M)?$/);
  });

  test.each(Object.keys(NOTICES))(
    'Given the %s notice in German, then its title and body are German words, not keys',
    kind => {
      const params = { profile: 'Angebote', fallback: 'Verträge' };
      const title = deT(NOTICES[kind].titleKey, { count: 2, seconds: 30, ...params });
      expect(title).not.toMatch(/^ifinderBrowser\./);
      if (NOTICES[kind].bodyKey) {
        expect(deT(NOTICES[kind].bodyKey, { count: 2, ...params })).not.toMatch(
          /^ifinderBrowser\./
        );
      }
      expect(title).not.toBe(enT(NOTICES[kind].titleKey, { count: 2, seconds: 30, ...params }));
    }
  );
});

describe('the request id of every 5xx', () => {
  const FIVE_XX = ['upstream-error', 'service-unavailable', 'ifinder-facet-unavailable', 'timeout'];

  test.each(FIVE_XX)(
    'Given %s with an X-Request-Id header, then its notice shows code, time and request id',
    name => {
      const data = loadFixture(`errors/${name}`);
      expect(data.status).toBeGreaterThanOrEqual(500);
      const error = browserErrorOf(
        answerError(data.status, data, { 'x-request-id': 'req_01HZX.9-a' })
      );
      const kind = noticeKindOf(error);
      expect(NOTICES[kind].showCode).toBe(true);
      const { container } = render(<IFinderStateNotice kind={kind} error={error} />);
      expect(container.querySelector('.font-mono').textContent).toMatch(
        new RegExp(`^Error code ${data.code} · \\d{1,2}:\\d{2}(?: [AP]M)? · req_01HZX\\.9-a$`)
      );
    }
  );

  test.each(FIVE_XX)(
    'Given %s with requestId in the problem body and no header, then the notice shows it',
    name => {
      const data = { ...loadFixture(`errors/${name}`), requestId: 'body-req-42' };
      const error = browserErrorOf(answerError(data.status, data));
      expect(error.requestId).toBe('body-req-42');
      expect(supportLineOf(error, AT, 'en', enT)).toMatch(/ · body-req-42$/);
    }
  );

  test('Given a fetch-style Headers object, then the request id is read through get()', () => {
    const headers = new Headers({ 'X-Request-Id': 'fetch-req-1' });
    const raw = {
      response: { status: 502, headers, data: loadFixture('errors/upstream-error') }
    };
    expect(browserErrorOf(raw).requestId).toBe('fetch-req-1');
  });
});

describe('the request id must be a plain token', () => {
  test.each([
    ['64 characters', 'a'.repeat(64), 'a'.repeat(64)],
    ['letters, digits, dot, dash, underscore', 'Req-1.2_3', 'Req-1.2_3'],
    ['65 characters', 'a'.repeat(65), null],
    ['an empty string', '', null],
    ['a trailing newline', 'req-1\n', null],
    ['a leading space', ' req-1', null],
    ['a space inside', 'req 1', null],
    ['an umlaut', 'anfrage-ä', null],
    ['a slash', 'req/1', null],
    ['a colon', 'req:1', null],
    ['HTML', '<b>req</b>', null],
    ['a header injection', 'req-1\r\nSet-Cookie: x=1', null],
    ['a zero-width space', 'req​1', null]
  ])('Given a header with %s, then requestId is %p', (_name, value, expected) => {
    const data = loadFixture('errors/upstream-error');
    const raw = {
      response: { status: 502, data, headers: { 'x-request-id': value } }
    };
    expect(browserErrorOf(raw).requestId).toBe(expected);
  });

  test("Given an invalid header and a valid id in the body, when the error is read, then the body's id is kept", () => {
    const data = { ...loadFixture('errors/upstream-error'), requestId: 'body-req' };
    const raw = { response: { status: 502, data, headers: { 'x-request-id': 'bad id' } } };
    expect(browserErrorOf(raw).requestId).toBe('body-req');
  });

  test('Given an invalid header and an invalid id in the body, when the error is read, then no id is kept', () => {
    const data = { ...loadFixture('errors/upstream-error'), requestId: '<b>x</b>' };
    const raw = { response: { status: 502, data, headers: { 'x-request-id': 'bad id' } } };
    expect(browserErrorOf(raw).requestId).toBeNull();
  });

  test.each([
    ['a number', 12345],
    ['an array', ['req-1']],
    ['an object', { id: 'req-1' }]
  ])('Given a requestId in the body that is %s, then it is dropped', (_name, value) => {
    const data = { ...loadFixture('errors/upstream-error'), requestId: value };
    expect(browserErrorOf({ response: { status: 502, data, headers: {} } }).requestId).toBeNull();
  });

  test('Given a header array (two X-Request-Id headers), then the body id is used if it is a token', () => {
    const data = { ...loadFixture('errors/upstream-error'), requestId: 'body-req' };
    const raw = { response: { status: 502, data, headers: { 'x-request-id': ['a', 'b'] } } };
    expect(browserErrorOf(raw).requestId).toBe('body-req');
  });
});

describe('the browser shows the request id of a failed search', () => {
  const flush = async () => {
    await act(async () => {});
    await act(async () => {});
  };

  beforeEach(() => {
    api.__control.reset();
    mockAnnounce.mockReset();
    sessionStorage.clear();
  });

  async function searchFailingWith(error) {
    api.searchIFinderDocuments.mockImplementationOnce(() => Promise.reject(error));
    render(
      <IFinderBrowser destination={{ key: 'project:prj_1', projectId: 'prj_1' }} userId="user-a" />
    );
    await flush();
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search documents in iFinder' }), {
      target: { value: 'geheim-7f3a' }
    });
    fireEvent.click(screen.getByRole('button', { name: 'Search' }));
    await flush();
  }

  test('Given the search fails with 502 and X-Request-Id, then the notice names code and request id, and not the query', async () => {
    const data = loadFixture('errors/upstream-error');
    await searchFailingWith(answerError(502, data, { 'x-request-id': 'req-7f3a9c' }));
    const notice = document.querySelector('[data-notice="unavailable"]');
    expect(notice).not.toBeNull();
    expect(notice.querySelector('.font-mono').textContent).toMatch(
      /^Error code UPSTREAM_ERROR · .+ · req-7f3a9c$/
    );
    expect(notice.textContent).not.toContain('geheim-7f3a');
  });

  test('Given the search fails with 503 and a hostile X-Request-Id, then the notice shows code and time only and no element is injected', async () => {
    const data = loadFixture('errors/service-unavailable');
    await searchFailingWith(
      answerError(503, data, { 'x-request-id': '<img src=x onerror="window.__xssId=1">' })
    );
    const line = document.querySelector('[data-notice="unavailable"] .font-mono');
    expect(line.textContent).toMatch(/^Error code SERVICE_UNAVAILABLE · \d{1,2}:\d{2}(?: [AP]M)?$/);
    expect(document.querySelector('img')).toBeNull();
    expect(window.__xssId).toBeUndefined();
  });

  test('Given the server answers a code made of HTML, when the notice shows, then the code is left out for the HTTP status and creates no element', async () => {
    const data = problem('<img src=x onerror="window.__xssCode=1">', 500);
    await searchFailingWith(answerError(500, data));
    const line = document.querySelector('[data-notice="unavailable"] .font-mono');
    expect(line.textContent).toMatch(/^Error code HTTP 500 · /);
    expect(line.textContent).not.toContain('onerror');
    expect(document.querySelector('img')).toBeNull();
    expect(window.__xssCode).toBeUndefined();
  });
});

describe('codes that are names of Object members (security L5)', () => {
  test.each([['toString'], ['__proto__'], ['constructor'], ['hasOwnProperty']])(
    'Given a 403 with the code %s, then it maps by status like any unknown code, never to an inherited member',
    code => {
      const kind = noticeKindOf({ code, status: 403 });
      expect(kind).toBe('invalidRequest');
      expect(typeof kind).toBe('string');
    }
  );

  test.each([['toString'], ['__proto__'], ['constructor'], ['not-a-kind']])(
    'Given the notice is asked for the kind %s, when it renders, then it shows the "unavailable" notice with real words',
    kind => {
      render(
        <IFinderStateNotice kind={kind} error={{ code: null, status: 502 }} onRetry={() => {}} />
      );
      const notice = document.querySelector('[data-notice]');
      expect(notice.getAttribute('data-notice')).toBe('unavailable');
      expect(notice.textContent).toContain(enT(NOTICES.unavailable.titleKey));
      expect(notice.textContent).not.toMatch(/ifinderBrowser\.|function|\[object/);
    }
  );

  test('Given the title of an unknown kind, then it is the "unavailable" title', () => {
    expect(noticeTitleOf('__proto__', {}, enT)).toBe(enT(NOTICES.unavailable.titleKey));
  });
});

describe('the code on the support line must be a plain token (security I4)', () => {
  test.each([
    ['<img src=x onerror=alert(1)>'],
    ['UPSTREAM_ERROR\nInjected line'],
    ['A'.repeat(65)],
    ['CODE WITH SPACES']
  ])('Given the code %j, then the support line shows the HTTP status instead', code => {
    const line = supportLineOf({ code, status: 502, requestId: 'req-1' }, AT, 'en', enT);
    expect(line).toContain('HTTP 502');
    expect(line).not.toContain(code);
  });

  test('Given a plain code, then the support line shows it', () => {
    const line = supportLineOf({ code: 'UPSTREAM_ERROR', status: 502 }, AT, 'en', enT);
    expect(line).toContain('UPSTREAM_ERROR');
    expect(line).not.toContain('HTTP 502');
  });
});
