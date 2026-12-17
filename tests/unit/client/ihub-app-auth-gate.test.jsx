// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The sign-in inside `<ihub-app>` in a host page: only the methods that stay on
 * the page, and the form moves with the app when the host replaces the element.
 */
import fs from 'node:fs';
import path from 'node:path';

const gateFile = name =>
  fs.readFileSync(path.resolve(__dirname, '../../../client/src/auth-gate', name), 'utf8');
const GATE_SOURCE = `${gateFile('i18n.js')}\n${gateFile('auth-gate.js')}`;

const OIDC = { enabled: true, providers: [{ name: 'corp', displayName: 'Corp SSO' }] };
const status = authMethods => ({
  success: true,
  authenticated: false,
  authMode: 'local',
  authMethods
});

const settle = () => new Promise(resolve => setTimeout(resolve, 0));

async function runGate(authMethods, { element }) {
  document.body.innerHTML = '<div id="auth-gate-root"></div>';
  if (element) {
    window.__AUTH_GATE_ELEMENT__ = true;
    window.__IHUB_SERVER_URL__ = 'https://ihub.example.com';
  } else {
    window.__AUTH_GATE_DEV_MODE__ = true;
  }
  global.fetch = jest.fn(async () => ({ ok: true, json: async () => status(authMethods) }));
  new Function(GATE_SOURCE)();
  await settle();
  return document.getElementById('auth-gate-root');
}

afterEach(() => {
  delete window.__AUTH_GATE_ELEMENT__;
  delete window.__AUTH_GATE_DEV_MODE__;
  delete window.__IHUB_SERVER_URL__;
  delete global.fetch;
  document.body.innerHTML = '';
});

describe('the sign-in methods', () => {
  const ALL = { local: { enabled: true }, oidc: OIDC, ntlm: { enabled: true } };

  test('in a host page are only those that do not leave it', async () => {
    const root = await runGate(ALL, { element: true });
    expect(root.querySelector('input[type="password"]')).not.toBeNull();
    expect(root.textContent).not.toMatch(/Corp SSO|Windows/);
  });

  test("on iHub's own page are all", async () => {
    const root = await runGate(ALL, { element: false });
    expect(root.textContent).toMatch(/Corp SSO/);
    expect(root.textContent).toMatch(/Windows/);
  });

  test('when none is left, the person is sent to the iHub page', async () => {
    const root = await runGate({ oidc: OIDC }, { element: true });
    expect(root.textContent).not.toContain('Corp SSO');
    expect(root.textContent).toContain('https://ihub.example.com');
  });
});

describe('a stored authToken the server rejects', () => {
  const runWithToken = async element => {
    localStorage.setItem('authToken', 'stored-token');
    document.body.innerHTML = '<div id="auth-gate-root"></div>';
    if (element) window.__AUTH_GATE_ELEMENT__ = true;
    else window.__AUTH_GATE_DEV_MODE__ = true;
    global.fetch = jest.fn(async () => ({
      ok: true,
      json: async () => ({ ...status({ local: { enabled: true } }), bearerTokenRejected: true })
    }));
    new Function(GATE_SOURCE)();
    await settle();
    expect(global.fetch).toHaveBeenCalled();
    return JSON.stringify(global.fetch.mock.calls);
  };
  afterEach(() => localStorage.clear());

  test("in a host page is the host's: neither sent nor removed", async () => {
    expect(await runWithToken(true)).not.toContain('stored-token');
    expect(localStorage.getItem('authToken')).toBe('stored-token');
  });

  test("on iHub's own page is sent once and removed", async () => {
    expect(await runWithToken(false)).toContain('stored-token');
    expect(localStorage.getItem('authToken')).toBeNull();
  });
});

describe('a shared chat opened in a host page', () => {
  afterEach(() => window.history.replaceState(null, '', '/'));

  test.each([
    ['#/share/abc', false],
    ['#/apps/translator', true]
  ])('%s asks for a sign-in: %s', async (hash, asks) => {
    window.history.replaceState(null, '', `/portal${hash}`);
    const root = await runGate({ local: { enabled: true } }, { element: true });
    expect(root.querySelector('input[type="password"]') !== null).toBe(asks);
  });
});

describe('when the host page adds the element again', () => {
  const LOCAL = { local: { enabled: true } };
  const answer = data => {
    global.fetch = jest.fn(async () => ({ ok: true, json: async () => data }));
  };
  const hidden = root => {
    root.className = 'ag-hidden';
    root.textContent = '';
  };

  test('the sign-in shows if the session has ended', async () => {
    const root = await runGate(LOCAL, { element: true });
    hidden(root);
    window.__authGate.recheck();
    await settle();
    await settle();
    expect(window.__authGate.isVisible()).toBe(true);
    expect(root.querySelector('input[type="password"]')).not.toBeNull();
  });

  test('it stays hidden while the session is valid', async () => {
    const root = await runGate(LOCAL, { element: true });
    hidden(root);
    answer({ ...status(LOCAL), authenticated: true });
    window.__authGate.recheck();
    await settle();
    expect(window.__authGate.isVisible()).toBe(false);
  });

  test('a form that is already shown keeps what was typed', async () => {
    const root = await runGate(LOCAL, { element: true });
    const input = root.querySelector('input[type="password"]');
    window.__authGate.recheck();
    await settle();
    expect(root.querySelector('input[type="password"]')).toBe(input);
  });
});

test('the sign-in form moves to a new element when the first one was removed', () => {
  jest.doMock('../../../client/src/auth-gate/auth-gate.css?inline', () => '', { virtual: true });
  jest.doMock('../../../client/src/auth-gate/i18n.js?raw', () => '', { virtual: true });
  jest.doMock('../../../client/src/auth-gate/auth-gate.js?raw', () => '', { virtual: true });
  const { startAuthGate } = require('../../../client/src/embed/authGate.js');
  const first = document.createElement('ihub-app');
  const second = document.createElement('ihub-app');
  document.body.append(first);
  startAuthGate(first, 'https://ihub.example.com');
  const form = document.createElement('form');
  first.querySelector('#auth-gate-root').append(form);

  window.__authGate = { recheck: jest.fn() };
  first.remove();
  document.body.append(second);
  startAuthGate(second, 'https://ihub.example.com');

  expect(second.querySelector('#auth-gate-root form')).toBe(form);
  expect(document.querySelectorAll('#auth-gate-root')).toHaveLength(1);
  expect(window.__authGate.recheck).toHaveBeenCalledTimes(1);
});
