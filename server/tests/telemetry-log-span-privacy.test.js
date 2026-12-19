// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * What still left the server after the telemetry rollout (#4017), and the
 * content on ordinary log lines (#4057):
 *
 * 1. An exported log record's body is redacted: an e-mail address, a JWT or a
 *    bearer token a call site wrote into the message text does not reach the
 *    log backend (`telemetry/logBridge.js`).
 * 2. A SERVER span with a route names the values of its path by the route's
 *    placeholders, so the raw chat id does not sit next to the hashed
 *    `gen_ai.conversation.id` (`telemetry/spanRedaction.js`).
 * 3. An outbound call made inside a tool call carries only the host of its
 *    URL, unless prompt capture is on: the path of a web search or a page read
 *    is what the user researched.
 * 4. The chat request line at level `info` carries the length of the question,
 *    its text only at level `debug` (`utils.js`, `logInteraction`).
 */
import { afterAll, beforeAll, beforeEach, describe, expect, test } from '@jest/globals';
import { ROOT_CONTEXT, SpanKind } from '@opentelemetry/api';
import {
  InMemorySpanExporter,
  SimpleSpanProcessor,
  TracerProvider
} from '@opentelemetry/sdk-trace';
import winston from 'winston';
import { redactLogBody } from '../telemetry/logBridge.js';
import {
  applyRoute,
  RedactingSpanProcessor,
  TOOL_CALL_CONTEXT_KEY
} from '../telemetry/spanRedaction.js';
import { addLogTransport, setLogLevel } from '../utils/logger.js';
import { logInteraction } from '../utils.js';

const EMAIL = 'zq-sentinel-jane.doe@example.com';
const JWT = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJqYW5lIn0.fake-test-signature';
const CHAT_ID = 'zq-chat-7d1e2f';
const TOPIC = 'zq-topic-jane-doe-salary';

describe('Given a log line exported to the OpenTelemetry logs pipeline', () => {
  test('when its message names a user by e-mail, then the body carries a marker instead', () => {
    const body = redactLogBody(`Generating iFinder JWT for user ${EMAIL} with scope 'search'`);
    expect(body).not.toContain(EMAIL);
    expect(body).toContain('[REDACTED:email]');
    expect(body).toContain("with scope 'search'");
  });

  test('when its message carries a JWT or a bearer token, then neither is exported', () => {
    const body = redactLogBody(`Token ${JWT} rejected; header Bearer abcdefghijklmnop1234`);
    expect(body).not.toContain(JWT);
    expect(body).not.toContain('abcdefghijklmnop1234');
  });

  test('when the message is longer than 2000 characters, then the body is cut', () => {
    expect(redactLogBody('x'.repeat(5000))).toHaveLength(2000);
  });

  test('when the message is not a string, then it is exported as text', () => {
    expect(redactLogBody(42)).toBe('42');
  });
});

describe('Given the route of an inbound request', () => {
  test('when it names parameters, then their values become placeholders and a base path stays', () => {
    expect(applyRoute(`/ihub/api/apps/chat/chat/${CHAT_ID}`, '/api/apps/:appId/chat/:chatId')).toBe(
      '/ihub/api/apps/{appId}/chat/{chatId}'
    );
  });

  test('when the route does not fit the path segment by segment, then the path is dropped', () => {
    expect(applyRoute(`/api/apps/chat/${CHAT_ID}`, '/api/apps/:appId/chat/:chatId')).toBe(
      undefined
    );
    expect(applyRoute(`/api/files/${CHAT_ID}`, '/api/*')).toBe(undefined);
  });

  test('when the route has no parameter, then the path stays as it is', () => {
    expect(applyRoute('/api/health', '/api/health')).toBe('/api/health');
  });
});

describe('Given spans that pass the redacting span processor', () => {
  const exporter = new InMemorySpanExporter();
  let options = {};
  const provider = new TracerProvider({
    spanProcessors: [
      new RedactingSpanProcessor(new SimpleSpanProcessor({ exporter }), () => options)
    ]
  });
  const tracer = provider.getTracer('test');
  const toolContext = ROOT_CONTEXT.setValue(TOOL_CALL_CONTEXT_KEY, true);

  /** End one span, started in `ctx`; return what was exported. */
  function exported(kind, attributes, ctx = ROOT_CONTEXT) {
    exporter.reset();
    tracer.startSpan('GET', { kind, attributes }, ctx).end();
    return exporter.getFinishedSpans()[0];
  }

  beforeEach(() => {
    options = {};
  });
  afterAll(() => provider.shutdown());

  test('when a SERVER span of a chat route has the raw chat id in its path, then only the placeholder is exported', () => {
    const path = `/api/apps/chat/chat/${CHAT_ID}`;
    const span = exported(SpanKind.SERVER, {
      'url.path': path,
      'http.target': `${path}?x=1`,
      'http.route': '/api/apps/:appId/chat/:chatId'
    });
    expect(span.attributes['url.path']).toBe('/api/apps/{appId}/chat/{chatId}');
    expect(span.attributes['http.target']).toBe('/api/apps/{appId}/chat/{chatId}');
    expect(JSON.stringify(span.attributes)).not.toContain(CHAT_ID);
  });

  test('when a SERVER span has no route, then its path is kept', () => {
    const span = exported(SpanKind.SERVER, { 'url.path': '/favicon.ico' });
    expect(span.attributes['url.path']).toBe('/favicon.ico');
  });

  test('when a tool call reads a page, then the CLIENT span carries only the host', () => {
    const span = exported(
      SpanKind.CLIENT,
      {
        'url.full': `https://news.example.com/people/${TOPIC}?ref=1`,
        'url.path': `/people/${TOPIC}`,
        'server.address': 'news.example.com'
      },
      toolContext
    );
    expect(span.attributes['url.full']).toBe('https://news.example.com/');
    expect(span.attributes['url.path']).toBeUndefined();
    expect(span.attributes['server.address']).toBe('news.example.com');
    expect(JSON.stringify(span.attributes)).not.toContain(TOPIC);
  });

  test('when a tool call searches iFinder, then the known API path stays with its ids replaced', () => {
    const span = exported(
      SpanKind.CLIENT,
      { 'url.full': 'https://ifinder.example.com/api/search-profiles/zq-profile/_search?q=x' },
      toolContext
    );
    expect(span.attributes['url.full']).toBe(
      'https://ifinder.example.com/api/search-profiles/{profile}/_search'
    );
  });

  test('when prompt capture is on, then a tool call keeps the path of its URL', () => {
    options = { capturesContent: true };
    const span = exported(
      SpanKind.CLIENT,
      { 'url.full': `https://news.example.com/people/${TOPIC}` },
      toolContext
    );
    expect(span.attributes['url.full']).toBe(`https://news.example.com/people/${TOPIC}`);
  });

  test('when an outbound call is not part of a tool call, then its path is kept', () => {
    const span = exported(SpanKind.CLIENT, {
      'url.full': 'https://llm.example.com/v1/chat/completions?api-version=1'
    });
    expect(span.attributes['url.full']).toBe('https://llm.example.com/v1/chat/completions');
  });
});

describe('Given a chat request written to the interaction log', () => {
  const captured = [];
  const QUESTION = 'zq-question what does jane doe earn?';

  beforeAll(() => {
    addLogTransport(
      new (class extends winston.Transport {
        log(info, callback) {
          captured.push(info);
          callback();
        }
      })()
    );
  });
  afterAll(() => setLogLevel('info'));
  beforeEach(() => {
    captured.length = 0;
  });

  async function logRequest() {
    await logInteraction('chat_request', {
      appId: 'chat',
      modelId: 'gpt-x',
      sessionId: 'chat-1',
      messages: [{ role: 'user', content: QUESTION }]
    });
  }

  test('when the level is info, then the line carries the length of the question, not its text', async () => {
    setLogLevel('info');
    await logRequest();
    const lines = captured.filter(info => info.component === 'ChatService');
    expect(lines).toHaveLength(1);
    expect(lines[0].type).toBe('CHAT_REQUEST');
    expect(lines[0].queryLength).toBe(QUESTION.length);
    expect(JSON.stringify(lines)).not.toContain('zq-question');
  });

  test('when the level is debug, then a second line carries the text for troubleshooting', async () => {
    setLogLevel('debug');
    await logRequest();
    const text = captured.find(info => info.type === 'CHAT_REQUEST_TEXT');
    expect(text?.query).toBe(QUESTION);
    expect(captured.find(info => info.type === 'CHAT_REQUEST').query).toBeUndefined();
  });
});
