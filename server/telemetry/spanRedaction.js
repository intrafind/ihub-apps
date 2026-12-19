// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The last check before a span leaves the process.
 *
 * Our own spans pass the attribute filter of `spans.js`. Spans of the HTTP,
 * undici and Express instrumentations do not: they record the inbound query
 * string (which carries the OIDC callback `code` and `state`), the outbound
 * URL with any `token`, `key` or signature parameter, the client's IP address,
 * and exception events whose message can quote a URL.
 *
 * {@link RedactingSpanProcessor} sits in front of the exporting processor and
 * rewrites every finished span in place:
 *
 * - `url.full` / `http.url`: user info, query and fragment removed;
 *   `http.target`: query removed; `url.query`: dropped;
 * - in those, in `url.path` and in the span name: the document and search
 *   profile ids of the iFinder files routes and iFinder calls replaced by
 *   `{id}` / `{profile}` (`redactIdSegments`);
 * - on SERVER spans the caller's address (`client.address`, `http.client_ip`,
 *   `network.peer.address`, …) is dropped: an employee's IP is an identity;
 * - on SERVER spans with a route (`http.route`), each value the route names by
 *   a parameter is replaced by its placeholder in `url.path` and `http.target`
 *   (`/chat/{chatId}`), or the path is dropped when the route does not fit it
 *   ({@link applyRoute}): a raw chat id next to the hashed
 *   `gen_ai.conversation.id` would undo the hash;
 * - on CLIENT spans started inside a tool call (`execute_tool …`), the URL is
 *   cut to `scheme://host[:port]` and the path dropped, unless prompt capture
 *   is on: a web search or a page read puts what the user researched into the
 *   path (a profile URL, an article). Paths of the known iFinder API
 *   (`redactIdSegments`) stay, with their ids replaced;
 * - forbidden attributes (groups, e-mail, error messages, auth headers) dropped;
 * - exception events lose message and stack, and the status message is
 *   cleared, unless `spans.includeOptInAttributes` is on.
 *
 * @module telemetry/spanRedaction
 */

import { createContextKey, SpanKind } from '@opentelemetry/api';

/**
 * Set in the context of a tool call span (`telemetry/traces.js`,
 * `startToolSpan`), so every span started below it, however deep, is known to
 * belong to a tool call.
 */
export const TOOL_CALL_CONTEXT_KEY = createContextKey('ihub.tool_call');

/** CLIENT spans started inside a tool call, marked in `onStart`. */
const toolClientSpans = new WeakSet();

/** Attributes holding a full URL. */
const FULL_URL_ATTRIBUTES = ['url.full', 'http.url'];

/** Attributes holding a path with an optional query. */
const TARGET_ATTRIBUTES = ['http.target'];

/** Attributes holding a path only. */
const PATH_ATTRIBUTES = ['url.path'];

/**
 * Path segments that name a document or a search profile, and the
 * placeholder they become (plan 4.8, control C21: no document id or profile
 * id on any span):
 *
 * - inbound `/api/integrations/<integration>/files/<id>[/content[/<name>]]`
 *   (SERVER spans of the files routes; the file name after `content` too);
 * - inbound `/api/integrations/ifinder/profiles/<profile>[/fields]` (SERVER
 *   spans of the browser's E2 and E8; E1, `/profiles` with no segment, names
 *   no profile);
 * - inbound `/api/integrations/ifinder/facets/<facet>/_search` (SERVER spans
 *   of the browser's E4: the facet id is the field the user lists, and an id
 *   the profile does not have is the user's own text);
 * - outbound iFinder `…/search-profiles/<profile>/docs/<id>`,
 *   `…/search-profiles/<profile>/facets/<facet>/_search` and
 *   `…/search-profiles/<profile>/_search` (CLIENT spans of `httpFetch`).
 *
 * Every pattern ignores case: express routes `/API/Integrations/IFINDER/…`
 * as it routes `/api/integrations/ifinder/…`, so a path in another case
 * reaches the same handler and must lose its value the same way.
 *
 * The route family stays readable (`/files/{id}/content`); the value is gone.
 * The patterns are anchored to these paths: they run on every span, and a
 * `/docs/` elsewhere (iHub's own `/api/docs/…`, a crawled site) is left as it
 * is.
 */
