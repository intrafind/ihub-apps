// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The package build's rewrite for a host's bundler
 * (client/vite-plugins/bundler-friendly-output.js): asset references get `./`,
 * imports of runtime URLs are left to the browser, and every other use of
 * `import.meta.url` is reported, because webpack replaces it with a `file://`
 * path. Text that only looks like code is left alone.
 */
import { parse } from 'acorn';
import {
  IGNORE_COMMENT,
  makeBundlerFriendly
} from '../../../client/vite-plugins/bundler-friendly-output.js';

const parseModule = code => parse(code, { ecmaVersion: 'latest', sourceType: 'module' });
const rewrite = code => makeBundlerFriendly(code, parseModule);

describe('asset references', () => {
  test('a bare file name gets ./, so webpack does not look in node_modules', () => {
    const { code, errors } = rewrite('const a = new URL(`font-ab12.woff2`, import.meta.url);');
    expect(code).toBe('const a = new URL("./font-ab12.woff2", import.meta.url);');
    expect(errors).toEqual([]);
  });

  test('a relative path stays as it is', () => {
    const source =
      'const a = new URL("./x.wasm", import.meta.url), b = new URL("../y.png", import.meta.url);';
    expect(rewrite(source)).toEqual({ code: source, errors: [], ignoredImports: [] });
  });

  test('offsets hold after characters outside ASCII', () => {
    const { code } = rewrite(
      'const s = "Größe 😀"; const a = new URL("f.woff2", import.meta.url);'
    );
    expect(code).toBe('const s = "Größe 😀"; const a = new URL("./f.woff2", import.meta.url);');
  });
});

describe('import()', () => {
  test("a chunk of the package (./…) is the host bundler's to follow", () => {
    const source = 'import(`./chunk-a.js`); import("../ihub-app.js");';
    expect(rewrite(source).code).toBe(source);
  });

  test.each([
    ['a computed path', 'import(url);'],
    ['an absolute URL', 'import("https://cdn.example.com/x.js");'],
    ['a template with an expression', 'import(`${base}/x.js`);']
  ])('%s is left to the browser', (_name, source) => {
    const { code, ignoredImports } = rewrite(source);
    expect(code).toBe(source.replace('import(', `import(${IGNORE_COMMENT}`));
    expect(ignoredImports).toHaveLength(1);
  });

  test('a method named import is no import()', () => {
    const source = 'quill.import(x); class Q { static import(e) {} get import() { return 1; } }';
    expect(rewrite(source)).toEqual({ code: source, errors: [], ignoredImports: [] });
  });
});

describe("Vite's preload helper", () => {
  test.each([
    ['void 0', 'P(() => import(`./a.js`), void 0, import.meta.url);'],
    [
      '[]',
      'P(async () => { const { x } = await import(`./a.js`); return { x }; }, [], import.meta.url);'
    ],
    ['.then', 'P(() => import(`./a.js`).then(m => m.t), [], import.meta.url);']
  ])('a call without dependencies (%s) passes', (_name, source) => {
    expect(rewrite(source)).toEqual({ code: source, errors: [], ignoredImports: [] });
  });

  test('a call with dependencies is an error: they would be loaded from import.meta.url', () => {
    const { errors } = rewrite(
      'P(() => import(`./a.js`), __vite__mapDeps([1, 2]), import.meta.url);'
    );
    expect(errors).toEqual([expect.stringContaining('preloads dependencies')]);
  });

  test('its dependency branch, which builds URLs from import.meta.url, is replaced', () => {
    const { code, errors } = rewrite(
      'function s(e){return import.meta.resolve?new URL(import.meta.resolve(e)):new URL(e,import.meta.url)}'
    );
    expect(code).not.toContain('import.meta');
    expect(code).toContain('module preload is disabled');
    expect(errors).toEqual([]);
  });
});

describe('other uses of import.meta.url', () => {
  test("Node's createRequire(import.meta.url) passes: browsers never run it", () => {
    const source = 'const r = process.getBuiltinModule("module").createRequire(import.meta.url);';
    expect(rewrite(source).errors).toEqual([]);
  });

  test.each([
    ['read into a variable', 'const u = import.meta.url;'],
    ['a URL built from a variable', 'const u = new URL(name, import.meta.url);'],
    ['a URL with a path', 'const u = new URL("fonts/a.woff2", import.meta.url);']
  ])('%s is an error', (_name, source) => {
    expect(rewrite(source).errors).toEqual([expect.stringContaining('import.meta.url')]);
  });

  test('text that only contains the pattern is left alone', () => {
    const source = [
      'const template = `new URL(` + "`,`" + `, import.meta.url)`;',
      'const message = "import()\'s exports must be strings";'
    ].join('\n');
    expect(rewrite(source)).toEqual({ code: source, errors: [], ignoredImports: [] });
  });
});

describe('a url() in injected CSS that the browser would resolve against the host page', () => {
  // The plugin parses with Vite, which Jest cannot load; not needed for CSS.
  jest.mock('vite', () => ({ parseAst: jest.fn() }), { virtual: true });
  const plugin = require('../../../client/vite-plugins/vite-plugin-bundler-friendly.js').default;

  test('fails the build until the file is fixed, also in a watch rebuild', () => {
    const [inject, checkCss] = plugin();
    const build = () =>
      inject.generateBundle.handler.call(
        {
          info: () => {},
          error: message => {
            throw new Error(message);
          }
        },
        {},
        {}
      );

    checkCss.transform('a{background:url(./logo.png)}', '/src/a.css?inline');
    expect(build).toThrow('/src/a.css');

    checkCss.transform('a{background:url(data:image/png;base64,AA)}', '/src/a.css?inline');
    expect(build).not.toThrow();
  });
});
