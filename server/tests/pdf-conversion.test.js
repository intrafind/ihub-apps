// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Office files as PDF (`com.intrafind/pdf-conversion`): the request to the
 * service (`POST {serviceUrl}/v1/pdf`), how its answers are read, the
 * installation test, the SSRF check and TLS whitelist against a live local
 * service, and `?format=pdf` on the files and artifacts of a chat.
 */
import { after, before, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import os from 'node:os';
import path from 'node:path';

import configCache from '../configCache.js';
import {
  checkPdfConversionTarget,
  createPdfConversionConnector,
  normalizeServiceUrl
} from '../services/integrations/protocols/native/connectors/pdfConversion/index.js';
import { validateIntegrationDefinition } from '../validators/integrationDefinitionSchema.js';
import { officeMediaTypeOf } from '../../shared/officeFiles.js';
import { isPdfConversionAvailable } from '../services/pdfConversion/pdfConversion.js';
import { runInConversionSlot } from '../services/pdfConversion/conversionSlots.js';
import { initializeMetrics } from '../telemetry/metrics.js';
import '../services/integrations/protocols/native/connectors/register.js';
import integrationRegistry from '../services/integrations/definitions/IntegrationRegistry.js';
import { bootstrapStorage, shutdownStorageBootstrap } from '../storage/bootstrap.js';
import { getChatRepository } from '../services/chat/ChatRepository.js';
import { getArtifactRepository } from '../services/artifacts/ArtifactRepository.js';
import registerChatRoutes from '../routes/chats.js';
import errorHandler from '../middleware/errorHandler.js';
import { createSelfSignedCertificate, opensslAvailable } from './helpers/selfSignedCertificate.js';

const DEFINITION = new URL(
  '../defaults/integration-definitions/com.intrafind__pdf-conversion/integration.json',
  import.meta.url
);
const DOCX = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
const PDF = Buffer.from('%PDF-1.7\nfake');
const ADA = { id: 'user-ada', name: 'Ada' };
const GRACE = { id: 'user-grace', name: 'Grace' };

const setPlatform = (platform = {}) =>
  configCache.setCacheEntry('config/platform.json', { chats: { enabled: true }, ...platform });

const tick = () => new Promise(resolve => setImmediate(resolve));

const settings = (extra = {}) => ({
  baseUrl: 'http://if-access:9611/access-api',
  authorization: undefined,
  ref: null,
  refMissing: false,
  timeoutMs: 5000,
  ...extra
});

/** A connector whose service answers with `answer`, and the requests it got. */
function connectorWith(answer = {}, settingsOverride = {}) {
  const requests = [];
  const { status = 200, body = PDF, headers = {} } = answer;
  const connector = createPdfConversionConnector({
    fetchImpl: async (url, options) => {
      requests.push({ url, options });
      return new Response(body, { status, headers });
    },
    targetGuard: async () => ({}),
    settingsResolver: () => settings(settingsOverride)
  });
  return { connector, requests };
}

const convertDocx = connector =>
  connector.actions.convert.run({ content: 'AA==', mimeType: DOCX }, { values: {} });

describe('officeMediaTypeOf', () => {
  it('reads the extension only when no type is declared, and knows no inherited names', () => {
    assert.match(officeMediaTypeOf({ name: 'Report.DOCX' }), /wordprocessingml/);
    assert.equal(officeMediaTypeOf({ name: 'notes.constructor' }), null);
    assert.equal(officeMediaTypeOf({ name: 'Report.docx', mimeType: 'text/plain' }), null);
  });
});

describe('PDF conversion definition', () => {
  const read = () => JSON.parse(fs.readFileSync(DEFINITION, 'utf8'));

  it('is a valid built-in definition', () => {
    const result = validateIntegrationDefinition(read());
    assert.equal(result.success, true, JSON.stringify(result.errors || result.error));
    assert.equal(result.data.type, 'pdf-conversion');
  });

  it('is refused without the convert action', () => {
    const definition = read();
    definition.actions[0].name = 'render';
    assert.equal(validateIntegrationDefinition(definition).success, false);
  });
});

describe('PDF conversion service URL', () => {
  it('adds the API path, drops /v1/pdf and trailing slashes, refuses the rest', () => {
    assert.equal(normalizeServiceUrl('http://if-access:9611'), 'http://if-access:9611/access-api');
    assert.equal(
      normalizeServiceUrl('https://a.example.org/access-api/v1/pdf/'),
      'https://a.example.org/access-api'
    );
    assert.equal(
      normalizeServiceUrl('http://libreoffice:8080/api/'),
      'http://libreoffice:8080/api'
    );
    assert.equal(normalizeServiceUrl('ftp://h/access-api'), null);
    assert.equal(normalizeServiceUrl('http://user:pw@h/access-api'), null);
    assert.equal(normalizeServiceUrl(''), null);
  });
});

describe('PDF conversion convert', () => {
  it('posts the raw file with its type and returns the PDF', async () => {
    const { connector, requests } = connectorWith();
    const file = Buffer.from('504b0304', 'hex');
    const result = await connector.actions.convert.run(
      { content: file.toString('base64'), mimeType: DOCX },
      { values: {} }
    );
    assert.deepEqual(Buffer.from(result.content, 'base64'), PDF);
    const [{ url, options }] = requests;
    const sent = new URL(url);
    assert.equal(sent.pathname, '/access-api/v1/pdf');
    assert.equal(sent.searchParams.get('filename'), 'document.docx');
    assert.equal(sent.searchParams.get('content_type'), DOCX);
    assert.equal(options.method, 'POST');
    assert.equal(options.headers['Content-Type'], 'application/octet-stream');
    assert.equal(options.headers.Authorization, undefined);
    assert.equal(options.redirect, 'manual');
    assert.equal(options.dependency, 'pdf_conversion');
    assert.deepEqual(options.body, file);
    assert.ok(options.signal, 'a timeout is set');
  });

  it('sends the credential as the Authorization header', async () => {
    const { connector, requests } = connectorWith(
      {},
      { authorization: 'Bearer jwt', baseUrl: 'https://if-access.example.org/access-api' }
    );
    await convertDocx(connector);
    assert.equal(requests[0].options.headers.Authorization, 'Bearer jwt');
  });

  it('never sends the credential over plain http, except on the same machine', async () => {
    const authorization = 'Bearer jwt';
    const refused = async baseUrl => {
      const clear = connectorWith({}, { authorization, baseUrl });
      await assert.rejects(
        convertDocx(clear.connector),
        error => error.status === 400 && /https/.test(error.message) && !/jwt/.test(error.message)
      );
      assert.equal(clear.requests.length, 0);
    };
    await refused('http://10.1.2.3:9611/access-api');
    await refused('http://127.example.com/access-api');
    const local = connectorWith({}, { authorization, baseUrl: 'http://127.0.0.1:9611/access-api' });
    await convertDocx(local.connector);
    assert.equal(local.requests[0].options.headers.Authorization, authorization);

    // A proxy takes the request off the machine.
    const getPlatform = configCache.getPlatform;
    const proxy = { enabled: true, http: 'http://proxy:3128', noProxy: ['other.example.org'] };
    try {
      configCache.getPlatform = () => ({ proxy });
      await refused('http://127.0.0.1:9611/access-api');
      configCache.getPlatform = () => ({ proxy: { ...proxy, urlPatterns: ['/v1/pdf'] } });
      await refused('http://127.0.0.1:9611/access-api');
    } finally {
      configCache.getPlatform = getPlatform;
    }
  });

  it('refuses a type it does not convert, without calling the service', async () => {
    const { connector, requests } = connectorWith();
    await assert.rejects(
      connector.actions.convert.run({ content: 'AA==', mimeType: 'text/csv' }, {}),
      { status: 415 }
    );
    assert.equal(requests.length, 0);
  });

  it('reports the status of the service, a redirect and an answer that is no PDF', async () => {
    const failed = connectorWith({
      status: 429,
      body: JSON.stringify({ detail: 'queue is full' })
    });
    await assert.rejects(
      convertDocx(failed.connector),
      error => error.status === 429 && /HTTP 429: queue is full/.test(error.message)
    );
    const redirect = connectorWith({
      status: 302,
      body: null,
      headers: { location: 'https://login.example.org' }
    });
    await assert.rejects(convertDocx(redirect.connector), /redirect \(HTTP 302/);
    const page = connectorWith({ body: '<html>Sign in</html>' });
    await assert.rejects(convertDocx(page.connector), /did not answer with a PDF/);
  });
});

describe('PDF conversion installation test', () => {
  const statuses = steps => steps.map(step => [step.id, step.status]);

  it('converts a small document', async () => {
    const { connector, requests } = connectorWith();
    assert.deepEqual(statuses(await connector.test({ values: {} })), [
      ['service', 'ok'],
      ['convert', 'ok']
    ]);
    assert.match(requests[0].options.body.toString(), /^\{\\rtf1/);
  });

  it('names the API path and the needed version when the service answers 404', async () => {
    const { connector } = connectorWith({ status: 404, body: 'Not Found' });
    const [, step] = await connector.test({ values: {} });
    assert.equal(step.status, 'fail');
    assert.match(step.hints.join(' '), /\/access-api.*6\.10/);
  });

  it('stops at a missing URL and at a credential over plain http', async () => {
    const unset = connectorWith({}, { baseUrl: null });
    assert.deepEqual(statuses(await unset.connector.test({ values: {} })), [['service', 'fail']]);
    const clear = connectorWith({}, { authorization: 'Bearer t', ref: 'token' });
    assert.deepEqual(statuses(await clear.connector.test({ values: {} })), [['service', 'fail']]);
    assert.equal(clear.requests.length, 0);
  });
});

/** A conversion that runs until `finish` is called. */
function heldConversion() {
  const held = { started: false };
  held.convert = () => {
    held.started = true;
    return new Promise(resolve => (held.finish = resolve));
  };
  return held;
}

describe('PDF conversions at the same time', () => {
  const waits = [];
  let queued = 0;

  before(() => {
    const instrument = name => ({
      add: value => {
        if (name === 'ihub.pdf_conversion.queued') queued += value;
      },
      record: (value, labels) => {
        if (name === 'ihub.pdf_conversion.wait.duration') waits.push(labels);
      },
      addCallback: () => {}
    });
    const meter = new Proxy({}, { get: () => name => instrument(name) });
    initializeMetrics({ getMeter: () => meter });
  });
  beforeEach(() => {
    waits.length = 0;
  });
  const outcomes = () => waits.map(labels => labels['ihub.pdf_conversion.wait_outcome']);

  it('starts the next one when a place gets free', async () => {
    const [first, second] = [heldConversion(), heldConversion()];
    const one = runInConversionSlot(first.convert, { maxParallel: 1 });
    const two = runInConversionSlot(second.convert, { maxParallel: 1 });
    await tick();
    assert.deepEqual([first.started, second.started, queued], [true, false, 1]);
    first.finish('a');
    assert.equal(await one, 'a');
    await tick();
    assert.deepEqual([second.started, queued], [true, 0]);
    second.finish('b');
    assert.equal(await two, 'b');
    assert.deepEqual(outcomes(), ['started', 'started']);
  });

  it('refuses one that waits too long or was given up, and never runs it later', async () => {
    const running = heldConversion();
    const one = runInConversionSlot(running.convert, { maxParallel: 1 });
    const late = heldConversion();
    await assert.rejects(runInConversionSlot(late.convert, { maxParallel: 1, maxWaitMs: 5 }), {
      code: 'SERVICE_UNAVAILABLE'
    });
    const left = heldConversion();
    const leaving = new AbortController();
    const two = runInConversionSlot(left.convert, { maxParallel: 1, signal: leaving.signal });
    leaving.abort();
    await assert.rejects(two, { name: 'AbortError' });
    running.finish();
    await one;
    await tick();
    assert.deepEqual([late.started, left.started, queued], [false, false, 0]);
    assert.deepEqual(outcomes(), ['started', 'refused', 'cancelled']);
    // The place is free again, also after a conversion that failed.
    const fail = async () => {
      throw new Error('broken');
    };
    await assert.rejects(runInConversionSlot(fail, { maxParallel: 1 }), /broken/);
    assert.equal(await runInConversionSlot(async () => 'c', { maxParallel: 1 }), 'c');
  });

  it('lets only so many wait', async () => {
    const running = heldConversion();
    const one = runInConversionSlot(running.convert, { maxParallel: 1 });
    const leaving = new AbortController();
    const options = { maxParallel: 1, signal: leaving.signal };
    const waiting = Array.from({ length: 20 }, () => runInConversionSlot(async () => {}, options));
    await assert.rejects(
      runInConversionSlot(async () => {}, options),
      { code: 'SERVICE_UNAVAILABLE' }
    );
    leaving.abort();
    const settled = await Promise.allSettled(waiting);
    assert.ok(settled.every(({ status }) => status === 'rejected'));
    running.finish();
    await one;
    assert.equal(queued, 0);
  });
});

describe('PDF conversion against a live local service', () => {
  let baseDir;
  let plain;
  let plainUrl;
  let secure;
  let secureUrl;
  let certificate;
  let answer;
  const received = [];

  const serve = (req, res) => {
    const chunks = [];
    req.on('data', chunk => chunks.push(chunk));
    req.on('end', () => {
      received.push({ url: req.url, body: Buffer.concat(chunks) });
      const respond = () => {
        res.writeHead(answer.status, { 'Content-Type': 'application/pdf' });
        res.end(answer.body);
      };
      if (answer.held) answer.held.push(respond);
      else respond();
    });
  };
  const listen = async server => {
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    return `127.0.0.1:${server.address().port}`;
  };

  before(async () => {
    plain = http.createServer(serve);
    plainUrl = `http://${await listen(plain)}/access-api`;
    if (opensslAvailable) {
      certificate = createSelfSignedCertificate();
      secure = https.createServer({ key: certificate.key, cert: certificate.cert }, serve);
      secureUrl = `https://${await listen(secure)}/access-api`;
    }
    baseDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ihub-pdf-conversion-'));
    await bootstrapStorage({
      storage: { provider: 'filesystem', filesystem: { baseDir, flushIntervalMs: 25 } }
    });
    configCache.setCacheEntry('config/features.json', { chatPersistence: true });
    await integrationRegistry.ensureLoaded();
  });

  after(async () => {
    plain.closeAllConnections();
    await new Promise(resolve => plain.close(resolve));
    if (secure) {
      secure.closeAllConnections();
      await new Promise(resolve => secure.close(resolve));
    }
    certificate?.remove();
    await shutdownStorageBootstrap();
    fs.rmSync(baseDir, { recursive: true, force: true });
    configCache.setCacheEntry('config/integrations.json', { installed: [] });
  });

  beforeEach(() => {
    received.length = 0;
    answer = { status: 200, body: PDF };
    setPlatform({ ssrf: { allowedHosts: ['127.0.0.1'] } });
    install();
  });

  const install = (entry = {}) =>
    configCache.setCacheEntry('config/integrations.json', {
      installed: [
        {
          id: 'pdf-conversion',
          definition: 'com.intrafind/pdf-conversion',
          definitionVersion: '1.0.0',
          enabled: true,
          values: { serviceUrl: plainUrl },
          auth: { mode: 'none' },
          ...entry
        }
      ]
    });

  describe('address checks', () => {
    const convertAt = baseUrl =>
      convertDocx(createPdfConversionConnector({ settingsResolver: () => settings({ baseUrl }) }));

    it('lets a company-internal address through and refuses loopback unless allowed', async () => {
      setPlatform();
      const { lookup } = await checkPdfConversionTarget('http://10.1.2.3:9611/access-api');
      assert.equal(typeof lookup, 'function');
      await assert.rejects(convertAt(plainUrl), { code: 'PDF_CONVERSION_TARGET_BLOCKED' });
      assert.equal(received.length, 0);
    });

    it(
      'reaches a self-signed service only when its host is on the TLS whitelist',
      { skip: !opensslAvailable },
      async () => {
        const withSsl = ssl => setPlatform({ ssl, ssrf: { allowedHosts: ['127.0.0.1'] } });
        withSsl({ ignoreInvalidCertificates: true, domainWhitelist: ['127.0.0.1'] });
        assert.equal((await convertAt(secureUrl)).content, PDF.toString('base64'));
        withSsl({ ignoreInvalidCertificates: true, domainWhitelist: ['other.example'] });
        await assert.rejects(convertAt(secureUrl));
        withSsl({ ignoreInvalidCertificates: false, domainWhitelist: ['127.0.0.1'] });
        await assert.rejects(convertAt(secureUrl));
      }
    );
  });

  describe('?format=pdf', () => {
    const routes = [];
    const record =
      method =>
      (routePath, ...handlers) =>
        routes.push({ method, routePath, handlers });
    registerChatRoutes({
      get: record('get'),
      post: record('post'),
      put: record('put'),
      patch: record('patch'),
      delete: record('delete'),
      use: () => {}
    });

    /** GET a chat route as `user`; the authentication middleware is skipped. */
    async function get(suffix, params, user, query = { format: 'pdf' }, onResponse = () => {}) {
      const { handlers } = routes.find(
        route => route.method === 'get' && route.routePath.endsWith(suffix)
      );
      const req = { params, query, body: {}, headers: {}, user };
      const res = { statusCode: 200, body: null, headers: {} };
      res.status = code => Object.assign(res, { statusCode: code });
      res.json = res.send = value => Object.assign(res, { body: value });
      res.setHeader = (name, value) => {
        res.headers[name.toLowerCase()] = value;
        return res;
      };
      res.set = res.setHeader;
      const connection = new EventEmitter();
      res.once = connection.once.bind(connection);
      onResponse(connection, res);
      for (const handler of handlers.slice(1)) {
        try {
          await handler(req, res, () => {});
        } catch (error) {
          errorHandler(error, req, res, () => {});
          break;
        }
      }
      return res;
    }
    const getFile = (chatId, fileId, user = ADA, onResponse = undefined) =>
      get('/api/chats/:chatId/files/:fileId', { chatId, fileId }, user, undefined, onResponse);

    let chatCounter = 0;
    async function seedChat() {
      chatCounter += 1;
      const chatId = `chat-pdf-${chatCounter}`;
      await getChatRepository().ensureChat({ chatId, ownerId: ADA.id, appId: 'chat' });
      return chatId;
    }
    async function seedFile(file = {}) {
      const chatId = await seedChat();
      const repository = getChatRepository();
      const stored = await repository.fileStore().put(repository.fileScope(chatId), {
        ownerId: ADA.id,
        name: 'Salaries of Ada.docx',
        mimeType: DOCX,
        text: 'text',
        originalBuffer: Buffer.from('DOCX-BYTES'),
        storageMode: 'original_and_text',
        ...file
      });
      return { chatId, fileId: stored.id };
    }

    it('answers the owner of an uploaded file with its PDF, without telling the name', async () => {
      const { chatId, fileId } = await seedFile();
      const res = await getFile(chatId, fileId);
      assert.equal(res.statusCode, 200, JSON.stringify(res.body));
      assert.deepEqual(res.body, PDF);
      assert.equal(res.headers['content-type'], 'application/pdf');
      assert.match(res.headers['cache-control'], /^private,/);
      assert.equal(received[0].body.toString(), 'DOCX-BYTES');
      assert.doesNotMatch(decodeURIComponent(received[0].url), /Salaries/);
    });

    it('answers for a generated file too', async () => {
      const chatId = await seedChat();
      const artifact = await getArtifactRepository().put(
        getChatRepository().artifactScope(chatId),
        {
          kind: 'file',
          name: 'letter.docx',
          mimeType: DOCX,
          data: Buffer.from('LETTER').toString('base64'),
          runId: 'run-1'
        }
      );
      const res = await get(
        '/api/chats/:chatId/artifacts/:artifactId',
        { chatId, artifactId: artifact.id },
        ADA
      );
      assert.deepEqual(res.body, PDF);
      assert.equal(received[0].body.toString(), 'LETTER');
    });

    it('answers 404 to anybody else, and converts nothing', async () => {
      const { chatId, fileId } = await seedFile();
      assert.equal((await getFile(chatId, fileId, GRACE)).statusCode, 404);
      assert.equal(received.length, 0);
    });

    it('answers 415 for a file that is no Office document', async () => {
      const { chatId, fileId } = await seedFile({ name: 'a.csv', mimeType: 'text/csv' });
      const res = await getFile(chatId, fileId);
      assert.equal(res.statusCode, 415);
      assert.equal(received.length, 0);
    });

    it('is off without an installation that is switched on', async () => {
      const { chatId, fileId } = await seedFile();
      assert.equal(isPdfConversionAvailable(), true);
      install({ enabled: false });
      assert.equal(isPdfConversionAvailable(), false);
      const res = await getFile(chatId, fileId);
      assert.equal(res.statusCode, 503);
      assert.equal(res.body.code, 'PDF_CONVERSION_UNAVAILABLE');
    });

    it('converts as many files at once as the integration says, and skips one that was left', async () => {
      install({ values: { serviceUrl: plainUrl, maxParallel: 1 } });
      const { chatId, fileId } = await seedFile();
      answer.held = [];
      const until = async reached => {
        while (!reached()) await tick();
      };
      const first = getFile(chatId, fileId);
      await until(() => received.length === 1);
      let connection;
      const second = getFile(chatId, fileId, ADA, opened => (connection = opened));
      await until(() => connection?.listenerCount('close') > 0);
      connection.emit('close');
      assert.equal((await second).body, null);
      answer.held[0]();
      assert.deepEqual((await first).body, PDF);
      assert.equal(received.length, 1);
    });

    it('sends nothing for a waiting file once the integration is off, or the user was gone', async () => {
      install({ values: { serviceUrl: plainUrl, maxParallel: 1 } });
      const { chatId, fileId } = await seedFile();
      const left = await get(
        '/api/chats/:chatId/files/:fileId',
        { chatId, fileId },
        ADA,
        undefined,
        (connection, res) => (res.destroyed = true)
      );
      assert.equal(left.body, null);
      assert.equal(received.length, 0);

      answer.held = [];
      const first = getFile(chatId, fileId);
      while (received.length < 1) await tick();
      let connection;
      const second = getFile(chatId, fileId, ADA, opened => (connection = opened));
      while (!connection?.listenerCount('close')) await tick();
      for (let i = 0; i < 5; i += 1) await tick();
      install({ enabled: false });
      answer.held[0]();
      assert.deepEqual((await first).body, PDF);
      assert.equal((await second).body.code, 'PDF_CONVERSION_UNAVAILABLE');
      assert.equal(received.length, 1);
    });

    it('keeps the words of the service to itself when the conversion fails', async () => {
      const { chatId, fileId } = await seedFile();
      const failWith = async (status, code) => {
        answer = { status, body: 'internal host name' };
        const res = await getFile(chatId, fileId);
        assert.equal(res.body.code, code);
        assert.doesNotMatch(JSON.stringify(res.body), /internal host name/);
        return res.statusCode;
      };
      assert.equal(await failWith(500, 'PDF_CONVERSION_FAILED'), 502);
      assert.equal(await failWith(413, 'PAYLOAD_TOO_LARGE'), 413);
      assert.equal(await failWith(429, 'SERVICE_UNAVAILABLE'), 503);
      assert.equal(await failWith(200, 'PDF_CONVERSION_FAILED'), 502);
    });
  });
});
