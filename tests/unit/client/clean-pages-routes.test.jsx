/**
 * @jest-environment node
 */
// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * `CLEAN_PAGES` in tests/e2e/accessibility.spec.js lists the pages the accessibility check holds
 * at zero violations. The check opens each path and fails when the browser ends up somewhere
 * else, but the browser suite does not run on every pull request, so a page that is removed,
 * renamed or turned into a redirect in `client/src/App.jsx` is only noticed there later. This
 * test pins the list to the routes: every path in it opens a page of its own.
 *
 * A path that no route matches is worse than a redirect: the "not found" page renders under the
 * same URL, so the browser check passes while it scans the wrong page.
 *
 * When this fails, change `CLEAN_PAGES` in the commit that changes the route.
 */
import { readFileSync } from 'fs';
import path from 'path';
import { Parser } from 'acorn';
import { appRoutes, matchRoute, routesInSource } from '../../utils/appRoutes.js';

const SPEC = path.resolve(__dirname, '../../e2e/accessibility.spec.js');

/** The string elements of `const <name> = [ ... ]` at the top level of a module's source. */
function stringArray(source, name) {
  const ast = Parser.parse(source, { ecmaVersion: 'latest', sourceType: 'module' });
  for (const statement of ast.body) {
    if (statement.type !== 'VariableDeclaration') continue;
    for (const declaration of statement.declarations) {
      if (declaration.id.name !== name || declaration.init?.type !== 'ArrayExpression') continue;
      return declaration.init.elements.map(element => {
        if (element?.type !== 'Literal' || typeof element.value !== 'string') {
          throw new Error(`${name} holds an entry that is not a plain string`);
        }
        return element.value;
      });
    }
  }
  throw new Error(`${name} not found`);
}

/** Why opening `pagePath` does not show a page of its own, or `null` when it does. */
function pageProblem(pagePath, routes) {
  const route = matchRoute(pagePath, routes);
  if (!route) return `${pagePath}: no route in client/src/App.jsx`;
  if (route.redirectTo) return `${pagePath}: redirects to ${route.redirectTo}`;
  return null;
}

describe('CLEAN_PAGES of the accessibility check', () => {
  const routes = appRoutes();
  const cleanPages = stringArray(readFileSync(SPEC, 'utf8'), 'CLEAN_PAGES');

  test('is read from the spec', () => {
    expect(cleanPages.length).toBeGreaterThan(30);
    expect(cleanPages.filter(page => !page.startsWith('/'))).toEqual([]);
  });

  test('every path opens a page of its own in client/src/App.jsx', () => {
    expect(cleanPages.map(page => pageProblem(page, routes)).filter(Boolean)).toEqual([]);
  });

  test('lists no path twice', () => {
    expect(cleanPages.filter((page, i) => cleanPages.indexOf(page) !== i)).toEqual([]);
  });
});

