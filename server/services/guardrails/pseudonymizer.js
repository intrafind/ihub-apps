// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Masking for guardrails with the action `mask` (#4434): the model gets
 * placeholders such as `[EMAIL_1]` instead of the values, and the person gets
 * the values back in the answer.
 *
 * Only the copy that leaves iHub is masked: the stored chat, the run ledger
 * and the transcript keep the real values. The map from placeholder to value
 * is built again for every call from the messages of that call, so it is
 * never stored: the same transcript numbers the same values the same way.
 *
 * Nothing here logs, records or returns a value outside the map, which stays
 * in the memory of the call.
 *
 * @module services/guardrails/pseudonymizer
 */
import { detectPatterns } from '../../../shared/guardrails/detect.js';
import { findSecrets } from './runChain.js';

/** The sentence the model gets when something was masked. */
export const PLACEHOLDER_HINT =
  'Some values were replaced by placeholders such as [EMAIL_1]. Use them exactly as written.';

/** The most characters the stream holds back while a placeholder may still be open. */
export const MAX_HOLD_BACK = 32;

/** A value shorter than this is not looked for again as plain text. */
const MIN_LITERAL_LENGTH = 3;

/** How often the detectors run again over one text when they stopped at their limit. */
const MAX_PASSES = 20;

/** The most distinct values one call masks; the rest of a text is masked whole. */
const MAX_VALUES = 2000;

/**
 * The placeholder kind of a finding: `EMAIL`, `CREDIT_CARD`, or an admin's
 * label (`customerId` → `CUSTOMER_ID`).
 *
 * @param {{kind: string, label?: string}} finding
 * @returns {string}
 */
export function placeholderKind(finding) {
  const source =
    (finding.kind === 'word' || finding.kind === 'custom') && finding.label
      ? finding.label
      : finding.kind;
  const kind = String(source)
    .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
    .replace(/[^A-Za-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .toUpperCase();
  return /^[A-Z]/.test(kind) ? kind.slice(0, 40) : `VALUE_${kind}`.slice(0, 40);
}

const escapeRegex = text => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** A placeholder in the text, as written by us: never masked again. */
const PLACEHOLDER = /\[[A-Z][A-Z0-9_]*_\d+\]/g;

/**
 * The map of one call: values to placeholders and back.
 */
export class PlaceholderMap {
  constructor() {
    /** @type {Map<string, string>} value (lower case) → placeholder token `EMAIL_1` */
    this.byValue = new Map();
    /** @type {Map<string, string>} placeholder token → the value as first seen */
    this.byToken = new Map();
    /** @type {Map<string, number>} kind → last number */
    this.numbers = new Map();
    /** Tokens the transcript already holds literally: never given out. */
    this.taken = new Set();
    /** @type {Record<string, number>} kind → distinct values */
    this.counts = {};
    this._literal = null;
  }

  get size() {
    return this.byToken.size;
  }

  /** Note the placeholders a text already holds, so their numbers are skipped. */
  reserve(text) {
    for (const match of String(text).matchAll(PLACEHOLDER)) this.taken.add(match[0].slice(1, -1));
  }

  /**
   * The placeholder token of a value, given out on first sight.
   *
   * @param {string} value
   * @param {string} kind - A placeholder kind
   * @returns {string|null} `EMAIL_1`, or null when the map is full
   */
  tokenFor(value, kind) {
    const key = value.toLowerCase();
    const known = this.byValue.get(key);
    if (known) return known;
    if (this.byToken.size >= MAX_VALUES) return null;
    let number = this.numbers.get(kind) || 0;
    let token;
    do {
      number += 1;
      token = `${kind}_${number}`;
    } while (this.taken.has(token));
    this.numbers.set(kind, number);
    this.byValue.set(key, token);
    this.byToken.set(token, value);
    this.counts[kind] = (this.counts[kind] || 0) + 1;
    this._literal = null;
    return token;
  }

  /** One regex for every known value, longest first, as a whole word. */
  literalRegex() {
    if (this._literal !== null) return this._literal;
    const values = [...this.byToken.values()]
      .filter(value => value.length >= MIN_LITERAL_LENGTH)
      .sort((a, b) => b.length - a.length)
      .map(escapeRegex);
    this._literal =
      values.length === 0
        ? false
        : new RegExp(`(?<![\\p{L}\\p{N}])(?:${values.join('|')})(?![\\p{L}\\p{N}])`, 'giu');
    return this._literal;
  }

  /** Replace every known value in `text` by its placeholder. */
  replaceKnown(text) {
    const regex = this.literalRegex();
    if (!regex) return text;
    return text.replace(regex, match => {
      const token = this.byValue.get(match.toLowerCase());
      return token ? `[${token}]` : match;
    });
  }
}

/**
 * Find the values to mask in `text` with the detectors of the given
 * guardrails. Runs again over the masked text while a detector stopped at its
 * limit, so a long list of e-mail addresses is masked whole.
 *
 * @param {string} text
 * @param {Object[]} guardrails - Compiled guardrails with action `mask`
 * @param {PlaceholderMap} map
 * @param {Object} deps
 * @param {() => string[]} deps.secrets
 * @param {Function} deps.runRegex
 * @returns {string} The text with placeholders
 */
export function maskText(text, guardrails, map, { secrets, runRegex }) {
  if (typeof text !== 'string' || text.length === 0) return text;
  let current = text;
  for (let pass = 0; pass < MAX_PASSES; pass++) {
    const findings = [];
    let truncated = 0;
    for (const guardrail of guardrails) {
      if (guardrail.detectors.some(detector => detector.type === 'secrets')) {
        findings.push(...findSecrets(current, secrets()));
      }
      const found = detectPatterns(current, guardrail.detectors, {
        runRegex,
        compiled: guardrail.compiled
      });
      findings.push(...found.findings);
      truncated += found.truncated;
    }
    const placeholders = [...current.matchAll(PLACEHOLDER)].map(match => ({
      start: match.index,
      end: match.index + match[0].length
    }));
    // Longest first at each start; overlapping spans and spans that touch a
    // placeholder of ours are left out.
    findings.sort((a, b) => a.start - b.start || b.end - a.end);
    let out = '';
    let at = 0;
    let replaced = 0;
    for (const finding of findings) {
      if (finding.start < at || finding.end <= finding.start) continue;
      if (placeholders.some(p => finding.start < p.end && finding.end > p.start)) continue;
      const value = current.slice(finding.start, finding.end);
      const token = map.tokenFor(value, placeholderKind(finding));
      if (!token) continue;
      out += current.slice(at, finding.start) + `[${token}]`;
      at = finding.end;
      replaced += 1;
    }
    current = out + current.slice(at);
    if (truncated === 0 || replaced === 0) break;
  }
  return current;
}

/** Whether a content part is text. */
const isTextPart = part =>
  typeof part === 'string' || (part && typeof part === 'object' && typeof part.text === 'string');

/** Map the text of a message's content, leaving other parts as they are. */
function mapContent(content, fn) {
  if (typeof content === 'string') return fn(content);
  if (!Array.isArray(content)) return content;
  return content.map(part => {
    if (typeof part === 'string') return fn(part);
    if (part && typeof part === 'object' && typeof part.text === 'string') {
      return { ...part, text: fn(part.text) };
    }
    return part;
  });
}

/** Map every string leaf of a JSON value. */
function mapJsonStrings(value, fn) {
  if (typeof value === 'string') return fn(value);
  if (Array.isArray(value)) return value.map(item => mapJsonStrings(item, fn));
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [key, mapJsonStrings(item, fn)])
    );
  }
  return value;
}

