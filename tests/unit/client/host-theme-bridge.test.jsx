// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The host theme bridge, protocol version 1 (`client/src/features/embed/`): iHub inside iFinder
 * takes iFinder's colours live.
 *
 * Locked in here:
 * - a message is only taken from `window.parent` and an allowed origin; an install without a
 *   list accepts only its own origin,
 * - only version 1 and a plain `tokens` object are accepted; unknown keys are ignored, invalid
 *   values dropped one by one,
 * - the contrast guard keeps iHub's own primary for a pale yellow and takes IntraFind navy,
 * - the values go into `:root[data-host-theme]` with `setProperty`, a later message replaces them,
 * - `ready` is posted to the host origin only, after the listener is registered,
 * - the neutral wait (`data-host-theme-pending`) ends after one second at the latest.
 */

import {
  HOST_THEME_OUTCOMES,
  buildHostThemeDeclarations,
  evaluateHostThemeMessage,
  resolveAllowedHostOrigins
} from '../../../client/src/features/embed/hostThemeProtocol';
import {
  HOST_THEME_STYLE_ID,
  connectHostTheme,
  startHostThemeBridge
} from '../../../client/src/features/embed/hostThemeBridge';
import {
  HOST_THEME_PENDING_ATTRIBUTE,
  HOST_THEME_PENDING_TIMEOUT_MS,
  HOST_THEME_SESSION_KEY,
  canonicalHostOrigin,
  clearHostThemePending,
  getHostThemeRequest,
  markHostThemePending,
  rememberHostThemeRequest
} from '../../../client/src/features/embed/hostThemeRequest';
import {
  EMBED_MODE_KEY,
  activateEmbedMode,
  removeSessionValue,
  resetEmbedSession
} from '../../../client/src/utils/embedMode';
import {
  applyThemeToDocument,
  setThemePreference
} from '../../../client/src/utils/themePreference';
import {
  applyContrastToDocument,
  setContrastPreference
} from '../../../client/src/utils/contrastPreference';

import { contrastRatio, mixOklab, toHex } from '../../../shared/theme/contrast';

const HOST = 'https://ifinder.example.com';
const NAVY = '#003557';
const PALE_YELLOW = '#fff3b0';

/** A parent window that records what iHub posts to it. */
const makeParent = () => ({ postMessage: jest.fn() });

/** A theme message as iFinder sends it. */
const themeMessage = (tokens, extra = {}) => ({
  type: 'ihub:host-theme',
  version: 1,
  colorScheme: 'light',
  enhancedAccessibility: false,
  tokens,
  ...extra
});

const context = parent => ({
  parentWindow: parent,
  allowedOrigins: [HOST],
  cssSupports: () => true,
  look: 'intrafind'
});

afterEach(() => {
  document.documentElement.removeAttribute('data-host-theme');
  document.documentElement.removeAttribute(HOST_THEME_PENDING_ATTRIBUTE);
  document.getElementById(HOST_THEME_STYLE_ID)?.remove();
  resetEmbedSession();
  removeSessionValue(EMBED_MODE_KEY);
  applyThemeToDocument(false);
  applyContrastToDocument(false);
  jest.useRealTimers();
  jest.restoreAllMocks();
});

describe('allowed origins', () => {
  test('without a list only iHub’s own origin is allowed', () => {
    expect(resolveAllowedHostOrigins([], 'https://ihub.example.com')).toEqual([
      'https://ihub.example.com'
    ]);
    expect(resolveAllowedHostOrigins(undefined, 'https://ihub.example.com')).toEqual([
      'https://ihub.example.com'
    ]);
  });

  test('the configured list replaces the own origin and is canonical', () => {
    expect(
      resolveAllowedHostOrigins(
        [`${HOST}/`, HOST, 'javascript:alert(1)'],
        'https://ihub.example.com'
      )
    ).toEqual([HOST]);
  });

  test('hostOrigin must be a bare http(s) origin', () => {
    expect(canonicalHostOrigin(`${HOST}/`)).toBe(HOST);
    expect(canonicalHostOrigin(`${HOST}/search`)).toBeNull();
    expect(canonicalHostOrigin('*')).toBeNull();
    expect(canonicalHostOrigin('data:text/html,x')).toBeNull();
  });
});

