// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Minimal Handlebars-subset template renderer.
 *
 * Generic — no audit/evidence assumptions. Consumers pass a template string
 * and a context object; this module is shared between the
 * `template-render` workflow node, the agent-tool `composeReport`, and any
 * future caller. A second Handlebars-subset renderer lives inside
 * `PromptNodeExecutor.js` (for prompt templates); consolidating to one
 * shared utility is a follow-up cleanup.
 *
 * Supported:
 *   - {{path.to.value}}                  — variable substitution with dot navigation
 *   - {{#if path}}...{{/if}}             — truthy conditional
 *   - {{#each list}}...{{/each}}         — loop; binds `this`, `@index` (from 0)
 *                                           and `@number` (from 1) in the
 *                                           per-item context. Recursive — nested
 *                                           each/if/vars all work.
 *
 * Inside an each-block, `this` refers to the current item, so
 * `{{this.field}}`, `{{#if this.field}}`, and `{{#each this.field}}` all work.
 *
 * Not supported (yet): {{else}}, comparisons, custom helpers.
 *
 * By default a substituted value is part of the text that later passes scan,
 * so a value holding `{{x}}` is rendered again. With `{ opaqueValues: true }`
 * only the template itself is interpreted: every substituted value is held
 * out of the remaining passes (including inside blocks) and inserted
 * verbatim at the end. Use it whenever a value may carry text the template
 * author did not write.
 *
 * @module services/templating/renderTemplate
 */

const MAX_PASSES = 5;
const MAX_DEPTH = 8;

// Placeholder for a withheld value in opaque mode: NUL-delimited, no braces,
// so no later pass can read it as (part of) a `{{…}}` tag.
const SLOT = '\u0000';
// Built from the constant so the control character lives in one place.
const SLOT_RE = new RegExp(`${SLOT}(\\d+)${SLOT}`, 'g');

/**
 * @param {string} template
 * @param {Object} context
 * @param {{ opaqueValues?: boolean }} [options]
 * @returns {string}
 */
export function renderTemplate(template, context, options = {}) {
  if (typeof template !== 'string') return '';
  if (options?.opaqueValues !== true) return renderAt(template, context, 0, null);
  const slots = [];
  // A NUL the template already holds is itself withheld, so it can never be
  // mistaken for a slot marker.
  const safe = template.replaceAll(SLOT, () => withhold(slots, SLOT));
  return renderAt(safe, context, 0, slots).replaceAll(SLOT_RE, (_m, i) => slots[Number(i)]);
}

function withhold(slots, text) {
  slots.push(text);
  return `${SLOT}${slots.length - 1}${SLOT}`;
}

function renderAt(template, context, depth, slots) {
  if (typeof template !== 'string') return '';
  if (!context || typeof context !== 'object') context = {};
  if (depth > MAX_DEPTH) return template;

  // Standalone-block whitespace control (Handlebars convention): when an
  // {{#each}}, {{/each}}, {{#if}}, or {{/if}} sits alone on a line with
  // only whitespace around it, strip that line entirely. Without this,
  // every block produces a blank line in the output — which breaks
  // Markdown tables (`|---|---|` followed by a blank line drops the row
  // separator semantically).
  let result = stripStandaloneBlockLines(template);

  for (let pass = 0; pass < MAX_PASSES; pass++) {
    const before = result;
    result = renderEach(result, context, depth, slots);
    result = renderIf(result, context, depth, slots);
    result = renderUnless(result, context, depth, slots);
    result = renderVars(result, context, slots);
    if (result === before) break;
  }
  return result;
}

function renderUnless(template, context, depth, slots) {
  return replaceBlock(template, '#unless', '/unless', (header, body) => {
    const path = header.trim();
    const value = getPath(path, context);
    return isTruthy(value) ? '' : renderAt(body, context, depth + 1, slots);
  });
}

function stripStandaloneBlockLines(s) {
  // Standalone-block whitespace control (Handlebars convention). When a
  // block directive is the only non-whitespace content on a line, consume
  // the trailing newline so the directive line itself doesn't render as a
  // blank line. Leading newline (i.e. the previous line's terminator) is
  // preserved so author whitespace before the block is intact.
  return s.replaceAll(
    /(^|\n)[ \t]*(\{\{[#/](?:each|if|unless)(?:\s[^}]*)?\}\})[ \t]*\n/g,
    (_match, leading, directive) => `${leading}${directive}`
  );
}

function renderEach(template, context, depth, slots) {
  return replaceBlock(template, '#each', '/each', (header, body) => {
    const listPath = header.trim();
    const list = getPath(listPath, context);
    if (!Array.isArray(list) || list.length === 0) return '';
    return list
      .map((item, index) => {
        const itemContext = { ...context, this: item, '@index': index, '@number': index + 1 };
        return renderAt(body, itemContext, depth + 1, slots);
      })
      .join('');
  });
}

function renderIf(template, context, depth, slots) {
  return replaceBlock(template, '#if', '/if', (header, body) => {
    const path = header.trim();
    const value = getPath(path, context);
    return isTruthy(value) ? renderAt(body, context, depth + 1, slots) : '';
  });
}

function renderVars(template, context, slots) {
  const insert = text => (slots && text ? withhold(slots, text) : text);
  // {{@index}} and {{@number}} first — they won't match the regex below (start with @).
  let result = template;
  for (const name of ['@index', '@number']) {
    result = result.replaceAll(`{{${name}}}`, () => {
      const v = context[name];
      return v === undefined || v === null ? '' : String(v);
    });
  }
  // Then `{{path}}` — exclude block opens (`#`), block closes (`/`), and `@`-prefixed
  // identifiers like {{@index}} and {{@number}} handled above.
  result = result.replaceAll(/\{\{([^#/@}][^}]*)\}\}/g, (_match, expr) => {
    const trimmed = expr.trim();
    const value = getPath(trimmed, context);
    return value === undefined || value === null ? '' : insert(stringify(value));
  });
  return result;
}

/**
 * Replace the first `{{openTag header}}...{{closeTag}}` block (with correct
 * balanced nesting of the same tag) using `transform(header, body)`.
 * Repeats until no more blocks of this kind remain.
 */
function replaceBlock(input, openTag, closeTag, transform) {
  let result = input;
  let safety = 0;
  while (safety++ < 200) {
    const startRe = new RegExp(String.raw`\{\{${escapeRe(openTag)}\s+([^}]+)\}\}`);
    const startMatch = result.match(startRe);
    if (!startMatch) break;

    const startIdx = startMatch.index;
    const headerLen = startMatch[0].length;
    const headerText = startMatch[1];
    const bodyStart = startIdx + headerLen;

    let depth = 1;
    let cursor = bodyStart;
    const openRe = new RegExp(String.raw`\{\{${escapeRe(openTag)}\s+[^}]+\}\}`, 'g');
    const closeRe = new RegExp(String.raw`\{\{${escapeRe(closeTag)}\}\}`, 'g');

    let replaced = false;
    while (depth > 0 && cursor < result.length) {
      openRe.lastIndex = cursor;
      closeRe.lastIndex = cursor;
      const nextOpen = openRe.exec(result);
      const nextClose = closeRe.exec(result);
      if (!nextClose) {
        // Unbalanced — strip the orphaned opener so we don't loop forever.
        result = result.slice(0, startIdx) + result.slice(bodyStart);
        replaced = true;
        break;
      }
      if (nextOpen && nextOpen.index < nextClose.index) {
        depth++;
        cursor = nextOpen.index + nextOpen[0].length;
      } else {
        depth--;
        cursor = nextClose.index + nextClose[0].length;
        if (depth === 0) {
          const body = result.slice(bodyStart, nextClose.index);
          const replacement = transform(headerText, body);
          result = result.slice(0, startIdx) + replacement + result.slice(cursor);
          replaced = true;
          break;
        }
      }
    }
    if (!replaced) break;
  }
  return result;
}

function getPath(path, ctx) {
  if (!path) return undefined;
  const parts = path.split('.');
  let cur = ctx;
  for (const p of parts) {
    if (cur === null || cur === undefined) return undefined;
    cur = cur[p];
  }
  return cur;
}

function isTruthy(value) {
  if (Array.isArray(value)) return value.length > 0;
  if (value && typeof value === 'object') return Object.keys(value).length > 0;
  return Boolean(value);
}

function stringify(value) {
  if (value === undefined || value === null) return '';
  if (typeof value === 'object') {
    try {
      return JSON.stringify(value);
    } catch {
      return String(value);
    }
  }
  return String(value);
}

function escapeRe(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, String.raw`\$&`);
}

export default renderTemplate;
