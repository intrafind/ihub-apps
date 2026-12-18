// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Rewrites a chunk of the npm package `@intrafind/ihub-app` so that a host's
 * bundler (webpack, Vite, Next) handles it, and reports what it cannot fix.
 * Works on the parsed code, so text that only looks like code (Babel's
 * templates of generated code, error messages) is left alone. Used by
 * vite-plugin-bundler-friendly.js.
 *
 * What a host's bundler does with the package's references:
 *
 * - `import('./chunk.js')`: emits the chunk into the host's build. Fine.
 * - `new URL('./file.woff2', import.meta.url)`: emits the file. Fine; Vite
 *   writes the name without `./`, which webpack would look up in
 *   `node_modules`, so `./` is added.
 * - `import(expression)` or `import('https://…')`: webpack replaces the
 *   first by a context that finds nothing at runtime and fails the build on
 *   the second. Such an import loads a runtime URL, not a file of the package,
 *   so it is marked to be left to the browser (`webpackIgnore` and friends).
 * - Any other `import.meta.url`: webpack replaces it with the module's
 *   `file://` path at build time. An error, except where it never runs.
 */

/** Tells webpack, Turbopack (Next) and Vite to leave an `import()` to the browser. */
export const IGNORE_COMMENT =
  '/* webpackIgnore: true */ /* turbopackIgnore: true */ /* @vite-ignore */ ';

/**
 * Replaces the dependency branch of Vite's preload helper
 * (`import.meta.resolve ? … : new URL(dep, import.meta.url)`). It runs only for
 * a call with dependencies, and the check below allows none: without CSS files
 * and with `modulePreload: false` there are none to load.
 */
const PRELOAD_BRANCH_REPLACEMENT =
  '(()=>{throw Error("@intrafind/ihub-app: module preload is disabled")})()';

/** A file name as Vite writes it into `new URL(…)`: no path, an extension. */
const BARE_FILE = /^[\w@~-][^\s,()/\\]*\.[a-z0-9]+$/i;
const RELATIVE_PATH = /^\.{1,2}\//;

function isImportMeta(node, property) {
  return (
    node?.type === 'MemberExpression' &&
    node.object?.type === 'MetaProperty' &&
    node.object.meta?.name === 'import' &&
    node.property?.name === property
  );
}

/** The value of a string literal or a template without expressions, else null. */
function stringValue(node) {
  if (node?.type === 'Literal' && typeof node.value === 'string') return node.value;
  if (node?.type === 'TemplateLiteral' && node.expressions.length === 0) {
    return node.quasis[0].value.cooked;
  }
  return null;
}

function isEmptyDependencies(node) {
  return (
    (node?.type === 'UnaryExpression' && node.operator === 'void') ||
    (node?.type === 'ArrayExpression' && node.elements.length === 0) ||
    (node?.type === 'Identifier' && node.name === 'undefined')
  );
}

/** A function with an `import()` in it, as Vite passes it to its preload helper. */
function loadsImport(node) {
  if (node?.type !== 'ArrowFunctionExpression' && node?.type !== 'FunctionExpression') {
    return false;
  }
  let found = false;
  walk(node.body, node, child => {
    if (child.type === 'ImportExpression') found = true;
    return !found;
  });
  return found;
}

function calleeName(node) {
  if (node?.type === 'Identifier') return node.name;
  if (node?.type === 'MemberExpression') return node.property?.name;
  return null;
}

/** Calls `visit(node, parent)` for each node; `visit` returns false to skip its children. */
function walk(node, parent, visit) {
  if (!node || typeof node.type !== 'string') return;
  if (visit(node, parent) === false) return;
  for (const key of Object.keys(node)) {
    if (key === 'type' || key === 'start' || key === 'end' || key === 'range') continue;
    const value = node[key];
    if (Array.isArray(value)) {
      for (const child of value) walk(child, node, visit);
    } else if (value && typeof value === 'object') {
      walk(value, node, visit);
    }
  }
}

/**
 * @param {string} code - A chunk's code
 * @param {(code: string) => Object} parse - An ESTree parser with offsets in
 *   UTF-16 code units, like Vite's `parseAst`
 * @returns {{ code: string, errors: string[], ignoredImports: string[] }}
 *   the rewritten code; what a host's bundler would still get wrong; the
 *   imports now left to the browser
 */
export function makeBundlerFriendly(code, parse) {
  const ast = parse(code);
  const edits = [];
  const errors = [];
  const ignoredImports = [];
  const excerpt = node => code.slice(Math.max(0, node.start - 50), node.end + 50);

  walk(ast, null, (node, parent) => {
    if (node.type === 'ImportExpression') {
      const path = stringValue(node.source);
      if (path === null || !RELATIVE_PATH.test(path)) {
        edits.push({ start: node.source.start, end: node.source.start, text: IGNORE_COMMENT });
        ignoredImports.push(excerpt(node));
      }
      return true;
    }

    if (node.type === 'ConditionalExpression' && isImportMeta(node.test, 'resolve')) {
      edits.push({ start: node.start, end: node.end, text: PRELOAD_BRANCH_REPLACEMENT });
      return false;
    }

    if (isImportMeta(node, 'resolve')) {
      errors.push(`resolves a module at runtime (import.meta.resolve): …${excerpt(node)}…`);
      return false;
    }

    if (!isImportMeta(node, 'url')) return true;

    if (
      parent?.type === 'NewExpression' &&
      parent.callee.name === 'URL' &&
      parent.arguments[1] === node
    ) {
      const target = parent.arguments[0];
      const file = stringValue(target);
      if (file !== null && RELATIVE_PATH.test(file)) return false;
      if (file !== null && BARE_FILE.test(file)) {
        edits.push({ start: target.start, end: target.end, text: JSON.stringify(`./${file}`) });
        return false;
      }
    }

    // Vite's preload helper with no dependencies returns the import as it is.
    if (
      parent?.type === 'CallExpression' &&
      parent.arguments.length === 3 &&
      parent.arguments[2] === node &&
      loadsImport(parent.arguments[0])
    ) {
      if (!isEmptyDependencies(parent.arguments[1])) {
        errors.push(`preloads dependencies, built from import.meta.url: …${excerpt(parent)}…`);
      }
      return false;
    }

    // Node's `createRequire(import.meta.url)`, on paths that run only in Node.
    if (parent?.type === 'CallExpression' && calleeName(parent.callee) === 'createRequire') {
      return false;
    }

    errors.push(`reads import.meta.url at runtime: …${excerpt(parent ?? node)}…`);
    return false;
  });

  edits.sort((a, b) => b.start - a.start);
  let result = code;
  for (const edit of edits) {
    result = result.slice(0, edit.start) + edit.text + result.slice(edit.end);
  }
  return { code: result, errors, ignoredImports };
}