describe('evaluateHostThemeMessage', () => {
  test('ignores messages that are not theme messages, without an outcome', () => {
    const parent = makeParent();
    for (const data of [null, 'text', { type: 'other' }, { type: 'ihub:host-theme-ready' }]) {
      expect(
        evaluateHostThemeMessage({ data, origin: HOST, source: parent }, context(parent))
      ).toEqual({ outcome: null });
    }
  });

  test('rejects a message that is not from window.parent', () => {
    const parent = makeParent();
    const result = evaluateHostThemeMessage(
      { data: themeMessage({ '--ifs-primary-color': NAVY }), origin: HOST, source: {} },
      context(parent)
    );
    expect(result.outcome).toBe('rejected_origin');
    expect(result.tokens).toBeUndefined();
  });

  test('rejects a message from an origin that is not allowed', () => {
    const parent = makeParent();
    const result = evaluateHostThemeMessage(
      {
        data: themeMessage({ '--ifs-primary-color': NAVY }),
        origin: 'https://evil.example.com',
        source: parent
      },
      context(parent)
    );
    expect(result.outcome).toBe('rejected_origin');
  });

  test.each([
    ['another version', themeMessage({}, { version: 2 })],
    ['no version', themeMessage({}, { version: undefined })],
    ['tokens as an array', themeMessage([])],
    ['tokens as text', themeMessage('--ifs-primary-color: red')],
    ['a non-boolean enhancedAccessibility', themeMessage({}, { enhancedAccessibility: 'yes' })],
    [
      'more than 64 entries',
      themeMessage(Object.fromEntries(Array.from({ length: 65 }, (_, i) => [`--ifs-x${i}`, 'red'])))
    ]
  ])('rejects the shape: %s', (_label, data) => {
    const parent = makeParent();
    const result = evaluateHostThemeMessage(
      { data, origin: HOST, source: parent },
      context(parent)
    );
    expect(result.outcome).toBe('rejected_shape');
  });

  test('applies valid values and ignores unknown keys without counting them as invalid', () => {
    const parent = makeParent();
    const result = evaluateHostThemeMessage(
      {
        data: themeMessage({
          '--ifs-primary-color': 'hsla(130, 48%, 35%, 1)',
          '--ifs-font__standard': '"LatoLatinWeb", Arial, sans-serif',
          '--ifs-border-radius': '6px',
          '--ifs-future-token': 'red'
        }),
        origin: HOST,
        source: parent
      },
      context(parent)
    );
    expect(result.outcome).toBe('applied');
    expect(result.tokens).toEqual({
      '--if-primary': 'hsla(130, 48%, 35%, 1)',
      '--if-font-sans': 'Lato, Arial, sans-serif',
      '--if-radius-control': '6px'
    });
    expect(result.colorScheme).toBe('light');
    expect(result.enhancedAccessibility).toBe(false);
  });

  test('drops invalid values one by one and reports partially_invalid', () => {
    const parent = makeParent();
    const result = evaluateHostThemeMessage(
      {
        data: themeMessage({
          '--ifs-primary-color': NAVY,
          '--ifs-border-color': 'url(https://evil.example.com/x.png)',
          '--ifs-focus-color': 'red; background: url(x)',
          '--ifs-font__standard': 'Comic Sans MS'
        }),
        origin: HOST,
        source: parent
      },
      context(parent)
    );
    expect(result.outcome).toBe('partially_invalid');
    expect(result.droppedCount).toBe(3);
    expect(result.tokens).toEqual({ '--if-primary': NAVY });
  });

  test('a font the admin allows is accepted', () => {
    const parent = makeParent();
    const result = evaluateHostThemeMessage(
      {
        data: themeMessage({ '--ifs-font__standard': "'Comic Sans MS', sans-serif" }),
        origin: HOST,
        source: parent
      },
      { ...context(parent), fontAllowlist: ['Comic Sans MS'] }
    );
    expect(result.outcome).toBe('applied');
    expect(result.tokens['--if-font-sans']).toBe("'Comic Sans MS', sans-serif");
  });

  test('passes values through cssSupports', () => {
    const parent = makeParent();
    const cssSupports = jest.fn(() => false);
    const result = evaluateHostThemeMessage(
      { data: themeMessage({ '--ifs-primary-color': NAVY }), origin: HOST, source: parent },
      { ...context(parent), cssSupports }
    );
    expect(cssSupports).toHaveBeenCalledWith('color', NAVY);
    expect(result.outcome).toBe('partially_invalid');
    expect(result.tokens).toEqual({});
  });

  test('contrast guard: IntraFind navy is taken as it is', () => {
    const parent = makeParent();
    const result = evaluateHostThemeMessage(
      { data: themeMessage({ '--ifs-primary-color': NAVY }), origin: HOST, source: parent },
      context(parent)
    );
    expect(result.outcome).toBe('applied');
    expect(result.tokens['--if-primary']).toBe(NAVY);
  });

  test('contrast guard: a pale yellow primary falls back to iHub’s own, in both looks', () => {
    const parent = makeParent();
    for (const look of ['intrafind', 'classic']) {
      const result = evaluateHostThemeMessage(
        {
          data: themeMessage({
            '--ifs-primary-color': PALE_YELLOW,
            '--ifs-primary-color__hover': '#ffe680',
            '--ifs-border-radius': '4px'
          }),
          origin: HOST,
          source: parent
        },
        { ...context(parent), look }
      );
      expect(result.outcome).toBe('contrast_fallback');
      expect(result.fallbackCount).toBe(1);
      expect(result.tokens).toEqual({ '--if-radius-control': '4px' });
    }
  });

  test('every outcome is one of the closed set', () => {
    expect(HOST_THEME_OUTCOMES).toEqual([
      'applied',
      'rejected_origin',
      'rejected_shape',
      'partially_invalid',
      'contrast_fallback'
    ]);
  });
});

