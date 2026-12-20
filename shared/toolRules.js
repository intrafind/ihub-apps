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

/** Tokenized patterns, by pattern. Patterns come from admin config, so the cache stays small. */
const tokenized = new Map();

/**
 * A pattern as tokens: `'*'` (any characters but `:`), `'**'` (any
 * characters) or a single literal character.
 *
 * @param {string} pattern
 * @returns {string[]}
 */
function patternTokens(pattern) {
  let tokens = tokenized.get(pattern);
  if (tokens) return tokens;
  tokens = [];
  for (let i = 0; i < pattern.length; i++) {
    if (pattern[i] === '*') {
      const double = pattern[i + 1] === '*';
      if (double) i++;
      const token = double ? '**' : '*';
      // `***` and `* *` runs add nothing: a wildcard next to `**` is covered by it.
      const last = tokens[tokens.length - 1];
      if (last === '**') continue;
      if (last === '*' && token === '**') tokens[tokens.length - 1] = '**';
      else if (last !== '*' || token !== '*') tokens.push(token);
    } else {
      tokens.push(pattern[i]);
    }
  }
  if (tokenized.size > 1000) tokenized.clear();
  tokenized.set(pattern, tokens);
  return tokens;
}

/**
 * Match tokens against a text in O(tokens × text) time: no regular
 * expression, so no pattern can make the match backtrack.
 *
 * @param {string[]} tokens
 * @param {string} text
 * @returns {boolean}
 */
