// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Tool rules by pattern and admin tool hooks (intrafind/ihub-apps#3195):
 * the vocabulary, the matcher and the validation, shared by the server (the
 * approval resolver and gate) and the admin page (its "which rule matches"
 * tester).
 *
 * A rule names tools by their **rule id**, a namespaced id with `:` between
 * its parts:
 *
 * | Rule id                          | Tool                                              |
 * | -------------------------------- | ------------------------------------------------- |
 * | `mcp:<server>:<tool>`            | a tool of a remote MCP server                     |
 * | `a2a:<agent>:<skill>`            | a skill of an A2A agent                           |
 * | `integration:<installation>:<action>` | an action of any other installed integration |
 * | `tool:<tool id>`                 | every other tool (iHub's own, a tool file)        |
 *
 * A pattern is a rule id with wildcards: `*` stands for any text inside one
 * part (it never crosses a `:`), `**` for any text across parts. So
 * `mcp:*:delete_*` is every `delete_…` tool of every MCP server, `mcp:hr:*`
 * everything on the `hr` server, and `**` every tool.
 *
 * @module shared/toolRules
 */

/** What a rule decides, strongest first: deny wins over ask, ask over allow. */
export const TOOL_RULE_DECISIONS = Object.freeze(['deny', 'ask', 'allow']);

/** The rule id namespaces. */
export const TOOL_RULE_NAMESPACES = Object.freeze(['mcp', 'a2a', 'integration', 'tool']);

/** When a hook is called. */
export const TOOL_HOOK_EVENTS = Object.freeze(['preTool', 'postTool']);

/** What a hook that fails or times out means: `open` lets the call go on, `closed` stops it. */
export const TOOL_HOOK_FAIL_MODES = Object.freeze(['open', 'closed']);

/** What a `preTool` hook may answer. */
export const TOOL_HOOK_DECISIONS = Object.freeze(['allow', 'deny', 'ask']);

/** Tool result codes of a call a rule or a hook stopped. */
export const TOOL_RULE_ERROR_CODES = Object.freeze({
  TOOL_DENIED_BY_RULE: 'TOOL_DENIED_BY_RULE',
  TOOL_DENIED_BY_HOOK: 'TOOL_DENIED_BY_HOOK',
  TOOL_RESULT_WITHHELD: 'TOOL_RESULT_WITHHELD'
});

/** Most patterns per decision, and longest pattern. */
export const MAX_TOOL_RULE_PATTERNS = 200;
export const MAX_TOOL_RULE_PATTERN_LENGTH = 200;

/** Most hooks, and the timeout bounds of one (milliseconds). */
export const MAX_TOOL_HOOKS = 20;
export const DEFAULT_TOOL_HOOK_TIMEOUT_MS = 3000;
export const MAX_TOOL_HOOK_TIMEOUT_MS = 30000;

/** Characters a pattern may hold: those of ids, plus the wildcard and the separator. */
const PATTERN_CHARS = /^[A-Za-z0-9_.\-*:@]+$/;

/** A hook id: what the audit log and the admin page name it by. */
const HOOK_ID = /^[A-Za-z0-9_-]{1,64}$/;

/** Compiled patterns, by pattern. Patterns come from admin config, so the cache stays small. */
const compiled = new Map();

/**
 * The regular expression of a pattern. Only `*` and `**` are special; every
 * other character is matched literally.
 *
 * @param {string} pattern
 * @returns {RegExp}
 */
function patternRegExp(pattern) {
  let re = compiled.get(pattern);
  if (re) return re;
  let source = '';
  for (let i = 0; i < pattern.length; i++) {
    const char = pattern[i];
    if (char === '*') {
      if (pattern[i + 1] === '*') {
        source += '.*';
        i++;
      } else {
        source += '[^:]*';
      }
    } else {
      source += char.replace(/[.*+?^${}()|[\]\\\-@/]/g, '\\$&');
    }
  }
  re = new RegExp(`^${source}$`);
  if (compiled.size > 1000) compiled.clear();
  compiled.set(pattern, re);
  return re;
}

/**
 * Whether a pattern matches a rule id.
 *
 * @param {string} pattern
 * @param {string} ruleId
 * @returns {boolean}
 * @example
 * toolPatternMatches('mcp:*:delete_*', 'mcp:files:delete_folder') // true
 * toolPatternMatches('mcp:*', 'mcp:files:delete_folder')          // false: `*` stays in one part
 */
export function toolPatternMatches(pattern, ruleId) {
  if (typeof pattern !== 'string' || typeof ruleId !== 'string' || !pattern) return false;
  if (!PATTERN_CHARS.test(pattern)) return false;
  return patternRegExp(pattern).test(ruleId);
}

/**
 * The rule that decides for a tool: the first matching pattern of `deny`,
 * else of `ask`, else of `allow`. Null when none matches.
 *
 * @param {{deny?: string[], ask?: string[], allow?: string[]}|null|undefined} rules
 * @param {string} ruleId
 * @param {Object} [options]
 * @param {string[]} [options.decisions] - Only these decisions (an app may not allow)
 * @returns {{decision: 'deny'|'ask'|'allow', pattern: string}|null}
 */
export function matchToolRule(rules, ruleId, { decisions = TOOL_RULE_DECISIONS } = {}) {
  if (!rules || typeof rules !== 'object') return null;
  for (const decision of TOOL_RULE_DECISIONS) {
    if (!decisions.includes(decision)) continue;
    const patterns = Array.isArray(rules[decision]) ? rules[decision] : [];
    const pattern = patterns.find(p => toolPatternMatches(p, ruleId));
    if (pattern) return { decision, pattern };
  }
  return null;
}

/**
 * What is wrong with a rules block, or null when it is fine.
 *
 * @param {unknown} rules
 * @param {string} [at='rules'] - Where it sits, for the message
 * @returns {string|null}
 */
export function toolRulesProblem(rules, at = 'rules') {
  if (rules === undefined || rules === null) return null;
  if (typeof rules !== 'object' || Array.isArray(rules)) return `${at} must be an object`;
  for (const [key, patterns] of Object.entries(rules)) {
    if (!TOOL_RULE_DECISIONS.includes(key)) {
      return `${at}.${key} is not a known key (${TOOL_RULE_DECISIONS.join(', ')})`;
    }
    if (patterns === undefined || patterns === null) continue;
    if (!Array.isArray(patterns)) return `${at}.${key} must be a list of patterns`;
    if (patterns.length > MAX_TOOL_RULE_PATTERNS) {
      return `${at}.${key} holds more than ${MAX_TOOL_RULE_PATTERNS} patterns`;
    }
    for (const pattern of patterns) {
      const problem = toolPatternProblem(pattern);
      if (problem) return `${at}.${key}: ${problem}`;
    }
  }
  return null;
}

/**
 * What is wrong with one pattern, or null.
 *
 * @param {unknown} pattern
 * @returns {string|null}
 */
export function toolPatternProblem(pattern) {
  if (typeof pattern !== 'string' || !pattern.trim()) return 'a pattern must be a non-empty text';
  if (pattern.length > MAX_TOOL_RULE_PATTERN_LENGTH) {
    return `"${pattern.slice(0, 40)}…" is longer than ${MAX_TOOL_RULE_PATTERN_LENGTH} characters`;
  }
  if (!PATTERN_CHARS.test(pattern)) {
    return `"${pattern}" may only hold letters, digits, _ . - @ : and *`;
  }
  if (pattern.includes('***')) return `"${pattern}" has more than two * in a row`;
  const namespace = pattern.split(':')[0];
  if (pattern !== '**' && !namespace.includes('*') && !TOOL_RULE_NAMESPACES.includes(namespace)) {
    return `"${pattern}" starts with an unknown namespace (${TOOL_RULE_NAMESPACES.join(', ')})`;
  }
  return null;
}

/**
 * What is wrong with the hooks list, or null when it is fine.
 *
 * @param {unknown} hooks
 * @param {string} [at='hooks']
 * @returns {string|null}
 */
export function toolHooksProblem(hooks, at = 'hooks') {
  if (hooks === undefined || hooks === null) return null;
  if (!Array.isArray(hooks)) return `${at} must be a list`;
  if (hooks.length > MAX_TOOL_HOOKS) return `${at} holds more than ${MAX_TOOL_HOOKS} hooks`;
  const ids = new Set();
  for (const [index, hook] of hooks.entries()) {
    const where = `${at}[${index}]`;
    if (!hook || typeof hook !== 'object' || Array.isArray(hook))
      return `${where} must be an object`;
    if (typeof hook.id !== 'string' || !HOOK_ID.test(hook.id)) {
      return `${where}.id must be 1 to 64 letters, digits, - or _`;
    }
    if (ids.has(hook.id)) return `${where}.id "${hook.id}" is used twice`;
    ids.add(hook.id);
    if (!TOOL_HOOK_EVENTS.includes(hook.event)) {
      return `${where}.event must be one of ${TOOL_HOOK_EVENTS.join(', ')}`;
    }
    const match = hook.match ?? '**';
    const patternProblem = toolPatternProblem(match);
    if (patternProblem) return `${where}.match: ${patternProblem}`;
    if (typeof hook.url !== 'string' || !/^https?:\/\/[^\s]+$/i.test(hook.url)) {
      return `${where}.url must be an http(s) address`;
    }
    if (
      hook.timeoutMs !== undefined &&
      (!Number.isInteger(hook.timeoutMs) ||
        hook.timeoutMs < 100 ||
        hook.timeoutMs > MAX_TOOL_HOOK_TIMEOUT_MS)
    ) {
      return `${where}.timeoutMs must be a whole number from 100 to ${MAX_TOOL_HOOK_TIMEOUT_MS}`;
    }
    if (hook.failMode !== undefined && !TOOL_HOOK_FAIL_MODES.includes(hook.failMode)) {
      return `${where}.failMode must be one of ${TOOL_HOOK_FAIL_MODES.join(', ')}`;
    }
    if (hook.credentialRef !== undefined && hook.credentialRef !== null) {
      if (typeof hook.credentialRef !== 'string' || !hook.credentialRef.trim()) {
        return `${where}.credentialRef must be the id of a credential`;
      }
    }
    if (hook.enabled !== undefined && typeof hook.enabled !== 'boolean') {
      return `${where}.enabled must be true or false`;
    }
  }
  return null;
}
