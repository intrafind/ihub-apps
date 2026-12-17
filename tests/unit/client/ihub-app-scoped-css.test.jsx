// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The package build's CSS scope (client/vite-plugins/postcss-scope-to-element.js):
 * every rule matches only inside `<ihub-app>`, so a host page keeps its look,
 * and the specificity of each selector stays the same.
 */
import postcss from 'postcss';
import scopeToElement from '../../../client/vite-plugins/postcss-scope-to-element.js';

const scope = css =>
  postcss([scopeToElement({ element: 'ihub-app' })]).process(css, { from: undefined }).css;
const selectorOf = css => scope(`${css} { color: red }`).replace(/\s*\{ color: red \}$/, '');

describe('the element a rule styles must be inside <ihub-app>', () => {
  test.each([
    ['input', 'input:where(ihub-app *)'],
    ['.btn', '.btn:where(ihub-app *)'],
    ['*', '*:where(ihub-app *)'],
    ['.list > li a:hover', '.list > li a:hover:where(ihub-app *)']
  ])('%s', (selector, expected) => {
    expect(selectorOf(selector)).toBe(expected);
  });

  test('a selector list keeps its spacing', () => {
    expect(selectorOf('*, ::after, ::before')).toBe(
      '*:where(ihub-app *), :where(ihub-app *)::after, :where(ihub-app *)::before'
    );
  });

  test('before pseudo-elements, which must come last', () => {
    expect(selectorOf('.btn::before')).toBe('.btn:where(ihub-app *)::before');
    expect(selectorOf('::backdrop')).toBe(':where(ihub-app *)::backdrop');
    expect(selectorOf('a:after')).toBe('a:where(ihub-app *):after');
  });

  test('attributes the app sets on <html> keep matching as ancestors', () => {
    expect(
      selectorOf("[data-theme='dark'] input[type='text']:where(:not([data-surface='admin'] *))")
    ).toBe(
      "[data-theme='dark'] input[type='text']:where(:not([data-surface='admin'] *)):where(ihub-app *)"
    );
  });

  test("Tailwind's dark variant", () => {
    expect(selectorOf('.dark\\:bg-x:where([data-theme=dark], [data-theme=dark] *)')).toBe(
      '.dark\\:bg-x:where([data-theme=dark], [data-theme=dark] *):where(ihub-app *)'
    );
  });

  test('inside @media and @layer', () => {
    expect(scope('@layer base { @media (min-width: 1px) { p { margin: 0 } } }')).toBe(
      '@layer base { @media (min-width: 1px) { p:where(ihub-app *) { margin: 0 } } }'
    );
  });
});

describe('rules for the document root apply to the element', () => {
  test.each([
    [':root', ':root :where(ihub-app)'],
    ['html', 'html :where(ihub-app)'],
    [':root:not([data-theme=dark])', ':root:not([data-theme=dark]) :where(ihub-app)'],
    ['html[data-look="intrafind"]', 'html[data-look="intrafind"] :where(ihub-app)'],
    ['body', 'ihub-app'],
    [':host', 'ihub-app']
  ])('%s', (selector, expected) => {
    expect(selectorOf(selector)).toBe(expected);
  });

  test('a bare <html> attribute also matches an element inside the app that carries it', () => {
    expect(selectorOf("[data-theme='dark']")).toBe(
      "[data-theme='dark'] :where(ihub-app),[data-theme='dark']:where(ihub-app *)"
    );
    expect(selectorOf('.dark')).toBe('.dark :where(ihub-app),.dark:where(ihub-app *)');
  });

  test('an attribute the app does not set on <html> is an ordinary rule', () => {
    expect(selectorOf('[data-open]')).toBe('[data-open]:where(ihub-app *)');
  });
});

describe('left alone', () => {
  test('selectors that name the element', () => {
    expect(selectorOf('ihub-app > .ihub-app-root')).toBe('ihub-app > .ihub-app-root');
  });

  test('@keyframes, @font-face and @property', () => {
    const css =
      '@keyframes spin { from { opacity: 0 } to { opacity: 1 } }\n' +
      '@font-face { font-family: X; src: url(x.woff2) }\n' +
      "@property --tw-x { syntax: '*'; inherits: false }";
    expect(scope(css)).toBe(css);
  });

  test('nested rules, whose parent is scoped', () => {
    expect(scope('.a { & .b { color: red } }')).toBe(
      '.a:where(ihub-app *) { & .b { color: red } }'
    );
  });
});

test('a condition on <body> stays a condition', () => {
  expect(selectorOf('body')).toBe('ihub-app');
  expect(selectorOf('body:has(.x)')).toBe('body:has(.x) :where(ihub-app)');
  expect(selectorOf('body.modal-open')).toBe('body.modal-open :where(ihub-app)');
  expect(selectorOf('body:has(ihub-app .x)')).toBe('body:has(ihub-app .x)');
});