/**
 * Map the string leaves of a tool call's JSON arguments, so a value with a
 * quote or a newline keeps the JSON valid. Arguments that are not JSON are
 * mapped as text.
 */
export function mapArguments(args, fn) {
  if (typeof args !== 'string') {
    return args && typeof args === 'object' ? mapJsonStrings(args, fn) : args;
  }
  if (args.trim() === '') return args;
  try {
    return JSON.stringify(mapJsonStrings(JSON.parse(args), fn));
  } catch {
    return fn(args);
  }
}

function mapToolCalls(calls, fn) {
  if (!Array.isArray(calls)) return calls;
  return calls.map(call =>
    call?.function
      ? {
          ...call,
          function: { ...call.function, arguments: mapArguments(call.function.arguments, fn) }
        }
      : call
  );
}

/**
 * Mask the messages of a call: what the provider gets.
 *
 * Text of user, assistant and tool messages is always masked, so a value of
 * an earlier turn never reaches the model in a later one; the system prompt
 * only when a guardrail reads it. `providerContent` (signed thinking, server
 * tool blocks), images and files are left as they are.
 *
 * @param {Array<Object>} messages - Generic messages
 * @param {Object[]} guardrails - Compiled guardrails with action `mask`
 * @param {Object} deps - `{ secrets, runRegex }`
 * @returns {{messages: Array<Object>, map: PlaceholderMap, nonText: number}}
 *   `nonText`: image, audio and file parts sent as they are
 */
