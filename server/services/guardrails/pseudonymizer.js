// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Masking for guardrails with the action `mask` (#4434): the model gets
 * placeholders such as `<pii type='email' id='1'/>` instead of the values, and the person gets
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
import {
  OWN_PLACEHOLDER,
  formatPlaceholder,
  mayOpenPlaceholder,
  ownToken,
  placeholderToken,
  restorePlaceholders
} from '../../../shared/guardrails/placeholders.js';
import { splitProjectExcerpts } from '../../../shared/projectExcerpts.js';

/** The sentence the model gets when something was masked. */
export const PLACEHOLDER_HINT =
  "Some values were replaced by placeholders such as <pii type='email' id='1'/>. " +
  'Write them exactly as they are, including the tag.';

/**
 * The most characters the stream holds back while a placeholder may still be
 * open. The longest placeholder as written back is shorter: the tag with HTML
 * entities, a kind of {@link MAX_KIND_LENGTH} with every `_` escaped as `\_`
 * and six digits, then a closing tag
 * (`&lt;pii type=&quot;` 19 + 48 + `&quot; id=&quot;` 16 + 6 + `&quot;/&gt;`
 * 11 + ` &lt;/pii&gt;` 13 = 113).
 */
export const MAX_HOLD_BACK = 128;

/** The longest placeholder kind, so every placeholder fits the hold-back. */
const MAX_KIND_LENGTH = 24;

/**
 * Kinds whose values are the same whatever their case. Every other value is
 * compared case-sensitively, so two values that differ only in case (keys,
 * identifiers of an admin's pattern) get their own placeholders and a tool
 * call gets back exactly the one the model meant.
 */
const CASE_INSENSITIVE_KINDS = new Set(['EMAIL', 'IBAN']);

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
  const named = /^[A-Z]/.test(kind) ? kind : `VALUE_${kind}`;
  return named.slice(0, MAX_KIND_LENGTH).replace(/_+$/, '');
}

const escapeRegex = text => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** A placeholder in the text, as written by us: never masked again. */
const PLACEHOLDER = new RegExp(OWN_PLACEHOLDER.source, 'g');

/** The token of a match of {@link PLACEHOLDER}. */
const tokenOfOwn = match => ownToken(match[1], match[2]);

/** A string as JSON writes it inside quotes: `a"b` → `a\\"b`. */
const jsonEscaped = value => JSON.stringify(value).slice(1, -1);

/** Escapes JSON allows but `JSON.stringify` never writes: `\/`, `\u0041`. */
const NONCANONICAL_ESCAPE = /\\(?:\/|u[0-9a-fA-F]{4})/;

/**
 * A JSON text written with escapes `JSON.stringify` does not use, written
 * again as `JSON.stringify` writes it; any other text as it is. A value is
 * then found and replaced in one spelling only: the one `escapedStrings`
 * decodes and `jsonEscaped` writes.
 *
 * @param {string} text
 * @returns {string}
 */
export function canonicalJson(text) {
  if (typeof text !== 'string' || !NONCANONICAL_ESCAPE.test(text)) return text;
  const start = text.trimStart()[0];
  if (start !== '{' && start !== '[' && start !== '"') return text;
  try {
    return JSON.stringify(JSON.parse(text));
  } catch {
    return text;
  }
}

/**
 * The keys and string values of JSON text that JSON writes with escapes
 * (quotes, backslashes, line breaks), decoded. A detector looks for a value
 * as it is, so it finds these only here; the masking then replaces their
 * escaped form too (#4434).
 *
 * @param {string} json
 * @param {unknown} [value] - The same as a value; parsed from `json` if not given
 * @returns {string[]}
 */
