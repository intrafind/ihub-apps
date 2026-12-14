// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import {
  TOKEN_REFRESH_MARGIN_MS,
  createTokenProvider,
  resetSearchbarForTests,
  setSearchbarStylesActive,
  startSearchbar
} from '../../../client/src/features/ifinder-search/searchbarLoader';

const SETTINGS = {
  url: 'https://ifinder.example.com',
  scriptUrl: 'https://ifinder.example.com/js/entrypoint.js',
  configUrl: 'https://ifinder.example.com/configs/config.json'
};

/** Answers the next script iFinder's page would load: defines `window.IFS` and fires `load`. */
function serveScript(initClient = jest.fn().mockResolvedValue(undefined)) {
  const observer = new MutationObserver(() => {
    const script = document.getElementById('ifsearchbar');
    if (!script) return;
    observer.disconnect();
    window.IFS = { initClient };
    script.dispatchEvent(new Event('load'));
  });
  observer.observe(document.head, { childList: true });
  return initClient;
}

afterEach(() => {
  resetSearchbarForTests();
  delete window.IFS;
  document.head.querySelectorAll('link').forEach(link => link.remove());
});

/** Adds a stylesheet as the bundle does: a `<link>` at the end of `<head>`. */
function addStylesheet(href) {
  const link = document.createElement('link');
  link.rel = 'stylesheet';
  link.href = href;
  document.head.appendChild(link);
  return link;
}

describe('createTokenProvider', () => {
  test('reuses a token until shortly before it expires', async () => {
    let now = 1_000_000;
    const fetchToken = jest
      .fn()
      .mockResolvedValueOnce({ token: 'first', expiresAt: new Date(now + 300_000).toISOString() })
      .mockResolvedValueOnce({ token: 'second', expiresAt: new Date(now + 600_000).toISOString() });
    const provider = createTokenProvider(fetchToken, () => now);

    await expect(provider()).resolves.toBe('first');
    now += 300_000 - TOKEN_REFRESH_MARGIN_MS - 1;
    await expect(provider()).resolves.toBe('first');
    now += 2;
    await expect(provider()).resolves.toBe('second');
    expect(fetchToken).toHaveBeenCalledTimes(2);
  });

  test('times the renewal from expiresIn, whatever the browser clock says', async () => {
    // The browser clock is 10 minutes behind the server's: by expiresAt alone
    // the token would look good long after it expired.
    let now = 1_000_000;
    const serverNow = now + 600_000;
    const fetchToken = jest.fn().mockResolvedValue({
      token: 't',
      expiresAt: new Date(serverNow + 300_000).toISOString(),
      expiresIn: 300
    });
    const provider = createTokenProvider(fetchToken, () => now);

    await provider();
    now += 300_000 - TOKEN_REFRESH_MARGIN_MS - 1;
    await provider();
    expect(fetchToken).toHaveBeenCalledTimes(1);
    now += 2;
    await provider();
    expect(fetchToken).toHaveBeenCalledTimes(2);
  });

  test('keeps a short-lived token for half its life instead of renewing it on every call', async () => {
    let now = 1_000_000;
    const fetchToken = jest.fn().mockResolvedValue({
      token: 't',
      expiresAt: new Date(now + 40_000).toISOString(),
      expiresIn: 40
    });
    const provider = createTokenProvider(fetchToken, () => now);

    await provider();
    now += 19_999;
    await provider();
    expect(fetchToken).toHaveBeenCalledTimes(1);
    now += 2;
    await provider();
    expect(fetchToken).toHaveBeenCalledTimes(2);
  });

  test('lets concurrent callers share one request', async () => {
    const fetchToken = jest
      .fn()
      .mockResolvedValue({ token: 't', expiresAt: new Date(Date.now() + 300_000).toISOString() });
    const provider = createTokenProvider(fetchToken);

    await expect(Promise.all([provider(), provider(), provider()])).resolves.toEqual([
      't',
      't',
      't'
    ]);
    expect(fetchToken).toHaveBeenCalledTimes(1);
  });

  test('asks again after a failed request', async () => {
    const fetchToken = jest
      .fn()
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce({
        token: 't',
        expiresAt: new Date(Date.now() + 300_000).toISOString()
      });
    const provider = createTokenProvider(fetchToken);

    await expect(provider()).rejects.toThrow('offline');
    await expect(provider()).resolves.toBe('t');
  });
});

