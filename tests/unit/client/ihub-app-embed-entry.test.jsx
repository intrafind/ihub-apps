// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The npm package's entry (client/src/embed/index.js): `api-base` decides
 * where the app's requests go, before anything of the app is loaded; without a
 * valid address the element shows why and loads nothing.
 */

const mockStartEmbeddedApp = jest.fn();

jest.mock('../../../client/src/embed/embedApp.jsx', () => ({
  startEmbeddedApp: () => {
    mockStartEmbeddedApp();
    return Promise.resolve(() => () => {});
  }
}));

// runtimeBasePath reads `import.meta`, which jest's CommonJS cannot load; a
// stand-in that keeps the override like the real one.
jest.mock('../../../client/src/utils/runtimeBasePath', () => {
  let override = null;
  return {
    setApiBaseUrlOverride: jest.fn(url => {
      override = url;
    }),
    getApiBaseUrlOverride: () => override
  };
});

const { prepareElement } = require('../../../client/src/embed/index.js');
const { setApiBaseUrlOverride } = require('../../../client/src/utils/runtimeBasePath');
const { isElementEmbed } = require('../../../client/src/utils/elementEmbed');

const settle = () => new Promise(resolve => setTimeout(resolve, 0));

function element(apiBase) {
  const el = document.createElement('ihub-app');
  if (apiBase !== undefined) el.setAttribute('api-base', apiBase);
  return el;
}

describe('before a valid api-base', () => {
  let consoleError;
  beforeEach(() => {
    consoleError = jest.spyOn(console, 'error').mockImplementation(() => {});
  });
  afterEach(() => consoleError.mockRestore());

  test.each([
    ['missing', undefined],
    ['relative', '/ihub'],
    ['another scheme', 'javascript:alert(1)'],
    ['with credentials', 'https://user:secret@ihub.example.com']
  ])('refuses an api-base that is %s, shows why and loads nothing', async (_name, value) => {
    const el = element(value);
    document.body.append(el);
    await settle();

    expect(prepareElement(element(value))).toBe(false);
    expect(el.querySelector('.ihub-app-error')?.textContent).toMatch(/api-base/);
    expect(mockStartEmbeddedApp).not.toHaveBeenCalled();
    expect(setApiBaseUrlOverride).not.toHaveBeenCalled();
    expect(isElementEmbed()).toBe(false);
    // The value may contain credentials: never in the console.
    expect(JSON.stringify(consoleError.mock.calls)).not.toContain('secret');
    el.remove();
  });
});

test('a valid api-base points the API at the server and loads the app', async () => {
  const el = element('https://ihub.example.com/ihub/');
  document.body.append(el);
  await settle();

  expect(setApiBaseUrlOverride).toHaveBeenCalledWith('https://ihub.example.com/ihub');
  expect(isElementEmbed()).toBe(true);
  expect(mockStartEmbeddedApp).toHaveBeenCalledTimes(1);
  el.remove();
});

test('a second element with another api-base keeps the first server and warns', () => {
  const consoleWarn = jest.spyOn(console, 'warn').mockImplementation(() => {});

  // A fresh copy of the entry: the test does not depend on the ones before it.
  jest.isolateModules(() => {
    const entry = require('../../../client/src/embed/index.js');
    const basePath = require('../../../client/src/utils/runtimeBasePath');
    expect(entry.prepareElement(element('https://ihub.example.com/ihub'))).toBe(true);
    expect(consoleWarn).not.toHaveBeenCalled();

    expect(entry.prepareElement(element('https://other.example.com'))).toBe(true);
    expect(basePath.getApiBaseUrlOverride()).toBe('https://ihub.example.com/ihub');
  });
  expect(consoleWarn).toHaveBeenCalledWith(expect.stringContaining('other.example.com'));
  consoleWarn.mockRestore();
});

describe('the path attribute', () => {
  const { routeFromPathAttribute } = require('../../../client/src/embed/route.js');

  test.each([
    ['/apps/translator', '/apps/translator'],
    [' /chats ', '/chats'],
    ['/apps/x?prompt=a#b', '/apps/x?prompt=a#b']
  ])('opens the app route %j', (value, route) => {
    expect(routeFromPathAttribute(value)).toBe(route);
  });

  test.each([
    [null],
    [''],
    ['apps'],
    ['//evil.example.com'],
    ['https://evil.example.com/'],
    ['/\\evil']
  ])('ignores %j, which is no path of the app', value => {
    expect(routeFromPathAttribute(value)).toBeNull();
  });
});

describe('the mode attribute', () => {
  const { applyModeAttribute } = require('../../../client/src/embed/mode.js');
  const html = document.documentElement;

  beforeEach(() => {
    localStorage.clear();
    delete html.dataset.theme;
    html.classList.remove('dark');
  });

  test('dark makes the app dark and is saved', () => {
    expect(applyModeAttribute('dark')).toBe('dark');
    expect(html.dataset.theme).toBe('dark');
    expect(html.classList.contains('dark')).toBe(true);
    expect(localStorage.getItem('ih-dark-mode')).toBe('dark');
  });

  test.each([['light'], ['family'], [' Family ']])('%j makes the app light', value => {
    localStorage.setItem('ih-dark-mode', 'dark');
    html.classList.add('dark');
    expect(applyModeAttribute(value)).toBe('light');
    expect(html.classList.contains('dark')).toBe(false);
    // The sign-in stays light on a dark system (auth-gate.css).
    expect(html.dataset.ihColorScheme).toBe('light');
    expect(localStorage.getItem('ih-dark-mode')).toBe('light');
  });

  test.each([[null], [''], ['night']])('%j keeps the saved choice', value => {
    localStorage.setItem('ih-dark-mode', 'dark');
    expect(applyModeAttribute(value)).toBeNull();
    expect(localStorage.getItem('ih-dark-mode')).toBe('dark');
  });
});