export function escapedStrings(json, value) {
  let data = value;
  if (data === undefined) {
    if (typeof json !== 'string') return [];
    const start = json.trimStart()[0];
    if (start !== '{' && start !== '[' && start !== '"') return [];
    try {
      data = JSON.parse(json);
    } catch {
      return [];
    }
  }
  // Every string, however deep: a skipped one would pass the check unread.
  // No recursion (deep nesting) and no count limit: what is decoded is never
  // longer than the JSON it comes from.
  const decoded = [];
  const stack = [data];
  while (stack.length) {
    const node = stack.pop();
    if (typeof node === 'string') {
      if (jsonEscaped(node) !== node) decoded.push(node);
    } else if (Array.isArray(node)) {
      for (let i = node.length - 1; i >= 0; i -= 1) stack.push(node[i]);
    } else if (node && typeof node === 'object') {
      const entries = Object.entries(node);
      for (let i = entries.length - 1; i >= 0; i -= 1) stack.push(entries[i][1], entries[i][0]);
    }
  }
  return decoded;
}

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
    /** Tokens that stand for a number or boolean of a tool call's arguments. */
    this.scalarTokens = new Set();
    /** Tokens that are in what goes to the provider (set by `maskMessages`). */
    this.sent = new Set();
    /** @type {Record<string, number>} kind → distinct values */
    this.counts = {};
    /**
     * Why the masking is not complete, or null: `limit` (too many values, or
     * the detectors still stopped at their limit) or `error` (a detector of a
     * guardrail with `onError: "closed"` failed). An incomplete masking is
     * never sent.
     */
    this.incomplete = null;
    this._literal = null;
    /** @type {Map<string, string>|null} a value as JSON writes it → token */
    this._escaped = null;
  }

  /** The key of a value: case-insensitive only for e-mail addresses and IBANs. */
  static keyOf(value, kind) {
    return CASE_INSENSITIVE_KINDS.has(kind) ? `~${value.toLowerCase()}` : `=${value}`;
  }

  /** The placeholder token of a value found as plain text, or undefined. */
  tokenOfLiteral(match) {
    return (
      this.byValue.get(`=${match}`) ??
      this.byValue.get(`~${match.toLowerCase()}`) ??
      this._escaped?.get(match)
    );
  }

  get size() {
    return this.byToken.size;
  }

  /**
   * One token per distinct value that went to the provider as a
   * placeholder. A part of a number that was masked whole, and the second
   * (scalar) token of a value, are not counted again.
   *
   * @returns {string[]}
   */
  countedTokens() {
    const seen = new Set();
    const tokens = [];
    for (const token of this.sent) {
      const value = this.byToken.get(token);
      if (value === undefined) continue;
      const kind = token.replace(/_\d+$/, '');
      const key = `${kind}${PlaceholderMap.keyOf(value, kind)}`;
      if (seen.has(key)) continue;
      seen.add(key);
      tokens.push(token);
    }
    return tokens;
  }

  /** How many distinct values went to the provider as placeholders. */
  get valueCount() {
    return this.countedTokens().length;
  }

  /** Note the placeholders of the map that `text` (what is sent) holds. */
  markSent(text) {
    if (typeof text !== 'string') return text;
    for (const match of text.matchAll(PLACEHOLDER)) {
      const token = tokenOfOwn(match);
      if (this.byToken.has(token)) this.sent.add(token);
    }
    return text;
  }

  /** Plain data, to come back from the check thread. */
  toJSON() {
    return {
      byValue: [...this.byValue],
      byToken: [...this.byToken],
      numbers: [...this.numbers],
      taken: [...this.taken],
      scalarTokens: [...this.scalarTokens],
      sent: [...this.sent],
      counts: { ...this.counts },
      incomplete: this.incomplete
    };
  }

  /** The map from {@link PlaceholderMap#toJSON}. */
  static fromJSON(data) {
    const map = new PlaceholderMap();
    map.byValue = new Map(data.byValue);
    map.byToken = new Map(data.byToken);
    map.numbers = new Map(data.numbers);
    map.taken = new Set(data.taken);
    map.scalarTokens = new Set(data.scalarTokens);
    map.sent = new Set(data.sent);
    map.counts = { ...data.counts };
    map.incomplete = data.incomplete ?? null;
    return map;
  }

  /** Note the placeholders a text already holds, so their numbers are skipped. */
  reserve(text) {
    for (const match of String(text).matchAll(PLACEHOLDER)) this.taken.add(tokenOfOwn(match));
  }

  /**
   * The placeholder token of a value, given out on first sight.
   *
   * @param {string} value
   * @param {string} kind - A placeholder kind
   * @returns {string|null} `EMAIL_1`, or null when the map is full
   */
  tokenFor(value, kind) {
    return this._allocate(PlaceholderMap.keyOf(value, kind), value, kind, true);
  }

  /**
   * The token of a number or boolean of a tool call's arguments that was
   * masked as `token`. It has a token of its own, so a string with the same
   * value keeps its token and goes back to the tool as a string.
   *
   * @param {string} token - The token the value got as text
   * @returns {string|null} null when the map is full
   */
  scalarTokenFor(token) {
    const value = this.byToken.get(token);
    if (value === undefined) return null;
    return this.scalarTokenOf(value, token.replace(/_\d+$/, ''), false);
  }

  /**
   * The token of a whole number or boolean (as text) of a tool call's
   * arguments, of the given kind.
   *
   * @param {string} value
   * @param {string} kind
   * @param {boolean} [counted=true] - Whether it counts as a value of its own
   * @returns {string|null} null when the map is full
   */
  scalarTokenOf(value, kind, counted = true) {
    const scalar = this._allocate(`#${PlaceholderMap.keyOf(value, kind)}`, value, kind, counted);
    if (scalar) this.scalarTokens.add(scalar);
    return scalar;
  }

  _allocate(key, value, kind, counted) {
    const known = this.byValue.get(key);
    if (known) return known;
    if (this.byToken.size >= MAX_VALUES) {
      this.incomplete = 'limit';
      return null;
    }
    let number = this.numbers.get(kind) || 0;
    let token;
    do {
      number += 1;
      token = `${kind}_${number}`;
    } while (this.taken.has(token));
    this.numbers.set(kind, number);
    this.byValue.set(key, token);
    this.byToken.set(token, value);
    if (counted) this.counts[kind] = (this.counts[kind] || 0) + 1;
    this._literal = null;
    return token;
  }

  /** One regex for every known value, longest first, as a whole word. */
  literalRegex() {
    if (this._literal !== null) return this._literal;
    // A value also as JSON writes it (`\n`, `\"`): in a tool result that
    // is JSON, that is how it stands. It was found inside a decoded string,
    // maybe right beside letters, so it is replaced wherever it stands.
    this._escaped = new Map();
    for (const [token, value] of this.byToken) {
      const escaped = jsonEscaped(value);
      if (escaped !== value && !this._escaped.has(escaped)) this._escaped.set(escaped, token);
    }
    const escapedValues = [...this._escaped.keys()]
      .sort((a, b) => b.length - a.length)
      .map(escapeRegex);
    const values = [...this.byToken.values()]
      .filter(value => value.length >= MIN_LITERAL_LENGTH)
      .sort((a, b) => b.length - a.length)
      .map(escapeRegex);
    const words = values.length
      ? `(?<![\\p{L}\\p{N}])(?:${values.join('|')})(?![\\p{L}\\p{N}])`
      : null;
    const anywhere = escapedValues.length ? `(?:${escapedValues.join('|')})` : null;
    const parts = [anywhere, words].filter(Boolean);
    this._literal = parts.length === 0 ? false : new RegExp(parts.join('|'), 'giu');
    return this._literal;
  }

  /** Replace every known value in `text` by its placeholder, never inside a placeholder. */
  replaceKnown(text) {
    const regex = this.literalRegex();
    if (!regex || typeof text !== 'string') return text;
    const replace = part =>
      part.replace(regex, match => {
        const token = this.tokenOfLiteral(match);
        return token ? formatPlaceholder(token) : match;
      });
    let out = '';
    let at = 0;
    for (const placeholder of text.matchAll(PLACEHOLDER)) {
      out += replace(text.slice(at, placeholder.index)) + placeholder[0];
      at = placeholder.index + placeholder[0].length;
    }
    return out + replace(text.slice(at));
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
 * @param {Function|null} [deps.entities] - `EntityLookup#find`: what an entity model found
 * @returns {string} The text with placeholders
 */
export function maskText(text, guardrails, map, { secrets, runRegex, entities = null }) {
  if (typeof text !== 'string' || text.length === 0) return text;
  let current = text;
  for (let pass = 0; ; pass++) {
    const findings = [];
    let truncated = 0;
    for (const guardrail of guardrails) {
      // One detector at a time, so a failing one (a custom pattern that ran
      // out of time) keeps what the others found. As the guardrail says, a
      // failure refuses the call or lets that detector's values pass.
      for (const detector of guardrail.detectors) {
        try {
          if (detector.type === 'secrets') {
            findings.push(...findSecrets(current, secrets()));
            continue;
          }
          if (detector.type === 'entities') {
            // Read by the model before the masking ran (`withEntities`).
            if (!entities)
              throw Object.assign(new Error('No entity lookup'), { code: 'NO_ENTITIES' });
            findings.push(...entities(detector, current));
            continue;
          }
          const found = detectPatterns(current, [detector], {
            runRegex,
            compiled: guardrail.compiled
          });
          findings.push(...found.findings);
          truncated += found.truncated;
        } catch {
          if (guardrail.onError !== 'open') map.incomplete = 'error';
        }
      }
    }
    const placeholders = [...current.matchAll(PLACEHOLDER)].map(match => ({
      start: match.index,
      end: match.index + match[0].length
    }));
    // A finding that reaches into a placeholder (`<pii …/>` and the text
    // beside it) is cut around it: the placeholder stays, the rest of what
    // the detector found is masked. Only a finding wholly inside one is left.
    const pieces = [];
    for (const finding of findings) {
      let start = finding.start;
      for (const p of placeholders) {
        if (p.end <= start || p.start >= finding.end) continue;
        if (p.start > start) pieces.push({ start, end: p.start, finding });
        start = Math.max(start, p.end);
      }
      if (start < finding.end) pieces.push({ start, end: finding.end, finding });
    }
    // Overlapping findings are masked as one span, so no part of either is
    // left; the kind is the one of the finding that starts first (longest
    // first).
    const spans = [];
    for (const piece of pieces.sort((a, b) => a.start - b.start || b.end - a.end)) {
      if (piece.end <= piece.start) continue;
      if (current.slice(piece.start, piece.end).trim() === '') continue;
      const last = spans.at(-1);
      if (last && piece.start < last.end) last.end = Math.max(last.end, piece.end);
      else spans.push({ start: piece.start, end: piece.end, finding: piece.finding });
    }
    let out = '';
    let at = 0;
    let replaced = 0;
    for (const span of spans) {
      const value = current.slice(span.start, span.end);
      const token = map.tokenFor(value, placeholderKind(span.finding));
      if (!token) continue;
      out += current.slice(at, span.start) + formatPlaceholder(token);
      at = span.end;
      replaced += 1;
    }
    current = out + current.slice(at);
    if (truncated === 0 || replaced === 0) {
      // The detectors stopped at their limit but nothing new was masked:
      // what they did not report may still be in the text.
      if (truncated > 0) map.incomplete = 'limit';
      break;
    }
    if (pass + 1 >= MAX_PASSES) {
      map.incomplete = 'limit';
      break;
    }
  }
  return current;
}

/** Whether a content part is text. */
const isTextPart = part =>
  typeof part === 'string' || (part && typeof part === 'object' && typeof part.text === 'string');

/**
 * Message fields the adapters send as images or audio beside the text. The
 * text of an uploaded document is in the message content already, and the
 * pages of a scanned one travel as `imageData`: `fileData` itself is not sent.
 */
const MEDIA_FIELDS = ['imageData', 'audioData'];

/** Images, audio and files of a message that go to the model as they are. */
function nonTextOf(message) {
  let count = Array.isArray(message.content)
    ? message.content.filter(part => !isTextPart(part)).length
    : 0;
  for (const field of MEDIA_FIELDS) {
    const media = message[field];
    if (Array.isArray(media)) count += media.filter(Boolean).length;
    else if (media && typeof media === 'object') count += 1;
  }
  return count;
}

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

/** Two keys of one object became the same. */
class KeyCollision extends Error {}

/**
 * Map every string leaf, every key and every number or boolean of a JSON
 * value. A number or boolean goes to `fn` as text with `{ scalar }`; `fn`
 * returns the scalar itself to leave it as it is.
 */
function mapJsonStrings(value, fn) {
  if (typeof value === 'string') return fn(value);
  if (typeof value === 'number' || typeof value === 'boolean') {
    return fn(String(value), { scalar: value });
  }
  if (Array.isArray(value)) return value.map(item => mapJsonStrings(item, fn));
  if (value && typeof value === 'object') {
    const out = {};
    for (const [key, item] of Object.entries(value)) {
      const mapped = fn(key);
      if (Object.hasOwn(out, mapped)) throw new KeyCollision();
      // An own property, so a `__proto__` key stays a key.
      Object.defineProperty(out, mapped, {
        value: mapJsonStrings(item, fn),
        enumerable: true,
        writable: true,
        configurable: true
      });
    }
    return out;
  }
  return value;
}

/** `fn` for text only: numbers and booleans stay as they are. */
const textOnly = fn => (text, meta) => (meta ? meta.scalar : fn(text));

/**
 * Map the string leaves, keys and scalars of a tool call's JSON arguments,
 * so a value with a quote or a newline keeps the JSON valid. Arguments that
 * are not JSON are mapped as text. When two keys of one object would become
 * the same, the arguments stay as they are and `onCollision` is called: no
 * entry is dropped and the JSON stays valid.
 */
export function mapArguments(args, fn, onCollision) {
  if (typeof args === 'string' && args.trim() === '') return args;
  let parsed = args;
  if (typeof args === 'string') {
    try {
      parsed = JSON.parse(args);
    } catch {
      return fn(args);
    }
  } else if (!args || typeof args !== 'object') {
    return args;
  }
  try {
    const mapped = mapJsonStrings(parsed, fn);
    return typeof args === 'string' ? JSON.stringify(mapped) : mapped;
  } catch (error) {
    if (!(error instanceof KeyCollision)) throw error;
    onCollision?.();
    return args;
  }
}

function mapToolCalls(calls, fn, onCollision) {
  if (!Array.isArray(calls)) return calls;
  return calls.map(call =>
    call?.function
      ? {
          ...call,
          function: {
            ...call.function,
            arguments: mapArguments(call.function.arguments, fn, onCollision)
          }
        }
      : call
  );
}

/**
 * `fn` for tool-call arguments: a number or boolean is looked at as text; when
 * it is masked, the argument becomes a placeholder string with a token of its
 * own, so a later call gets the number back, not a string.
 */
function scalarAware(map) {
  return mask => (text, meta) => {
    const out = mask(text);
    if (!meta) return out;
    if (out === text) return meta.scalar;
    const own = [...out.matchAll(PLACEHOLDER)];
    const whole = own.length === 1 && own[0][0] === out ? tokenOfOwn(own[0]) : null;
    // Part of a number masked (`<pii type='id' id='1'/>5678`): the whole
    // number is masked instead, so the tool gets back a number and not a
    // string.
    const scalar = whole
      ? map.scalarTokenFor(whole)
      : map.scalarTokenOf(text, own[0][1].toUpperCase());
    return scalar ? formatPlaceholder(scalar) : out;
  };
}

/**
 * Mask the arguments of one tool call before the tool gets them (#4434,
 * stage `toolArguments`): string leaves, keys, and numbers or booleans the
 * detectors find. A placeholder the arguments hold already keeps its number.
 * When two keys would become the same, `map.incomplete` is set and the
 * arguments are returned as they are: the caller refuses the call.
 *
 * @param {Object|string} args - The parsed arguments (or their JSON)
 * @param {Object[]} guardrails - Compiled guardrails with action `mask`
 * @param {Object} deps - `{ secrets, runRegex }`
 * @returns {{args: Object|string, map: PlaceholderMap}}
 */
export function maskToolArguments(args, guardrails, deps) {
  const map = new PlaceholderMap();
  const collided = () => {
    map.incomplete = 'limit';
  };
  mapArguments(
    args,
    textOnly(text => {
      map.reserve(text);
      return text;
    })
  );
  const masked = mapArguments(
    args,
    scalarAware(map)(text => maskText(text, guardrails, map, deps)),
    collided
  );
  if (map.size === 0 || map.incomplete) return { args: map.incomplete ? args : masked, map };
  // A value the detectors found in one leaf is masked in every other.
  const out = mapArguments(
    masked,
    scalarAware(map)(text => map.markSent(map.replaceKnown(text))),
    collided
  );
  return { args: map.incomplete ? args : out, map };
}

/**
 * Mask the messages of a call: what the provider gets.
 *
 * Text of user, assistant and tool messages is always masked, so a value of
 * an earlier turn never reaches the model in a later one; the system prompt
 * only when a guardrail reads it. `providerContent` (signed thinking, server
 * tool blocks), images and files are left as they are, except Gemini's parts:
 * they are sent in place of the message's text and calls, and a part that was
 * changed here (arguments edited at the approval) holds real values. The project
 * excerpts a user message can start with count as system prompt
 * (`messageParts.js`).
 *
 * A message that a `toolResult` guardrail marked (`guardrailMask`: guardrail
 * ids), a tool result or a text made from one, is also masked by those
 * guardrails.
 *
 * @param {Array<Object>} messages - Generic messages
 * @param {Object[]} guardrails - Compiled guardrails with action `mask`
 * @param {Object} deps - `{ secrets, runRegex }`
 * @param {Object} [options]
 * @param {Object[]} [options.toolResultGuardrails] - Compiled guardrails that mask the tool
 *   results that name them
 * @returns {{messages: Array<Object>, map: PlaceholderMap, nonText: number,
 *   nonTextGuardrailIds: string[]}} `nonText`: image, audio and file parts
 *   sent as they are; `nonTextGuardrailIds`: the guardrails that read a
 *   message with such parts (a `nonText: "block"` refuses only for those)
 */
export function maskMessages(messages, guardrails, deps, { toolResultGuardrails = [] } = {}) {
  const map = new PlaceholderMap();
  const list = Array.isArray(messages) ? messages : [];
  // The system prompt is read only by the guardrails whose scope names it;
  // every other message by all of them, so a value of an earlier turn is
  // masked again in the next call.
  const systemGuardrails = guardrails.filter(guardrail =>
    guardrail.scope?.includes('systemPrompt')
  );
  const toolResultById = new Map(toolResultGuardrails.map(guardrail => [guardrail.id, guardrail]));
  const forMessage = message => {
    if (message?.role === 'system') return systemGuardrails;
    // A tool result, or a text made from one (a condensed digest, the
    // summary call's input), carries the mark.
    if (!Array.isArray(message?.guardrailMask)) return guardrails;
    const marked = message.guardrailMask
      .map(id => toolResultById.get(id))
      .filter(guardrail => guardrail && !guardrails.includes(guardrail));
    return marked.length ? [...guardrails, ...marked] : guardrails;
  };
  /** Map a message's text, each piece with the guardrails that read it. */
  const mapText = (message, fn) => {
    const own = forMessage(message);
    let first = true;
    return mapContent(message.content, raw => {
      const { excerpts } = first ? splitProjectExcerpts(message, raw) : { excerpts: '' };
      first = false;
      if (!excerpts) return fn(raw, own);
      const shown = systemGuardrails.length ? fn(excerpts, systemGuardrails) : excerpts;
      return shown + fn(raw.slice(excerpts.length), own);
    });
  };
  const masks = message => message?.role !== 'system' || systemGuardrails.length > 0;
  // What the person typed, a tool returned, or a tool call's arguments may
  // hold a placeholder already: its number is not given out. The text of the
  // model's own answers is left out: with `restore: false` it holds the
  // placeholders of earlier calls, and numbering by first occurrence gives
  // their values the same numbers again.
  const reserve = text => {
    map.reserve(text);
    return text;
  };
  for (const message of list) {
    if (message?.role !== 'assistant') mapContent(message?.content, reserve);
    mapToolCalls(message?.tool_calls, textOnly(reserve));
    for (const part of replayedGoogleParts(message)) {
      if (part?.functionCall?.args) mapArguments(part.functionCall.args, textOnly(reserve));
    }
  }
  const maskArgument = scalarAware(map);
  // Two keys that would become the same cannot both be sent: refused.
  const collided = () => {
    map.incomplete = 'limit';
  };
  let nonText = 0;
  const nonTextGuardrailIds = new Set();
  // First the detectors over every text, in order, so numbers follow the
  // first occurrence; then every known value again as plain text, so a
  // value the detectors missed in one place (split differently, in a tool
  // argument) is masked there too.
  const detected = list.map(message => {
    if (!message || !masks(message)) return message;
    const own = forMessage(message);
    const parts = nonTextOf(message);
    if (parts > 0) {
      nonText += parts;
      for (const guardrail of own) nonTextGuardrailIds.add(guardrail.id);
    }
    const masked = {
      ...message,
      content: mapText(message, (raw, readers) => {
        const text = canonicalJson(raw);
        const out = maskText(text, readers, map, deps);
        // Values JSON escapes are found decoded; the step below replaces
        // their escaped form in the text.
        for (const decoded of escapedStrings(text)) maskText(decoded, readers, map, deps);
        return out;
      })
    };
    // The arguments of earlier tool calls go to the model again: detected too.
    if (Array.isArray(message.tool_calls)) {
      masked.tool_calls = mapToolCalls(
        message.tool_calls,
        maskArgument(text => maskText(text, own, map, deps)),
        collided
      );
    }
    // So do Gemini's own parts, and the message's fields may hold less than they
    // do: an earlier step is shortened there, not in the parts.
    if (replayedGoogleParts(message).length > 0) {
      masked.providerContent = maskGoogleParts(
        message.providerContent,
        maskArgument(text => maskText(text, own, map, deps)),
        collided
      );
    }
    return masked;
  });
  if (map.size === 0) {
    return { messages: list, map, nonText, nonTextGuardrailIds: [...nonTextGuardrailIds] };
  }
  const wire = detected.map(message => {
    if (!message || !masks(message)) return message;
    const next = {
      ...message,
      content: mapText(message, text => map.markSent(map.replaceKnown(text)))
    };
    if (Array.isArray(next.tool_calls)) {
      next.tool_calls = mapToolCalls(
        next.tool_calls,
        maskArgument(text => map.replaceKnown(text)),
        collided
      );
      mapToolCalls(
        next.tool_calls,
        textOnly(text => map.markSent(text))
      );
    }
    if (replayedGoogleParts(next).length > 0) {
      next.providerContent = maskGoogleParts(
        next.providerContent,
        maskArgument(text => map.markSent(map.replaceKnown(text))),
        collided
      );
    }
    return next;
  });
  return {
    messages: withHint(wire),
    map,
    nonText,
    nonTextGuardrailIds: [...nonTextGuardrailIds]
  };
}

/** The parts of Gemini's own turn a message sends back, or none. */
function replayedGoogleParts(message) {
  const { provider, blocks } = message?.providerContent ?? {};
  return provider === 'google' && Array.isArray(blocks) ? blocks : [];
}

/** Gemini's parts with `mask` applied to their text and call arguments. */
function maskGoogleParts(providerContent, mask, onCollision) {
  return {
    ...providerContent,
    blocks: providerContent.blocks.map(part => {
      if (part?.functionCall?.args) {
        const args = mapArguments(part.functionCall.args, mask, onCollision);
        return { ...part, functionCall: { ...part.functionCall, args } };
      }
      return typeof part?.text === 'string' ? { ...part, text: mask(part.text) } : part;
    })
  };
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
 * Put the values back into `text`. A placeholder the map does not know stays
 * as written.
 *
 * @param {string} text
 * @param {PlaceholderMap} map
 * @returns {string}
 */
export function unmaskText(text, map) {
  if (typeof text !== 'string' || !text || map.size === 0) return text;
  // A closing `</pii>` the stream released after its placeholder had been
  // restored stands alone: it is dropped.
  return restorePlaceholders(text, token => map.byToken.get(token)).replace(LONE_END_TAG, '');
}

/** A closing placeholder tag without its placeholder. */
const LONE_END_TAG = /(?:\\?<|&lt;)\\?\/pii\s*\\?(?:>|&gt;)/gi;

/**
 * Put the values back into the arguments of tool calls.
 *
 * @param {Array<Object>} calls
 * @param {PlaceholderMap} map
 * @returns {Array<Object>}
 */
export function unmaskToolCalls(calls, map) {
  let collided = false;
  const restored = mapToolCalls(
    calls,
    (text, meta) => {
      if (meta) return meta.scalar;
      // A placeholder of a number or boolean, alone and written any way the
      // model writes one: the tool gets the scalar.
      const token = writtenToken(text);
      if (token && map.scalarTokens.has(token)) {
        const value = map.byToken.get(token);
        if (value === 'true' || value === 'false') return value === 'true';
        const number = Number(value);
        if (value !== undefined && Number.isFinite(number)) return number;
      }
      return unmaskText(text, map);
    },
    () => {
      collided = true;
    }
  );
  // Two keys that became the same: the tool would get placeholders or lose
  // an entry, so the call is refused.
  if (collided) {
    throw Object.assign(new Error('A tool call could not get its masked values back'), {
      code: 'GUARDRAIL_UNMASK_FAILED'
    });
  }
  return restored;
}

/** The token of `text` when it is one placeholder as the model writes it, or null. */
const writtenToken = placeholderToken;

/**
 * Where the text that may still become a placeholder starts: the first `<`,
 * `&`, `\\` or `%` of the last {@link MAX_HOLD_BACK} characters from which
 * the rest can still grow into a placeholder; `text.length` when there is
 * none.
 */
function holdFrom(text) {
  const floor = Math.max(0, text.length - MAX_HOLD_BACK);
  for (let at = floor; at < text.length; at++) {
    const char = text[at];
    if (char !== '<' && char !== '&' && char !== '\\' && char !== '%') continue;
    if (mayOpenPlaceholder(text.slice(at))) return at;
  }
  return text.length;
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
