// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * PostCSS plugin of the package build (vite.embed.config.js): every rule of
 * the app matches only inside the `<ihub-app>` element, so a host page keeps
 * its own look. Without it, Tailwind's reset and the app's base rules (`input`,
 * `button`, `body`, …) restyle the whole host page.
 *
 * Rewrites, with `:where()` so that the specificity stays the same:
 *
 *   input                     → input:where(ihub-app *)
 *   [data-theme='dark'] input → [data-theme='dark'] input:where(ihub-app *)
 *   .btn::before              → .btn:where(ihub-app *)::before
 *   :root, html[data-look=x]  → :root :where(ihub-app), html[data-look=x] :where(ihub-app)
 *   body                      → ihub-app
 *   body:has(.x)              → body:has(.x) :where(ihub-app)
 *   [data-theme='dark']       → [data-theme='dark'] :where(ihub-app),
 *                               [data-theme='dark']:where(ihub-app *)
 *
 * The element a rule styles must be inside `<ihub-app>`; its ancestors are not
 * restricted, so attributes the app sets on `<html>` (`data-theme`,
 * `data-look`, …) keep working. Rules that define the tokens on the document
 * root (`:root`, `html`, a bare `<html>` attribute) define them on the element
 * instead, and a bare `<html>` attribute also keeps matching an element inside
 * the app that carries it (the look previews in the admin pages).
 *
 * Left alone: `@keyframes`, `@font-face` and `@property` (global by nature),
 * nested rules (their parent is scoped) and selectors that name the element.
 */
import selectorParser from 'postcss-selector-parser';

/** Attributes and classes the app sets on `<html>`. */
export const ROOT_ATTRIBUTES = Object.freeze([
  'data-theme',
  'data-look',
  'data-surface',
  'data-ihub-embed',
  'data-host-theme',
  'data-host-theme-pending',
  'data-ifs-colors'
]);
export const ROOT_CLASSES = Object.freeze(['dark']);

const GLOBAL_AT_RULES = new Set(['keyframes', 'font-face', 'property', 'counter-style', 'page']);
const ROOT_PSEUDOS = new Set([':root', ':host']);

/**
 * @param {Object} [options]
 * @param {string} [options.element] - Tag name of the element, `ihub-app`
 * @returns {import('postcss').Plugin}
 */
export default function scopeToElement({ element = 'ihub-app' } = {}) {
  const rewrite = selectorParser(selectors => {
    const result = [];
    selectors.each(selector => {
      result.push(...scopeSelector(selector, element));
    });
    selectors.removeAll();
    result.forEach(selector => selectors.append(selector));
  });

  return {
    postcssPlugin: 'postcss-scope-to-element',
    Once(root) {
      root.walkRules(rule => {
        if (insideGlobalAtRule(rule) || rule.parent?.type === 'rule') return;
        rule.selector = rewrite.processSync(rule.selector);
      });
    }
  };
}
scopeToElement.postcss = true;

function insideGlobalAtRule(node) {
  for (let parent = node.parent; parent; parent = parent.parent) {
    if (parent.type === 'atrule' && GLOBAL_AT_RULES.has(parent.name.replace(/^-\w+-/, ''))) {
      return true;
    }
  }
  return false;
}

/**
 * @param {import('postcss-selector-parser').Selector} selector
 * @param {string} element
 * @returns {import('postcss-selector-parser').Selector[]}
 */
function scopeSelector(selector, element) {
  if (namesElement(selector, element) || selector.first?.type === 'nesting') {
    return [selector];
  }
  const compounds = splitCompounds(selector);
  const first = compounds[0];

  if (compounds.length === 1) {
    if (isBody(first) || hasNode(first, 'pseudo', value => value === ':host')) {
      if (first.length === 1 && !first[0].nodes?.length) return [parse(element)];
      // `body:has(.x)`, `body.x`: the condition stays on the page's body.
      return [appendDescendant(selector, element)];
    }
    if (isRoot(first)) {
      return [appendDescendant(selector, element)];
    }
    if (isRootAttributesOnly(first)) {
      return [appendDescendant(selector.clone(), element), scopeSubject(selector, element)];
    }
  }
  return [scopeSubject(selector, element)];
}

/** `X` → `X :where(ihub-app)`. */
function appendDescendant(selector, element) {
  selector.append(selectorParser.combinator({ value: ' ' }));
  selector.append(parse(`:where(${element})`).first);
  return selector;
}

/** Adds `:where(ihub-app *)` to the last compound, before its pseudo-elements. */
function scopeSubject(selector, element) {
  const scope = parse(`:where(${element} *)`).first;
  let insertBefore = null;
  for (let node = selector.last; node && node.type !== 'combinator'; node = node.prev()) {
    if (isPseudoElement(node)) insertBefore = node;
  }
  if (insertBefore) {
    // `*, ::after`: the space after the comma belongs before the scope, or it
    // would become a descendant combinator.
    scope.spaces.before = insertBefore.spaces.before;
    insertBefore.spaces.before = '';
    selector.insertBefore(insertBefore, scope);
  } else {
    selector.append(scope);
  }
  return selector;
}

function splitCompounds(selector) {
  const compounds = [[]];
  selector.each(node => {
    if (node.type === 'combinator') compounds.push([]);
    else if (node.type !== 'comment') compounds[compounds.length - 1].push(node);
  });
  return compounds;
}

function namesElement(selector, element) {
  let found = false;
  selector.walkTags(tag => {
    if (tag.value.toLowerCase() === element) found = true;
  });
  return found;
}

function hasNode(compound, type, test) {
  return compound.some(node => node.type === type && test(node.value.toLowerCase()));
}

function isBody(compound) {
  return hasNode(compound, 'tag', value => value === 'body');
}

function isRoot(compound) {
  return (
    hasNode(compound, 'tag', value => value === 'html') ||
    hasNode(compound, 'pseudo', value => ROOT_PSEUDOS.has(value))
  );
}

function isRootAttributesOnly(compound) {
  return (
    compound.length > 0 &&
    compound.every(
      node =>
        (node.type === 'attribute' && ROOT_ATTRIBUTES.includes(node.attribute)) ||
        (node.type === 'class' && ROOT_CLASSES.includes(node.value)) ||
        (node.type === 'pseudo' && !isPseudoElement(node))
    ) &&
    compound.some(node => node.type === 'attribute' || node.type === 'class')
  );
}

function isPseudoElement(node) {
  if (node.type !== 'pseudo') return false;
  return (
    node.value.startsWith('::') ||
    [':before', ':after', ':first-line', ':first-letter'].includes(node.value.toLowerCase())
  );
}

function parse(text) {
  let selector;
  selectorParser(selectors => {
    selector = selectors.first;
  }).processSync(text);
  return selector;
}