export function maskMessages(messages, guardrails, deps) {
  const map = new PlaceholderMap();
  const list = Array.isArray(messages) ? messages : [];
  const systemToo = guardrails.some(guardrail => guardrail.scope?.includes('systemPrompt'));
  const masks = message => message?.role !== 'system' || systemToo;
  // What the person typed may hold a placeholder already: its number is not given out.
  for (const message of list) {
    mapContent(message?.content, text => {
      map.reserve(text);
      return text;
    });
  }
  let nonText = 0;
  // First the detectors over every text, in order, so numbers follow the
  // first occurrence; then every known value again as plain text, so a
  // value the detectors missed in one place (split differently, in a tool
  // argument) is masked there too.
  const detected = list.map(message => {
    if (!message || !masks(message)) return message;
    if (Array.isArray(message.content)) {
      nonText += message.content.filter(part => !isTextPart(part)).length;
    }
    return {
      ...message,
      content: mapContent(message.content, text => maskText(text, guardrails, map, deps))
    };
  });
  if (map.size === 0) return { messages: list, map, nonText };
  const wire = detected.map(message => {
    if (!message || !masks(message)) return message;
    const next = {
      ...message,
      content: mapContent(message.content, text => map.replaceKnown(text))
    };
    if (Array.isArray(message.tool_calls)) {
      next.tool_calls = mapToolCalls(message.tool_calls, text => map.replaceKnown(text));
    }
    return next;
  });
  return { messages: withHint(wire), map, nonText };
}

/** Add the placeholder hint to the system prompt, or as one when there is none. */
function withHint(messages) {
  const index = messages.findIndex(message => message?.role === 'system');
  if (index === -1) return [{ role: 'system', content: PLACEHOLDER_HINT }, ...messages];
  const system = messages[index];
  const content =
    typeof system.content === 'string'
      ? `${system.content}\n\n${PLACEHOLDER_HINT}`
      : Array.isArray(system.content)
        ? [...system.content, { type: 'text', text: PLACEHOLDER_HINT }]
        : PLACEHOLDER_HINT;
  return messages.map((message, i) => (i === index ? { ...message, content } : message));
}

/**
 * The ways a model writes a placeholder back: `[EMAIL_1]`, `[EMAIL 1]`,
 * `[Email_1]`, `[EMAIL\_1]`, `%5BEMAIL_1%5D`, and `EMAIL_1` as a whole word.
 */
const WRITTEN =
  /%5B([A-Za-z][A-Za-z_\\]*?)(?:_|\\_| )(\d+)%5D|\[([A-Za-z][A-Za-z_\\]*?)(?:_|\\_| )(\d+)\]|(?<![\p{L}\p{N}_])([A-Z][A-Z_\\]*?)(?:_|\\_)(\d+)(?![\p{L}\p{N}_])/gu;

/**
 * Put the values back into `text`. A placeholder the map does not know stays
 * as written.
 *
 * @param {string} text
 * @param {PlaceholderMap} map
 * @returns {string}
 */
export function unmaskText(text, map) {
  if (typeof text !== 'string' || !text || map.size === 0) return text;
  return text.replace(WRITTEN, (match, k1, n1, k2, n2, k3, n3) => {
    const kind = (k1 || k2 || k3).replace(/\\/g, '').toUpperCase();
    const value = map.byToken.get(`${kind}_${n1 || n2 || n3}`);
    return value ?? match;
  });
}

/**
 * Put the values back into the arguments of tool calls.
 *
 * @param {Array<Object>} calls
 * @param {PlaceholderMap} map
 * @returns {Array<Object>}
 */
export function unmaskToolCalls(calls, map) {
  return mapToolCalls(calls, text => unmaskText(text, map));
}

/** Where the text that may still become a placeholder starts. */
function holdFrom(text) {
  const floor = Math.max(0, text.length - MAX_HOLD_BACK);
  let from = text.length;
  const bracket = text.lastIndexOf('[');
  if (bracket >= floor && !text.includes(']', bracket)) from = bracket;
  const upper = text.toUpperCase();
  const encoded = upper.lastIndexOf('%5B');
  if (encoded >= floor && !upper.includes('%5D', encoded)) from = Math.min(from, encoded);
  // `%` or `%5` at the very end may be the start of `%5B`.
  const partial = /%5?$/.exec(text);
  if (partial) from = Math.min(from, partial.index);
  // A word at the end may still grow into `EMAIL_1`.
  const tail = /[A-Za-z0-9_\\]+$/.exec(text);
  if (tail && tail.index >= floor) from = Math.min(from, tail.index);
  return from;
}

/**
 * Restores values in a streamed answer. Holds back at most
 * {@link MAX_HOLD_BACK} characters, and only while a placeholder may be open.
 *
 * @param {PlaceholderMap} map
 * @returns {{push: (text: string) => string, flush: () => string}}
 */
export function createUnmasker(map) {
  let held = '';
  return {
    push(text) {
      const all = held + (text || '');
      const from = holdFrom(all);
      held = all.slice(from);
      return unmaskText(all.slice(0, from), map);
    },
    flush() {
      const rest = unmaskText(held, map);
      held = '';
      return rest;
    }
  };
}