describe('buildHostThemeDeclarations', () => {
  test('light: the tokens, the derived hover and the ramp, built from var() only', () => {
    const declarations = buildHostThemeDeclarations({ '--if-primary': NAVY, '--if-fg': '#222' });
    expect(declarations['--if-primary']).toBe(NAVY);
    expect(declarations['--if-fg']).toBe('#222');
    expect(declarations['--if-primary-hover']).toBe(
      'color-mix(in oklab, var(--if-primary) 90%, black)'
    );
    expect(declarations['--if-primary-50']).toBe(
      'color-mix(in oklab, var(--if-primary) 8%, white)'
    );
    expect(declarations['--if-primary-600']).toBeUndefined();
    // No host value inside an expression: a value is the host's, whole, or a var() expression.
    for (const value of Object.values(declarations)) {
      if (value !== NAVY) expect(value).not.toContain(NAVY);
    }
    // The customer-theme inputs follow the host too.
    expect(declarations['--ih-primary']).toBe(NAVY);
    expect(declarations['--ih-text']).toBe('#222');
  });

  test('a dark host surface keeps secondary and muted text readable', () => {
    const surface = '#1f2937';
    const text = '#f9fafb';
    const declarations = buildHostThemeDeclarations({
      '--if-bg': '#111827',
      '--if-surface': surface,
      '--if-fg': text
    });
    // Secondary text tokens read --ih-text (tokens.css), so they follow the host's light text.
    expect(declarations['--ih-text']).toBe(text);
    expect(declarations['--ih-surface']).toBe(surface);
    // Muted text is mixed from the text and the surface, with 4.5:1.
    const muted = /^color-mix\(in oklab, var\(--if-fg\) (\d+)%, var\(--if-surface\)\)$/.exec(
      declarations['--ih-text-muted']
    );
    expect(muted).not.toBeNull();
    const mutedHex = toHex(mixOklab(text, surface, Number(muted[1]) / 100));
    expect(contrastRatio(mutedHex, surface)).toBeGreaterThanOrEqual(4.5);
    // Fills and the control border on the host surface are derived as well.
    expect(declarations['--ih-control']).toMatch(/var\(--if-surface\)/);
    const border = /var\(--if-surface\) (\d+)%/.exec(declarations['--ih-border-control']);
    const borderHex = border ? toHex(mixOklab(surface, text, Number(border[1]) / 100)) : text;
    expect(contrastRatio(borderHex, surface)).toBeGreaterThanOrEqual(3);
  });

  test('an explicit host muted colour wins over the derived one', () => {
    const declarations = buildHostThemeDeclarations({
      '--if-fg': '#222222',
      '--if-fg-muted': '#555555'
    });
    expect(declarations['--if-fg-muted']).toBe('#555555');
    expect(declarations['--ih-text-muted']).toBe('#555555');
  });

  test('an explicit hover colour wins over the derived one', () => {
    expect(
      buildHostThemeDeclarations({ '--if-primary': NAVY, '--if-primary-hover': '#002a45' })[
        '--if-primary-hover'
      ]
    ).toBe('#002a45');
  });

  test('enhanced contrast: only the font, the radius and a darker primary', () => {
    const declarations = buildHostThemeDeclarations(
      { '--if-primary': NAVY, '--if-fg': '#555', '--if-radius-control': '4px' },
      { moreContrast: true }
    );
    expect(declarations['--if-fg']).toBeUndefined();
    expect(declarations['--if-host-primary']).toBe(NAVY);
    expect(declarations['--if-primary']).toBe(
      'color-mix(in oklab, var(--if-host-primary) 78%, black)'
    );
    expect(declarations['--if-radius-control']).toBe('4px');
  });

  test('dark: only the font and the radius', () => {
    expect(
      buildHostThemeDeclarations(
        { '--if-primary': NAVY, '--if-font-sans': 'Lato, sans-serif' },
        { dark: true }
      )
    ).toEqual({ '--if-font-sans': 'Lato, sans-serif' });
  });
});

