// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The client routes of `client/src/App.jsx`, read from its source, for tests that pin a list of
 * paths kept elsewhere (a docs page's `adminPage`, the pages the accessibility check opens) to
 * the routes that exist.
 *
 * The file is parsed, not imported: App.jsx pulls in the whole client. Every `<Route>` element is
 * read wherever it sits (behind a feature flag, in a fragment, in a ternary), because a test
 * cannot know which flags an installation has on; a route that exists behind a flag exists.
 */
import { readFileSync } from 'fs';
import path from 'path';
import { Parser } from 'acorn';
import jsx from 'acorn-jsx';

// acorn, not @babel/parser: Babel 8 ships ESM only, which Jest cannot load from node_modules.
const JsxParser = Parser.extend(jsx());

const APP_JSX = path.resolve(__dirname, '../../client/src/App.jsx');

/** The value of a JSX attribute that is a plain string (`path="apps"` or `path={'apps'}`). */
function stringAttribute(element, name) {
  const attribute = element.openingElement.attributes.find(
    attr => attr.type === 'JSXAttribute' && attr.name.name === name
  );
  if (!attribute) return undefined;
  const value = attribute.value;
  if (value?.type === 'Literal' && typeof value.value === 'string') return value.value;
  if (
    value?.type === 'JSXExpressionContainer' &&
    value.expression.type === 'Literal' &&
    typeof value.expression.value === 'string'
  ) {
    return value.expression.value;
  }
  return undefined;
}

const elementName = element => element.openingElement.name.name;

/** Where a `<Navigate to="/x" />` element sends the browser: its `to`, or `(computed)`. */
const navigateTarget = element => stringAttribute(element, 'to') ?? '(computed)';

/** The function a component name is declared as at the top level of the module, if any. */
function componentFunctions(ast) {
  const functions = new Map();
  for (const statement of ast.body) {
    const declaration =
      statement.type === 'ExportNamedDeclaration' || statement.type === 'ExportDefaultDeclaration'
        ? statement.declaration
        : statement;
    if (declaration?.type === 'FunctionDeclaration' && declaration.id) {
      functions.set(declaration.id.name, declaration);
    } else if (declaration?.type === 'VariableDeclaration') {
      for (const declarator of declaration.declarations) {
        const init = declarator.init;
        if (
          declarator.id.type === 'Identifier' &&
          (init?.type === 'ArrowFunctionExpression' || init?.type === 'FunctionExpression')
        ) {
          functions.set(declarator.id.name, init);
        }
      }
    }
  }
  return functions;
}

/**
 * The return statements of a function body, not those of the functions nested in it (a function
 * declaration, a function expression or an arrow function, wherever it sits).
 */
function returnStatements(node, found = []) {
  if (!node || typeof node !== 'object') return found;
  if (Array.isArray(node)) {
    for (const child of node) returnStatements(child, found);
    return found;
  }
  if (/Function/.test(node.type ?? '')) return found;
  if (node.type === 'ReturnStatement') found.push(node);
  for (const [key, child] of Object.entries(node)) {
    if (key !== 'type' && child && typeof child === 'object') returnStatements(child, found);
  }
  return found;
}

const isNavigate = node => node?.type === 'JSXElement' && elementName(node) === 'Navigate';
/** What a component shows while it waits: `null`, or an element named like `<AdminLoading />`. */
const isLoadingState = node =>
  !node ||
  (node.type === 'Literal' && node.value === null) ||
  (node.type === 'JSXElement' && /Loading|Spinner/.test(elementName(node)));

/**
 * The `<Navigate>` a component of the module always ends in, or undefined: it returns
 * `<Navigate>` unconditionally, or after a loading state (`if (isLoading) return <Spinner />;`),
 * so once loaded it never renders a page. A component that may render something else is a page.
 */
function finalNavigate(fn) {
  if (fn.body.type !== 'BlockStatement') return isNavigate(fn.body) ? fn.body : undefined;
  const last = fn.body.body.at(-1);
  if (last?.type !== 'ReturnStatement' || !isNavigate(last.argument)) return undefined;
  const others = returnStatements(fn.body).filter(statement => statement !== last);
  return others.every(statement => isLoadingState(statement.argument)) ? last.argument : undefined;
}

/** A child that renders nothing: whitespace between tags, or a JSX comment (an empty `{}`). */
const isEmptyChild = child =>
  (child.type === 'JSXText' && !child.value.trim()) ||
  (child.type === 'JSXExpressionContainer' && child.expression.type === 'JSXEmptyExpression');

/**
 * Where a route's `element` sends the browser, or undefined for a page: a `<Navigate>`, a
 * component of the module that ends in one (`HomeRoute`), or either of these as the only child
 * of wrappers (`<SetupCheck><HomeRoute /></SetupCheck>`).
 */
function redirectTarget(route, redirects) {
  const attribute = route.openingElement.attributes.find(
    attr => attr.type === 'JSXAttribute' && attr.name.name === 'element'
  );
  let rendered = attribute?.value?.expression;
  while (rendered?.type === 'JSXElement') {
    const name = elementName(rendered);
    if (name === 'Navigate') return navigateTarget(rendered);
    if (redirects.has(name)) return navigateTarget(redirects.get(name));
    const children = rendered.children.filter(child => !isEmptyChild(child));
    rendered = children.length === 1 ? children[0] : undefined;
  }
  return undefined;
}

const hasAttribute = (element, name) =>
  element.openingElement.attributes.some(
    attr => attr.type === 'JSXAttribute' && attr.name.name === name
  );

/** Whether a `<Route>` element sits anywhere below `node`. */
function containsRoute(node) {
  if (!node || typeof node !== 'object') return false;
  if (Array.isArray(node)) return node.some(containsRoute);
  if (node.type === 'JSXElement' && node.openingElement.name.name === 'Route') return true;
  return Object.values(node).some(containsRoute);
}

function joinPaths(parent, child) {
  if (child.startsWith('/')) return child;
  return `${parent.replace(/\/$/, '')}/${child}`;
}

/**
 * Every route in JSX source, as full path patterns (`/admin/models/:modelId`, `/admin/docs/*`).
 * A layout route without an index child is not a page and is not listed; the catch-all (`*` or
 * `/*`) is listed as `/*` with `catchAll: true`.
 * A route whose element always ends in a redirect carries `redirectTo`; an index route carries
 * `isIndex: true`, which React Router ranks above a sibling of the same path.
 *
 * @param {string} source JSX source text
 * @returns {Array<{ pattern: string, redirectTo?: string, catchAll?: true, isIndex?: true }>}
 */
export function routesInSource(source) {
  const ast = JsxParser.parse(source, { ecmaVersion: 'latest', sourceType: 'module' });
  const redirects = new Map();
  for (const [name, fn] of componentFunctions(ast)) {
    const navigate = finalNavigate(fn);
    if (navigate) redirects.set(name, navigate);
  }
  const routes = [];

  const visit = (node, parent) => {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) {
      for (const child of node) visit(child, parent);
      return;
    }
    if (node.type === 'JSXElement' && node.openingElement.name.name === 'Route') {
      const ownPath = stringAttribute(node, 'path');
      const isIndex = hasAttribute(node, 'index');
      const full = ownPath === undefined ? parent : joinPaths(parent, ownPath);
      // A route with child routes renders a layout around them; it is a page of its own only
      // through an index child.
      if (isIndex || (ownPath !== undefined && !containsRoute(node.children))) {
        const redirectTo = redirectTarget(node, redirects);
        routes.push({
          pattern: full || '/',
          ...(redirectTo !== undefined && { redirectTo }),
          ...((ownPath === '*' || ownPath === '/*') && { catchAll: true }),
          ...(isIndex && { isIndex: true })
        });
      }
      visit(node.children, full);
      return;
    }
    for (const key of Object.keys(node)) {
      const child = node[key];
      if (child && typeof child === 'object') visit(child, parent);
    }
  };
  visit(ast, '');
  return routes;
}