const ID_SEGMENTS = [
  [/(\/integrations\/[^/?#]+\/files\/)[^/?#]+(\/content\/)[^/?#]+/gi, '$1{id}$2{name}'],
  [/(\/integrations\/[^/?#]+\/files\/)[^/?#]+/gi, '$1{id}'],
  [/(\/integrations\/ifinder\/profiles\/)[^/?#]+/gi, '$1{profile}'],
  [/(\/integrations\/ifinder\/facets\/)[^/?#]+/gi, '$1{facet}'],
  [/(\/search-profiles\/)[^/?#]+(\/docs\/)[^/?#]+/gi, '$1{profile}$2{id}'],
  [/(\/search-profiles\/)[^/?#]+(\/facets\/)[^/?#]+/gi, '$1{profile}$2{facet}'],
  [/(\/search-profiles\/)[^/?#]+/gi, '$1{profile}']
];

/**
 * A URL or path with the document and profile ids of {@link ID_SEGMENTS}
 * replaced by placeholders.
 *
 * @param {unknown} value
 * @returns {unknown}
 *
 * @example
 * redactIdSegments('/api/integrations/ifinder/files/doc-1/content');
 * // '/api/integrations/ifinder/files/{id}/content'
 */
export function redactIdSegments(value) {
  if (typeof value !== 'string') return value;
  return ID_SEGMENTS.reduce(
    (text, [pattern, replacement]) => text.replace(pattern, replacement),
    value
  );
}

/** Attributes removed from every span. */
const DROPPED_ATTRIBUTES = [
  'url.query',
  'user.groups',
  'user.email',
  'user.name',
  'user.full_name',
  'enduser.id',
  'error.message',
  'http.request.header.authorization',
  'http.request.header.cookie',
  'http.response.header.set-cookie'
];

/** Attributes removed from SERVER spans: the caller's address. */
const CALLER_ADDRESS_ATTRIBUTES = [
  'client.address',
  'client.port',
  'http.client_ip',
  'network.peer.address',
  'network.peer.port',
  'net.peer.ip',
  'net.peer.port',
  'net.sock.peer.addr',
  'net.sock.peer.port'
];

/**
 * A URL without user info, query string and fragment. A value that is not a
 * parseable absolute URL is cut at the first `?` or `#`.
 *
 * @param {unknown} value
 * @returns {unknown}
 */
export function stripUrl(value) {
  if (typeof value !== 'string') return value;
  try {
    const url = new URL(value);
    url.username = '';
    url.password = '';
    url.search = '';
    url.hash = '';
    return url.toString();
  } catch {
    return stripQuery(value);
  }
}

/**
 * A path without its query string and fragment.
 *
 * @param {unknown} value
 * @returns {unknown}
 */
export function stripQuery(value) {
  if (typeof value !== 'string') return value;
  const cut = value.search(/[?#]/);
  return cut === -1 ? value : value.slice(0, cut);
}

/** Attributes holding the concrete path of an inbound request. */
const ROUTED_PATH_ATTRIBUTES = ['url.path', 'http.target'];

/**
 * A request path with every value the route names by a parameter replaced by
 * that parameter's placeholder: `/ihub/api/apps/chat/chat/1f3c…` under the route
 * `/api/apps/:appId/chat/:chatId` becomes `/ihub/api/apps/{appId}/chat/{chatId}`.
 * The route is matched against the end of the path, so a base path in front
 * stays. A path the route does not fit segment by segment (a wildcard, a
 * regular expression, a different length) is dropped: undefined.
 *
 * @param {unknown} value - The path, possibly with a query (already stripped)
 * @param {string} route - `http.route`
 * @returns {string|undefined}
 */
export function applyRoute(value, route) {
  if (typeof value !== 'string') return undefined;
  const path = stripQuery(value);
  const routeSegments = route.split('/').filter(Boolean);
  const pathSegments = path.split('/');
  // Leading empty segment of an absolute path stays.
  const offset = pathSegments.length - routeSegments.length;
  if (routeSegments.length === 0) return path;
  if (offset < 1) return undefined;
  for (let i = 0; i < routeSegments.length; i += 1) {
    const routeSegment = routeSegments[i];
    const index = offset + i;
    if (/^:[A-Za-z_$][\w$]*$/.test(routeSegment)) {
      // A placeholder `redactIdSegments` already set (`{profile}`) stays, so the
      // path reads like the span name and the CLIENT spans.
      if (!/^\{\w+\}$/.test(pathSegments[index])) {
        pathSegments[index] = `{${routeSegment.slice(1)}}`;
      }
    } else if (routeSegment.toLowerCase() !== pathSegments[index]?.toLowerCase()) {
      return undefined;
    }
  }
  return pathSegments.join('/');
}

/**
 * The origin of a URL (`https://host:port`), or undefined when it has none.
 *
 * @param {unknown} value
 * @returns {string|undefined}
 */
function originOf(value) {
  if (typeof value !== 'string') return undefined;
  try {
    const { origin } = new URL(value);
    return origin && origin !== 'null' ? origin : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Cut the URL of an outbound call made by a tool to its origin, in place.
 * A path of the known iFinder API is kept (with its ids replaced later): it
 * names an operation, not what the user asked for.
 *
 * @param {Object} attributes
 */
function reduceToolUrl(attributes) {
  for (const key of FULL_URL_ATTRIBUTES) {
    if (!(key in attributes)) continue;
    const value = stripUrl(attributes[key]);
    if (typeof value === 'string' && redactIdSegments(value) !== value) continue;
    const origin = originOf(value);
    if (origin) attributes[key] = origin;
    else delete attributes[key];
  }
  for (const key of [...PATH_ATTRIBUTES, ...TARGET_ATTRIBUTES]) {
    if (!(key in attributes)) continue;
    const value = stripQuery(attributes[key]);
    if (typeof value === 'string' && redactIdSegments(value) !== value) continue;
    delete attributes[key];
  }
}

/**
 * Rewrite the attributes of one finished span in place.
 *
 * @param {import('@opentelemetry/sdk-trace').ReadableSpan} span
 * @param {Object} [options]
 * @param {boolean} [options.includeOptInAttributes] - Keep exception messages
 * @param {boolean} [options.inToolCall] - The span was started inside a tool call
 * @param {boolean} [options.capturesContent] - Prompt capture is on: tool URLs stay
 */
export function redactSpan(
  span,
  { includeOptInAttributes = false, inToolCall = false, capturesContent = false } = {}
) {
  const attributes = span?.attributes;
  if (attributes && typeof attributes === 'object') {
    if (inToolCall && !capturesContent && span.kind === SpanKind.CLIENT) {
      reduceToolUrl(attributes);
    }
    for (const key of FULL_URL_ATTRIBUTES) {
      if (key in attributes) attributes[key] = redactIdSegments(stripUrl(attributes[key]));
    }
    for (const key of TARGET_ATTRIBUTES) {
      if (key in attributes) attributes[key] = redactIdSegments(stripQuery(attributes[key]));
    }
    for (const key of PATH_ATTRIBUTES) {
      if (key in attributes) attributes[key] = redactIdSegments(attributes[key]);
    }
    // A span named after its concrete path (an instrumentation without a route) loses the ids too.
    if (typeof span.name === 'string') {
      const name = redactIdSegments(span.name);
      if (name !== span.name) span.name = name;
    }
    for (const key of DROPPED_ATTRIBUTES) delete attributes[key];
    if (span.kind === SpanKind.SERVER) {
      for (const key of CALLER_ADDRESS_ATTRIBUTES) delete attributes[key];
      const route = attributes['http.route'];
      if (typeof route === 'string' && route !== '') {
        for (const key of ROUTED_PATH_ATTRIBUTES) {
          if (!(key in attributes)) continue;
          const templated = applyRoute(attributes[key], route);
          if (templated === undefined) delete attributes[key];
          else attributes[key] = templated;
        }
      }
    }
  }
  if (!includeOptInAttributes) {
    for (const event of span?.events ?? []) {
      if (event?.name !== 'exception' || !event.attributes) continue;
      delete event.attributes['exception.message'];
      delete event.attributes['exception.stacktrace'];
    }
    if (span?.status?.message) span.status.message = undefined;
  }
}

/**
 * A span processor that redacts every span ({@link redactSpan}) before it
 * hands it to the exporting processor.
 */
export class RedactingSpanProcessor {
  /**
   * @param {import('@opentelemetry/sdk-trace').SpanProcessor} next
   * @param {() => {includeOptInAttributes?: boolean}} [getOptions] - Read per span, so admin changes apply
   */
  constructor(next, getOptions = () => ({})) {
    this.next = next;
    this.getOptions = getOptions;
  }

  onStart(span, parentContext) {
    try {
      if (span?.kind === SpanKind.CLIENT && parentContext?.getValue(TOOL_CALL_CONTEXT_KEY)) {
        toolClientSpans.add(span);
      }
    } catch {
      /* telemetry must never break a call */
    }
    this.next.onStart(span, parentContext);
  }

  onEnd(span) {
    let options;
    try {
      options = this.getOptions();
      // spans.enabled is switched off at runtime: the helpers stop creating
      // spans, and this drops the ones auto-instrumentation still creates.
      if (options.exportEnabled === false) return;
      redactSpan(span, { ...options, inToolCall: toolClientSpans.has(span) });
    } catch {
      // A span that could not be redacted is dropped, never exported as it is.
      return;
    }
    this.next.onEnd(span);
  }

  forceFlush() {
    return this.next.forceFlush();
  }

  shutdown() {
    return this.next.shutdown();
  }
}