describe('connectHostTheme', () => {
  /** A frame window around the test document, with a recorded listener. */
  const makeWin = parent => {
    const listeners = [];
    return {
      document,
      parent,
      CSS: { supports: () => true },
      addEventListener: (type, listener) => listeners.push(listener),
      removeEventListener: (type, listener) => listeners.splice(listeners.indexOf(listener), 1),
      dispatch: event => listeners.forEach(listener => listener(event)),
      listeners
    };
  };
  const hostRuleStyle = () => document.getElementById(HOST_THEME_STYLE_ID).sheet.cssRules[0].style;

  beforeEach(() => {
    setThemePreference('light');
    setContrastPreference('auto');
  });

  test('registers the listener, then posts ready to the host origin only', () => {
    const parent = makeParent();
    const win = makeWin(parent);
    parent.postMessage.mockImplementation(() => {
      expect(win.listeners).toHaveLength(1);
    });
    const stop = connectHostTheme({ win, hostOrigin: HOST, allowedOrigins: [HOST] });
    expect(parent.postMessage).toHaveBeenCalledTimes(1);
    expect(parent.postMessage).toHaveBeenCalledWith(
      { type: 'ihub:host-theme-ready', version: 1 },
      HOST
    );
    stop();
    expect(win.listeners).toHaveLength(0);
  });

  test('applies a theme into :root[data-host-theme] and replaces it on the next message', () => {
    const parent = makeParent();
    const win = makeWin(parent);
    const outcomes = [];
    markHostThemePending();
    const stop = connectHostTheme({
      win,
      hostOrigin: HOST,
      allowedOrigins: [HOST],
      onOutcome: outcome => outcomes.push(outcome)
    });

    win.dispatch({
      data: themeMessage({ '--ifs-primary-color': NAVY, '--ifs-border-color': '#cccccc' }),
      origin: HOST,
      source: parent
    });
    const rule = document.getElementById(HOST_THEME_STYLE_ID).sheet.cssRules[0];
    expect(rule.selectorText).toBe(':root[data-host-theme]');
    expect(hostRuleStyle().getPropertyValue('--if-primary')).toBe(NAVY);
    expect(hostRuleStyle().getPropertyValue('--if-border')).toBe('#cccccc');
    expect(document.documentElement.hasAttribute('data-host-theme')).toBe(true);
    expect(document.documentElement.hasAttribute(HOST_THEME_PENDING_ATTRIBUTE)).toBe(false);

    win.dispatch({
      data: themeMessage({ '--ifs-primary-color': '#8a1538' }),
      origin: HOST,
      source: parent
    });
    expect(hostRuleStyle().getPropertyValue('--if-primary')).toBe('#8a1538');
    expect(hostRuleStyle().getPropertyValue('--if-border')).toBe('');
    expect(outcomes).toEqual(['applied', 'applied']);
    stop();
    expect(document.getElementById(HOST_THEME_STYLE_ID)).toBeNull();
  });

  test('ignores a theme from another origin or window and leaves the page as it was', () => {
    const parent = makeParent();
    const win = makeWin(parent);
    const outcomes = [];
    const stop = connectHostTheme({
      win,
      hostOrigin: HOST,
      allowedOrigins: [HOST],
      onOutcome: outcome => outcomes.push(outcome)
    });
    win.dispatch({
      data: themeMessage({ '--ifs-primary-color': NAVY }),
      origin: 'https://evil.example.com',
      source: parent
    });
    win.dispatch({
      data: themeMessage({ '--ifs-primary-color': NAVY }),
      origin: HOST,
      source: win
    });
    expect(outcomes).toEqual(['rejected_origin', 'rejected_origin']);
    expect(document.documentElement.hasAttribute('data-host-theme')).toBe(false);
    expect(document.getElementById(HOST_THEME_STYLE_ID)).toBeNull();
    stop();
  });

  test('colorScheme light forces light, enhancedAccessibility switches on enhanced contrast', () => {
    setThemePreference('dark');
    const parent = makeParent();
    const win = makeWin(parent);
    const stop = connectHostTheme({ win, hostOrigin: HOST, allowedOrigins: [HOST] });
    jest.spyOn(console, 'debug').mockImplementation(() => {});

    win.dispatch({
      data: themeMessage({ '--ifs-primary-color': NAVY }, { enhancedAccessibility: true }),
      origin: HOST,
      source: parent
    });
    expect(document.documentElement.classList.contains('dark')).toBe(false);
    expect(document.documentElement.getAttribute('data-contrast')).toBe('more');
    expect(hostRuleStyle().getPropertyValue('--if-host-primary')).toBe(NAVY);

    win.dispatch({
      data: themeMessage({ '--ifs-primary-color': NAVY }, { enhancedAccessibility: false }),
      origin: HOST,
      source: parent
    });
    expect(hostRuleStyle().getPropertyValue('--if-primary')).toBe(NAVY);
    stop();
  });

  test('the debug log carries the outcome and counts, never a value or an origin', () => {
    const debug = jest.spyOn(console, 'debug').mockImplementation(() => {});
    const parent = makeParent();
    const win = makeWin(parent);
    const stop = connectHostTheme({ win, hostOrigin: HOST, allowedOrigins: [HOST] });
    win.dispatch({
      data: themeMessage({ '--ifs-primary-color': PALE_YELLOW, '--ifs-border-color': 'url(x)' }),
      origin: HOST,
      source: parent
    });
    const logged = JSON.stringify(debug.mock.calls);
    expect(logged).toContain('contrast_fallback');
    expect(logged).not.toContain(PALE_YELLOW);
    expect(logged).not.toContain(HOST);
    expect(logged).not.toContain('--ifs-');
    stop();
  });
});