/** The routes of `client/src/App.jsx`. */
export function appRoutes() {
  return routesInSource(readFileSync(APP_JSX, 'utf8'));
}

const escapeRegExp = text => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function patternToRegExp(pattern) {
  const segments = pattern
    .split('/')
    .filter(Boolean)
    .map(segment => {
      if (segment === '*') return '.*';
      if (segment.startsWith(':')) return '[^/]+';
      return escapeRegExp(segment);
    });
  // `docs/*` also matches `docs` itself, as in React Router.
  const body = segments.join('/').replace(/\/\.\*$/, '(?:/.*)?');
  return new RegExp(`^/${body}/?$`);
}

/**
 * How React Router ranks a route pattern (`computeScore` in react-router): every segment counts,
 * a static one most, a parameter less, and a splat costs; an index route gets a bonus. So
 * `/admin/system` wins over `/admin/:id`, `/files/:id` over `/files/*`, and the index route of
 * `/admin` over a sibling route `/admin`.
 */
function routeScore({ pattern, isIndex }) {
  const segments = pattern.split('/');
  const initial = segments.length + (segments.includes('*') ? -2 : 0) + (isIndex ? 2 : 0);
  return segments
    .filter(segment => segment !== '*')
    .reduce(
      (score, segment) => score + (/^:[\w-]+$/.test(segment) ? 3 : segment === '' ? 1 : 10),
      initial
    );
}

/**
 * The route a concrete path (`/admin/models/new`) opens, or undefined when only the catch-all
 * "not found" route would take it. Routes are ranked as React Router ranks them, so
 * `/admin/system` is reported as the redirect it is and not as some `/admin/:id`.
 *
 * @param {string} pathname
 * @param {ReturnType<typeof routesInSource>} routes
 */
export function matchRoute(pathname, routes) {
  const candidates = routes.filter(
    route => !route.catchAll && patternToRegExp(route.pattern).test(pathname)
  );
  return candidates.sort((a, b) => routeScore(b) - routeScore(a))[0];
}