function tokensMatch(tokens, text) {
  const n = text.length;
  // dp[j]: the tokens so far match text.slice(0, j).
  let dp = new Array(n + 1).fill(false);
  dp[0] = true;
  for (const token of tokens) {
    const next = new Array(n + 1).fill(false);
    if (token === '**') {
      for (let j = 0; j <= n; j++) next[j] = dp[j] || (j > 0 && next[j - 1]);
    } else if (token === '*') {
      for (let j = 0; j <= n; j++) {
        next[j] = dp[j] || (j > 0 && next[j - 1] && text[j - 1] !== ':');
      }
    } else {
      for (let j = 0; j < n; j++) if (dp[j] && text[j] === token) next[j + 1] = true;
    }
    dp = next;
  }
  return dp[n];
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
  return tokensMatch(patternTokens(pattern), ruleId);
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
 * English texts of the problems the checks below find, by code. `{{at}}` is
 * where the value sits in the config; the admin page translates the codes
 * itself (`admin.toolRules.problems.<code>`) and names the field instead.
 */
export const TOOL_CONFIG_PROBLEM_TEXTS = Object.freeze({
  notObject: '{{at}} must be an object',
  notList: '{{at}} must be a list',
  unknownDecision: '{{at}} is not a known key ({{known}})',
  patternsNotList: '{{at}} must be a list of patterns',
  tooManyPatterns: '{{at}} holds more than {{max}} patterns',
  patternEmpty: '{{at}}: a pattern must be a non-empty text',
  patternTooLong: '{{at}}: "{{pattern}}…" is longer than {{max}} characters',
  patternChars: '{{at}}: "{{pattern}}" may only hold letters, digits, _ . - @ : and *',
  patternStars: '{{at}}: "{{pattern}}" has more than two * in a row',
  patternNamespace: '{{at}}: "{{pattern}}" starts with an unknown namespace ({{known}})',
  tooManyHooks: '{{at}} holds more than {{max}} hooks',
  hookNotObject: '{{at}} must be an object',
  hookId: '{{at}}.id must be 1 to 64 letters, digits, - or _',
  hookIdTwice: '{{at}}.id "{{id}}" is used twice',
  hookEvent: '{{at}}.event must be one of {{known}}',
  hookUrl: '{{at}}.url must be an http(s) address',
  hookUrlHttps: '{{at}}.url must use https, unless it is on this machine (localhost)',
  hookTimeout: '{{at}}.timeoutMs must be a whole number from 100 to {{max}}',
  hookFailMode: '{{at}}.failMode must be one of {{known}}',
  hookCredential: '{{at}}.credentialRef must be the id of a credential',
  hookEnabled: '{{at}}.enabled must be true or false'
});

/**
 * A problem's English text.
 *
 * @param {{code: string, params: Object}|null} issue
 * @returns {string|null}
 */
export function toolConfigProblemText(issue) {
  if (!issue) return null;
  const template = TOOL_CONFIG_PROBLEM_TEXTS[issue.code] || '{{at}} is not valid';
  return template.replace(/\{\{(\w+)\}\}/g, (_, name) => String(issue.params?.[name] ?? ''));
}

const issue = (code, params) => ({ code, params });

/**
 * Whether a hook may be sent to this address: https, or http to this machine
 * (`localhost`, `127.x.x.x`, `[::1]`), where nothing travels over a network.
 *
 * @param {unknown} url
 * @returns {boolean}
 */
export function isSecureHookUrl(url) {
  if (typeof url !== 'string') return false;
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  if (parsed.protocol === 'https:') return true;
  if (parsed.protocol !== 'http:') return false;
  const host = parsed.hostname.toLowerCase();
  return host === 'localhost' || host === '[::1]' || /^127(\.\d{1,3}){3}$/.test(host);
}

/**
 * What is wrong with a rules block, as a problem code, or null.
 *
 * @param {unknown} rules
 * @param {string} [at='rules'] - Where it sits, for the message
 * @returns {{code: string, params: Object}|null}
 */
export function toolRulesIssue(rules, at = 'rules') {
  if (rules === undefined || rules === null) return null;
  if (typeof rules !== 'object' || Array.isArray(rules)) return issue('notObject', { at });
  for (const [key, patterns] of Object.entries(rules)) {
    const where = `${at}.${key}`;
    if (!TOOL_RULE_DECISIONS.includes(key)) {
      return issue('unknownDecision', { at: where, known: TOOL_RULE_DECISIONS.join(', ') });
    }
    if (patterns === undefined || patterns === null) continue;
    if (!Array.isArray(patterns)) return issue('patternsNotList', { at: where, decision: key });
    if (patterns.length > MAX_TOOL_RULE_PATTERNS) {
      return issue('tooManyPatterns', { at: where, decision: key, max: MAX_TOOL_RULE_PATTERNS });
    }
    for (const pattern of patterns) {
      const problem = toolPatternIssue(pattern, where);
      if (problem) return { ...problem, params: { ...problem.params, decision: key } };
    }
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
  return toolConfigProblemText(toolRulesIssue(rules, at));
}

/**
 * What is wrong with one pattern, as a problem code, or null.
 *
 * @param {unknown} pattern
 * @param {string} [at='pattern']
 * @returns {{code: string, params: Object}|null}
 */
export function toolPatternIssue(pattern, at = 'pattern') {
  if (typeof pattern !== 'string' || !pattern.trim()) return issue('patternEmpty', { at });
  if (pattern.length > MAX_TOOL_RULE_PATTERN_LENGTH) {
    return issue('patternTooLong', {
      at,
      pattern: pattern.slice(0, 40),
      max: MAX_TOOL_RULE_PATTERN_LENGTH
    });
  }
  if (!PATTERN_CHARS.test(pattern)) return issue('patternChars', { at, pattern });
  if (pattern.includes('***')) return issue('patternStars', { at, pattern });
  const namespace = pattern.split(':')[0];
  if (pattern !== '**' && !namespace.includes('*') && !TOOL_RULE_NAMESPACES.includes(namespace)) {
    return issue('patternNamespace', { at, pattern, known: TOOL_RULE_NAMESPACES.join(', ') });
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
  const problem = toolPatternIssue(pattern, '');
  return problem ? toolConfigProblemText(problem).replace(/^: /, '') : null;
}

/**
 * What is wrong with the hooks list, as a problem code, or null. A problem
 * with one hook names it by `hook` (its place, from 1) and `id`.
 *
 * @param {unknown} hooks
 * @param {string} [at='hooks']
 * @returns {{code: string, params: Object}|null}
 */
export function toolHooksIssue(hooks, at = 'hooks') {
  if (hooks === undefined || hooks === null) return null;
  if (!Array.isArray(hooks)) return issue('notList', { at });
  if (hooks.length > MAX_TOOL_HOOKS) return issue('tooManyHooks', { at, max: MAX_TOOL_HOOKS });
  const ids = new Set();
  for (const [index, hook] of hooks.entries()) {
    const where = `${at}[${index}]`;
    const base = { at: where, hook: index + 1, id: typeof hook?.id === 'string' ? hook.id : '' };
    if (!hook || typeof hook !== 'object' || Array.isArray(hook)) {
      return issue('hookNotObject', base);
    }
    if (typeof hook.id !== 'string' || !HOOK_ID.test(hook.id)) return issue('hookId', base);
    if (ids.has(hook.id)) return issue('hookIdTwice', base);
    ids.add(hook.id);
    if (!TOOL_HOOK_EVENTS.includes(hook.event)) {
      return issue('hookEvent', { ...base, known: TOOL_HOOK_EVENTS.join(', ') });
    }
    const match = hook.match ?? '**';
    const patternProblem = toolPatternIssue(match, `${where}.match`);
    if (patternProblem) {
      return {
        ...patternProblem,
        params: { ...patternProblem.params, hook: base.hook, id: base.id }
      };
    }
    if (typeof hook.url !== 'string' || !/^https?:\/\/[^\s]+$/i.test(hook.url)) {
      return issue('hookUrl', base);
    }
    // Arguments and results travel to the hook: not in clear text over a network.
    if (!isSecureHookUrl(hook.url)) return issue('hookUrlHttps', base);
    if (
      hook.timeoutMs !== undefined &&
      (!Number.isInteger(hook.timeoutMs) ||
        hook.timeoutMs < 100 ||
        hook.timeoutMs > MAX_TOOL_HOOK_TIMEOUT_MS)
    ) {
      return issue('hookTimeout', { ...base, max: MAX_TOOL_HOOK_TIMEOUT_MS });
    }
    if (hook.failMode !== undefined && !TOOL_HOOK_FAIL_MODES.includes(hook.failMode)) {
      return issue('hookFailMode', { ...base, known: TOOL_HOOK_FAIL_MODES.join(', ') });
    }
    if (hook.credentialRef !== undefined && hook.credentialRef !== null) {
      if (typeof hook.credentialRef !== 'string' || !hook.credentialRef.trim()) {
        return issue('hookCredential', base);
      }
    }
    if (hook.enabled !== undefined && typeof hook.enabled !== 'boolean') {
      return issue('hookEnabled', base);
    }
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
  return toolConfigProblemText(toolHooksIssue(hooks, at));
}