describe('the route check itself', () => {
  const routes = routesInSource(`
    const App = () => (
      <Routes>
        <Route path="login" element={<Login />} />
        <Route path="/" element={<Layout />}>
          <Route index element={<Home />} />
          {flags.tasks && (
            <>
              <Route path="tasks" element={<Tasks />} />
              <Route path="tasks/:taskId" element={<Task />} />
            </>
          )}
          <Route path="admin" element={<AdminLayout />}>
            {show('home') && <Route index element={<Overview />} />}
            <Route path="models" element={<Models />} />
            <Route path="docs/*" element={<Docs />} />
            <Route path="system" element={<Navigate replace to="/admin/models" />} />
          </Route>
          <Route path="settings" element={<SettingsLayout />}>
            <Route path="usage" element={<Usage />} />
          </Route>
          <Route path="*" element={<NotFound />} />
        </Route>
      </Routes>
    );
  `);

  test('reads nested, flagged and index routes as full paths', () => {
    expect(routes.map(route => route.pattern)).toEqual([
      '/login',
      '/',
      '/tasks',
      '/tasks/:taskId',
      '/admin',
      '/admin/models',
      '/admin/docs/*',
      '/admin/system',
      '/settings/usage',
      '/*'
    ]);
  });

  test('accepts a page, a parameter route and a splat route', () => {
    for (const page of ['/', '/tasks', '/tasks/abc', '/admin', '/admin/docs', '/admin/docs/a/b']) {
      expect(pageProblem(page, routes)).toBeNull();
    }
  });

  test('reports a removed page, although the catch-all route would render something', () => {
    expect(pageProblem('/scheduled', routes)).toBe('/scheduled: no route in client/src/App.jsx');
    expect(pageProblem('/admin/tasks', routes)).toBe(
      '/admin/tasks: no route in client/src/App.jsx'
    );
  });

  test('reports a layout route that has no page of its own', () => {
    expect(pageProblem('/settings', routes)).toBe('/settings: no route in client/src/App.jsx');
  });

  test('reports a redirect with its target', () => {
    expect(pageProblem('/admin/system', routes)).toBe('/admin/system: redirects to /admin/models');
  });

  test('treats a root catch-all written "/*" like "*", and keeps a named splat a page', () => {
    const slashed = routesInSource(`
      const App = () => (
        <Routes>
          <Route path="/admin/docs/*" element={<Docs />} />
          <Route path="/*" element={<NotFound />} />
        </Routes>
      );
    `);
    expect(slashed).toEqual([{ pattern: '/admin/docs/*' }, { pattern: '/*', catchAll: true }]);
    expect(pageProblem('/scheduled', slashed)).toBe('/scheduled: no route in client/src/App.jsx');
    expect(pageProblem('/admin/docs/a', slashed)).toBeNull();
  });

  test('ranks routes as React Router does: static, then parameter, then splat', () => {
    const ranked = routesInSource(`
      const App = () => (
        <Routes>
          <Route path="/files/*" element={<Navigate to="/files" />} />
          <Route path="/files/:fileId" element={<File />} />
          <Route path="/files/:fileId/*" element={<Navigate to="/" />} />
          <Route path="/files/new" element={<Navigate to="/upload" />} />
        </Routes>
      );
    `);
    expect(matchRoute('/files/abc', ranked).pattern).toBe('/files/:fileId');
    expect(matchRoute('/files/new', ranked).pattern).toBe('/files/new');
    expect(matchRoute('/files/abc/raw', ranked).pattern).toBe('/files/:fileId/*');
    expect(matchRoute('/files', ranked).pattern).toBe('/files/*');
  });

  test('ranks an index route above a sibling route of the same path, as React Router does', () => {
    const indexed = routesInSource(`
      const App = () => (
        <Routes>
          <Route path="/admin" element={<Navigate to="/admin/models" />} />
          <Route path="/admin" element={<AdminLayout />}>
            <Route index element={<Overview />} />
          </Route>
        </Routes>
      );
    `);
    expect(indexed).toEqual([
      { pattern: '/admin', redirectTo: '/admin/models' },
      { pattern: '/admin', isIndex: true }
    ]);
    expect(matchRoute('/admin', indexed)).toEqual({ pattern: '/admin', isIndex: true });
    expect(pageProblem('/admin', indexed)).toBeNull();
  });

  test('reads a component that ends in <Navigate> as a redirect, also inside wrappers', () => {
    const wrapped = routesInSource(`
      function HomeRoute() {
        const { uiConfig, isLoading } = useUIConfig();
        if (isLoading) return <AdminLoading />;
        return <Navigate to={resolveHomePath(uiConfig)} replace />;
      }
      const Legacy = () => <Navigate to="/apps" />;
      function GatedRoute() {
        const state = useState();
        if (state === 'loading') return <AdminLoading />;
        if (state === 'unavailable') return <Navigate to="/" />;
        return <Page />;
      }
      function MaybeRoute({ allowed }) {
        if (allowed) return <Page />;
        return <Navigate to="/" />;
      }
      const App = () => (
        <Routes>
          <Route path="/" element={<Layout />}>
            <Route
              index
              element={
                <SetupCheck>
                  <HomeRoute />
                </SetupCheck>
              }
            />
            <Route path="legacy" element={<Suspense fallback={<Spinner />}><Legacy /></Suspense>} />
            <Route path="gated" element={<GatedRoute />} />
            <Route path="maybe" element={<MaybeRoute />} />
            <Route path="apps" element={<SetupCheck><AppsList /></SetupCheck>} />
          </Route>
        </Routes>
      );
    `);
    expect(pageProblem('/', wrapped)).toBe('/: redirects to (computed)');
    expect(pageProblem('/legacy', wrapped)).toBe('/legacy: redirects to /apps');
    expect(pageProblem('/gated', wrapped)).toBeNull();
    expect(pageProblem('/maybe', wrapped)).toBeNull();
    expect(pageProblem('/apps', wrapped)).toBeNull();
  });

  test('reads only the returns of a component, not those of functions nested in it', () => {
    const nested = routesInSource(`
      function Declared() {
        function helper() { return <Page />; }
        return <Navigate to="/apps" />;
      }
      function Mapped({ items }) {
        items.forEach(function each() { return <Page />; });
        items.map(item => { return <Page />; });
        return <Navigate to="/apps" />;
      }
      function Outer({ allowed }) {
        function helper() { return null; }
        if (allowed) return <Page />;
        return <Navigate to="/" />;
      }
      const App = () => (
        <Routes>
          <Route path="declared" element={<Declared />} />
          <Route path="mapped" element={<Mapped />} />
          <Route path="outer" element={<Outer />} />
        </Routes>
      );
    `);
    expect(pageProblem('/declared', nested)).toBe('/declared: redirects to /apps');
    expect(pageProblem('/mapped', nested)).toBe('/mapped: redirects to /apps');
    expect(pageProblem('/outer', nested)).toBeNull();
  });

  test('unwraps an element past JSX comments, not past a child that renders something', () => {
    const commented = routesInSource(`
      const Legacy = () => <Navigate to="/apps" />;
      const App = () => (
        <Routes>
          <Route
            path="commented"
            element={
              <SetupCheck>
                {/* the old address */}
                <Legacy />
              </SetupCheck>
            }
          />
          <Route path="shown" element={<SetupCheck>{banner}<Legacy /></SetupCheck>} />
        </Routes>
      );
    `);
    expect(pageProblem('/commented', commented)).toBe('/commented: redirects to /apps');
    expect(pageProblem('/shown', commented)).toBeNull();
  });

  test('reads the root route of client/src/App.jsx as the redirect it is', () => {
    expect(pageProblem('/', appRoutes())).toBe('/: redirects to (computed)');
  });
});