describe('startSearchbar', () => {
  test('loads the bundle from iFinder and starts it signed in by the token alone', async () => {
    const initClient = serveScript();
    const provider = jest.fn();

    await startSearchbar(SETTINGS, provider, 'auth:user-1');

    const script = document.getElementById('ifsearchbar');
    expect(script.src).toBe(SETTINGS.scriptUrl);
    expect(script.dataset.location).toBe('https://ifinder.example.com/js/entrypoint.css');
    expect(initClient).toHaveBeenCalledWith(
      expect.objectContaining({
        configurl: SETTINGS.configUrl,
        customConfig: {
          'ajax.baseUrl': 'https://ifinder.example.com/',
          defaultI18nPath: 'https://ifinder.example.com/i18n/'
        },
        withCredentials: false,
        callbacks: expect.objectContaining({ jwtTokenProvider: provider })
      })
    );
  });

  test("loads the translations from iFinder, not from the iHub page's host", async () => {
    const initClient = serveScript();
    await startSearchbar(SETTINGS, jest.fn(), 'auth:user-1');

    const { customConfig } = initClient.mock.calls[0][0];
    expect(customConfig.defaultI18nPath).toBe('https://ifinder.example.com/i18n/');
  });

  test("applies the admin's overrides over the addresses it derives", async () => {
    const initClient = serveScript();
    await startSearchbar(
      {
        ...SETTINGS,
        configUrl: 'https://cdn.example.com/ihub-config.json',
        customConfig: { defaultI18nPath: 'https://cdn.example.com/i18n/', 'ajax.timeout': 30000 }
      },
      jest.fn(),
      'auth:user-1'
    );

    expect(initClient).toHaveBeenCalledWith(
      expect.objectContaining({
        configurl: 'https://cdn.example.com/ihub-config.json',
        customConfig: {
          'ajax.baseUrl': 'https://ifinder.example.com/',
          defaultI18nPath: 'https://cdn.example.com/i18n/',
          'ajax.timeout': 30000
        }
      })
    );
  });

  test("starts with the admin's complete configuration instead of iFinder's config.json", async () => {
    const created = [];
    const revoked = [];
    URL.createObjectURL = jest.fn(blob => {
      created.push(blob);
      return 'blob:https://ihub.example.com/config-1';
    });
    URL.revokeObjectURL = jest.fn(url => revoked.push(url));
    const initClient = serveScript();
    try {
      await startSearchbar(
        { ...SETTINGS, config: { searchbar: { tabbar: { items: [] } } } },
        jest.fn(),
        'auth:user-1'
      );

      expect(initClient).toHaveBeenCalledWith(
        expect.objectContaining({ configurl: 'blob:https://ihub.example.com/config-1' })
      );
      expect(created[0].type).toBe('application/json');
      const text = await new Promise(resolve => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result);
        reader.readAsText(created[0]);
      });
      expect(JSON.parse(text)).toEqual({ searchbar: { tabbar: { items: [] } } });
      // Freed once the bundle has read it.
      expect(revoked).toEqual(['blob:https://ihub.example.com/config-1']);
    } finally {
      delete URL.createObjectURL;
      delete URL.revokeObjectURL;
    }
  });

  test('starts the bundle once per page load', async () => {
    const initClient = serveScript();
    await startSearchbar(SETTINGS, jest.fn(), 'auth:user-1');
    await startSearchbar(SETTINGS, jest.fn(), 'auth:user-1');

    expect(initClient).toHaveBeenCalledTimes(1);
    expect(document.querySelectorAll('#ifsearchbar')).toHaveLength(1);
  });

  test('asks for a reload when another user signed in', async () => {
    serveScript();
    await startSearchbar(SETTINGS, jest.fn(), 'auth:user-1');

    await expect(startSearchbar(SETTINGS, jest.fn(), 'auth:user-2')).rejects.toMatchObject({
      reload: true
    });
  });

  test('can be retried after the script failed to load', async () => {
    const observer = new MutationObserver(() => {
      const script = document.getElementById('ifsearchbar');
      if (!script) return;
      observer.disconnect();
      script.dispatchEvent(new Event('error'));
    });
    observer.observe(document.head, { childList: true });

    await expect(startSearchbar(SETTINGS, jest.fn(), 'auth:user-1')).rejects.toThrow(
      'could not be loaded'
    );
    expect(document.getElementById('ifsearchbar')).toBeNull();

    const initClient = serveScript();
    await startSearchbar(SETTINGS, jest.fn(), 'auth:user-1');
    expect(initClient).toHaveBeenCalledTimes(1);
  });
});

describe('setSearchbarStylesActive', () => {
  test("turns iFinder's stylesheets off when the page closes and on when it opens again", async () => {
    setSearchbarStylesActive(true);
    const initClient = serveScript(
      jest.fn().mockImplementation(() => {
        // Starting loads a chunk's stylesheet too.
        addStylesheet(`${SETTINGS.url}/js/123.css`);
        return Promise.resolve();
      })
    );
    const entrypointCss = addStylesheet(`${SETTINGS.url}/js/entrypoint.css`);
    const ihubCss = addStylesheet('https://ihub.example.com/assets/index.css');
    await startSearchbar(SETTINGS, jest.fn(), 'auth:user-1');
    expect(initClient).toHaveBeenCalled();
    const chunkCss = document.querySelector(`link[href="${SETTINGS.url}/js/123.css"]`);

    expect(entrypointCss.disabled).toBe(false);
    expect(chunkCss.disabled).toBe(false);

    setSearchbarStylesActive(false);
    expect(entrypointCss.disabled).toBe(true);
    expect(chunkCss.disabled).toBe(true);
    // iHub's own stylesheets are not touched.
    expect(ihubCss.disabled).toBeFalsy();

    setSearchbarStylesActive(true);
    expect(entrypointCss.disabled).toBe(false);
    expect(chunkCss.disabled).toBe(false);
  });

  test('keeps the stylesheets off when the page closed while the bundle was still starting', async () => {
    setSearchbarStylesActive(true);
    let finishStart;
    serveScript(
      jest.fn().mockImplementation(
        () =>
          new Promise(resolve => {
            finishStart = resolve;
          })
      )
    );
    const entrypointCss = addStylesheet(`${SETTINGS.url}/js/entrypoint.css`);
    const starting = startSearchbar(SETTINGS, jest.fn(), 'auth:user-1');
    await new Promise(resolve => setTimeout(resolve, 0));

    setSearchbarStylesActive(false);
    finishStart();
    await starting;

    expect(entrypointCss.disabled).toBe(true);
  });

  test('turns the stylesheet off after a failed start too', async () => {
    setSearchbarStylesActive(true);
    serveScript(jest.fn().mockRejectedValue(new Error('iFinder is down')));
    const entrypointCss = addStylesheet(`${SETTINGS.url}/js/entrypoint.css`);
    await expect(startSearchbar(SETTINGS, jest.fn(), 'auth:user-1')).rejects.toThrow(
      'iFinder is down'
    );

    setSearchbarStylesActive(false);

    expect(entrypointCss.disabled).toBe(true);
  });
});