describe('the frame request and the neutral wait', () => {
  test('remembers hostTheme=1 with a valid hostOrigin, in embed mode only', () => {
    expect(rememberHostThemeRequest(`hostTheme=1&hostOrigin=${HOST}`, false)).toBe(false);
    expect(rememberHostThemeRequest('hostTheme=1&hostOrigin=*', true)).toBe(false);
    expect(rememberHostThemeRequest(`hostTheme=0&hostOrigin=${HOST}`, true)).toBe(false);
    expect(rememberHostThemeRequest(`hostTheme=1&hostOrigin=${HOST}`, true)).toBe(true);
    expect(sessionStorage.getItem(HOST_THEME_SESSION_KEY)).toBe(
      JSON.stringify({ hostOrigin: HOST })
    );
  });

  test('the request counts only in embed mode', () => {
    rememberHostThemeRequest(`hostTheme=1&hostOrigin=${HOST}`, true);
    // jsdom is not framed: embed mode needs embed=true in the URL.
    window.history.replaceState(null, '', '/?embed=true');
    activateEmbedMode();
    expect(getHostThemeRequest()).toEqual({ hostOrigin: HOST });
    window.history.replaceState(null, '', '/');
    expect(getHostThemeRequest()).toBeNull();
  });

  test('neutral greys end after one second at the latest', () => {
    jest.useFakeTimers();
    markHostThemePending();
    expect(document.documentElement.hasAttribute(HOST_THEME_PENDING_ATTRIBUTE)).toBe(true);
    jest.advanceTimersByTime(HOST_THEME_PENDING_TIMEOUT_MS - 1);
    expect(document.documentElement.hasAttribute(HOST_THEME_PENDING_ATTRIBUTE)).toBe(true);
    jest.advanceTimersByTime(1);
    expect(document.documentElement.hasAttribute(HOST_THEME_PENDING_ATTRIBUTE)).toBe(false);
    expect(HOST_THEME_PENDING_TIMEOUT_MS).toBe(1000);
  });

  test('the first theme ends the wait early', () => {
    jest.useFakeTimers();
    markHostThemePending();
    clearHostThemePending();
    expect(document.documentElement.hasAttribute(HOST_THEME_PENDING_ATTRIBUTE)).toBe(false);
  });
});

describe('startHostThemeBridge', () => {
  const framedWin = parent => ({
    document,
    parent,
    location: { origin: 'https://ihub.example.com' },
    CSS: { supports: () => true },
    addEventListener: () => {},
    removeEventListener: () => {}
  });

  beforeEach(() => {
    window.history.replaceState(null, '', '/?embed=true');
    activateEmbedMode();
  });
  afterEach(() => window.history.replaceState(null, '', '/'));

  test('does nothing without a request', async () => {
    const parent = makeParent();
    expect(
      await startHostThemeBridge({ loadSettings: async () => ({}), win: framedWin(parent) })
    ).toBeNull();
    expect(parent.postMessage).not.toHaveBeenCalled();
  });

  test('does not post ready to a host that is not allowed, and ends the wait', async () => {
    rememberHostThemeRequest(`hostTheme=1&hostOrigin=${HOST}`, true);
    markHostThemePending();
    jest.spyOn(console, 'debug').mockImplementation(() => {});
    const parent = makeParent();
    const stop = await startHostThemeBridge({
      loadSettings: async () => ({ follow: true, allowedOrigins: [], fontAllowlist: [] }),
      win: framedWin(parent)
    });
    expect(stop).toBeNull();
    expect(parent.postMessage).not.toHaveBeenCalled();
    expect(document.documentElement.hasAttribute(HOST_THEME_PENDING_ATTRIBUTE)).toBe(false);
  });

  test('does nothing when the admin chose ignore', async () => {
    rememberHostThemeRequest(`hostTheme=1&hostOrigin=${HOST}`, true);
    const parent = makeParent();
    const stop = await startHostThemeBridge({
      loadSettings: async () => ({ follow: false, allowedOrigins: [HOST] }),
      win: framedWin(parent)
    });
    expect(stop).toBeNull();
    expect(parent.postMessage).not.toHaveBeenCalled();
  });

  test('posts ready to an allowed host', async () => {
    rememberHostThemeRequest(`hostTheme=1&hostOrigin=${HOST}`, true);
    const parent = makeParent();
    const stop = await startHostThemeBridge({
      loadSettings: async () => ({ follow: true, allowedOrigins: [HOST], fontAllowlist: [] }),
      win: framedWin(parent)
    });
    expect(parent.postMessage).toHaveBeenCalledWith(
      { type: 'ihub:host-theme-ready', version: 1 },
      HOST
    );
    stop();
  });
});
