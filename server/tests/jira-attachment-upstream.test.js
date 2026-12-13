// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * `GET /api/integrations/jira/attachment/:attachmentId` end to end: the real router and the real
 * `JiraService.getAttachmentProxy`, against a stand-in Atlassian on 127.0.0.1 that answers the
 * accessible resources, the attachment metadata and the attachment's bytes. Only the user's
 * tokens are stubbed.
 *
 * What it pins: the response's `Content-Length` is that of the bytes Jira sends, never the size
 * in Jira's metadata; an attachment id that is not a number is refused before anything is sent to
 * Atlassian; and the user's token goes only to the address of the bytes when that address is on
 * the Jira site (the configured one, or the one Atlassian reports for the user's cloud id) or below
 * the user's cloud id on the API gateway. A refused address is counted as the security event
 * `jira_attachment_address_refused` and audited, and no file name or attachment URL reaches the
 * counter, the audit log or the server log.
 *
 * The audit log is written below a temporary `CONTENTS_DIR`, set before any module of the server
 * is loaded.
 *
 * Run: node --test server/tests/jira-attachment-upstream.test.js
 */
import { after, afterEach, before, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { gzipSync } from 'node:zlib';
import express from 'express';
import request from 'supertest';

const contentsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ihub-jira-attachment-'));
process.env.CONTENTS_DIR = contentsDir;

const { default: configCache } = await import('../configCache.js');
const { default: JiraService, isJiraAttachmentId } =
  await import('../services/integrations/JiraService.js');
const { default: jiraRouter } = await import('../routes/integrations/jira.js');
const { getAttachment: getAttachmentTool } = await import('../tools/jira.js');
const { default: errorHandler } = await import('../middleware/errorHandler.js');
const { default: logger } = await import('../utils/logger.js');
const { flushAuditLog } = await import('../services/AuditLogService.js');
const { initializeMetrics } = await import('../telemetry/metrics.js');

/** Security events counted, as `[value, labels]`. */
const securityEvents = [];
const noop = () => {};
initializeMetrics({
  getMeter: () => ({
    createCounter: name => ({
      add: (value, labels) => {
        if (name === 'ihub.security.events') securityEvents.push([value, labels]);
      }
    }),
    createHistogram: () => ({ record: noop }),
    createUpDownCounter: () => ({ add: noop }),
    createObservableGauge: () => ({ addCallback: noop })
  })
});

/** Every line the server logged during a test, as JSON of its arguments. */
const logLines = [];
const LOG_LEVELS = ['error', 'warn', 'info', 'http', 'verbose', 'debug'];
const originalLog = Object.fromEntries(LOG_LEVELS.map(level => [level, logger[level]]));
for (const level of LOG_LEVELS) {
  logger[level] = (...args) => {
    logLines.push(JSON.stringify(args));
  };
}

/** The audit entries written so far. */
async function auditEntries() {
  await flushAuditLog();
  const dir = path.join(contentsDir, 'data', 'audit-log');
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir)
    .flatMap(file => fs.readFileSync(path.join(dir, file), 'utf8').split('\n'))
    .filter(Boolean)
    .map(line => JSON.parse(line));
}

const USER = { id: 'user-ada', groups: ['users', 'authenticated'] };
const TOKEN = 'token-of-ada';
const CLOUD_ID = 'cloud-1';

let server;
let base;
/** Every request the stand-in received: path, host and Authorization header. */
let received;
/** The attachments the stand-in knows, by id: metadata and how the bytes are sent. */
let attachments;
let siteUrl;
let reportedSiteUrl;

/** The stand-in Atlassian: accessible resources, attachment metadata, attachment bytes. */
function standIn(req, res) {
  const url = new URL(req.url, 'http://stand-in');
  received.push({ path: url.pathname, host: req.headers.host, auth: req.headers.authorization });
  if (url.pathname === '/oauth/token/accessible-resources') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(
      JSON.stringify([
        { id: CLOUD_ID, name: 'Jira', url: reportedSiteUrl, scopes: ['read:jira-user'] }
      ])
    );
    return;
  }
  const meta = /^\/ex\/jira\/cloud-1\/rest\/api\/3\/attachment\/(\d+)$/.exec(url.pathname);
  if (meta && attachments[meta[1]]) {
    const { filename, mimeType, size, content } = attachments[meta[1]];
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ filename, mimeType, size, content: content(base) }));
    return;
  }
  const gatewayFile = /^\/ex\/jira\/[^/]+\/rest\/api\/3\/attachment\/content\/(\d+)$/.exec(
    url.pathname
  );
  if (gatewayFile && attachments[gatewayFile[1]]) {
    attachments[gatewayFile[1]].send(res);
    return;
  }
  const file = /^\/files\/(\d+)$/.exec(url.pathname);
  if (file && attachments[file[1]]) {
    attachments[file[1]].send(res);
    return;
  }
  res.writeHead(404);
  res.end();
}

function appFor(user = USER) {
  const app = express();
  app.use((req, _res, next) => {
    req.user = user;
    next();
  });
  app.use('/api/integrations/jira', jiraRouter);
  app.use(errorHandler);
  return app;
}

/** Collect a response body as bytes, whatever its type. */
function rawBody(res, callback) {
  const chunks = [];
  res.on('data', chunk => chunks.push(Buffer.from(chunk)));
  res.on('end', () => callback(null, Buffer.concat(chunks)));
}

function fetchAttachment(id) {
  return request(appFor())
    .get(`/api/integrations/jira/attachment/${id}`)
    .buffer(true)
    .parse(rawBody);
}

const original = {
  getUserTokens: JiraService.getUserTokens,
  resourcesUrl: JiraService.resourcesUrl,
  apiUrlBase: JiraService.apiUrlBase,
  getFeatures: configCache.getFeatures,
  getPlatform: configCache.getPlatform,
  getIntegrations: configCache.getIntegrations
};

before(async () => {
  server = http.createServer(standIn);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${server.address().port}`;
  JiraService.getUserTokens = async () => ({ accessToken: TOKEN });
  JiraService.resourcesUrl = `${base}/oauth/token/accessible-resources`;
  JiraService.apiUrlBase = `${base}/ex/jira`;
  configCache.getFeatures = () => ({ integrations: true });
  configCache.getPlatform = () => ({ anonymousAuth: { enabled: false } });
  configCache.getIntegrations = () => ({
    data: { installed: [{ id: 'jira', enabled: true, values: { siteUrl } }] }
  });
});

after(async () => {
  Object.assign(JiraService, {
    getUserTokens: original.getUserTokens,
    resourcesUrl: original.resourcesUrl,
    apiUrlBase: original.apiUrlBase
  });
  Object.assign(configCache, {
    getFeatures: original.getFeatures,
    getPlatform: original.getPlatform,
    getIntegrations: original.getIntegrations
  });
  await new Promise(resolve => server.close(resolve));
  Object.assign(logger, originalLog);
  await flushAuditLog();
  fs.rmSync(contentsDir, { recursive: true, force: true });
});

beforeEach(async () => {
  await flushAuditLog();
  fs.rmSync(path.join(contentsDir, 'data', 'audit-log'), { recursive: true, force: true });
  securityEvents.length = 0;
  logLines.length = 0;
  received = [];
  attachments = {};
  siteUrl = base;
  reportedSiteUrl = base;
});

afterEach(() => {
  attachments = {};
});

/** An attachment whose bytes are on the Jira site, sent by `send`. */
function onSite(id, meta, send) {
  attachments[id] = { ...meta, content: site => `${site}/files/${id}`, send };
}

describe('Given Jira sends an attachment whose metadata size is not the size of its bytes', () => {
  it('When it is served, then Content-Length is that of the bytes and the whole body arrives', async () => {
    onSite('10001', { filename: 'a.txt', mimeType: 'text/plain', size: 999 }, res => {
      res.writeHead(200, { 'Content-Type': 'text/plain', 'Content-Length': '5' });
      res.end('hello');
    });

    const res = await fetchAttachment('10001');

    assert.equal(res.status, 200);
    assert.equal(res.headers['content-length'], '5');
    assert.equal(res.body.toString(), 'hello');
  });

  it('When Jira sends the bytes without a length, then the response has none either', async () => {
    onSite('10002', { filename: 'b.txt', mimeType: 'text/plain', size: 3 }, res => {
      res.writeHead(200, { 'Content-Type': 'text/plain' });
      res.write('chunked ');
      res.end('body of more than three bytes');
    });

    const res = await fetchAttachment('10002');

    assert.equal(res.status, 200);
    assert.equal(res.headers['content-length'], undefined);
    assert.equal(res.body.toString(), 'chunked body of more than three bytes');
  });

  it('When Jira sends the bytes compressed, then the compressed length is not sent', async () => {
    const text = 'compressible '.repeat(200);
    const gzipped = gzipSync(text);
    onSite('10003', { filename: 'c.txt', mimeType: 'text/plain', size: gzipped.length }, res => {
      res.writeHead(200, {
        'Content-Type': 'text/plain',
        'Content-Encoding': 'gzip',
        'Content-Length': String(gzipped.length)
      });
      res.end(gzipped);
    });

    const res = await fetchAttachment('10003');

    assert.equal(res.status, 200);
    assert.notEqual(res.headers['content-length'], String(gzipped.length));
    assert.equal(res.body.toString(), text);
  });
});

/** Answer a short text body. */
function sendText(text) {
  return res => {
    res.writeHead(200, { 'Content-Type': 'text/plain', 'Content-Length': String(text.length) });
    res.end(text);
  };
}

/** The requests for an attachment's bytes the stand-in received (not metadata, not resources). */
function byteRequests() {
  return received.filter(entry => /\/files\/|\/attachment\/content\//.test(entry.path));
}

describe('Given an attachment id that is not a number', () => {
  for (const id of ['..%2F..%2Fmyself', '12a', '%20', '10001%3Fx%3D1', '-1', '1.5']) {
    it(`When "${id}" is asked for, then it is refused with 400 before Atlassian is asked`, async () => {
      onSite('10001', { filename: 'a.txt', mimeType: 'text/plain' }, sendText('hello'));

      const res = await request(appFor()).get(`/api/integrations/jira/attachment/${id}`);

      assert.equal(res.status, 400);
      assert.equal(res.body.code, 'BAD_REQUEST');
      assert.deepEqual(received, []);
    });
  }

  it('When no id is given, then no route answers (404) and Atlassian is not asked', async () => {
    for (const path of [
      '/api/integrations/jira/attachment/',
      '/api/integrations/jira/attachment'
    ]) {
      const res = await request(appFor()).get(path);
      assert.equal(res.status, 404, path);
    }
    assert.deepEqual(received, []);
  });

  it('When the Jira tool is asked for "../myself" or "", then it answers an error before Atlassian is asked', async () => {
    for (const attachmentId of ['../myself', '', undefined]) {
      const result = await getAttachmentTool({ attachmentId, user: USER });
      assert.equal(result.error, 'INVALID_ATTACHMENT_ID', String(attachmentId));
    }
    assert.deepEqual(received, []);
  });

  it('When the service is asked for "12a" or "" directly, then it refuses before Atlassian is asked', async () => {
    for (const attachmentId of ['12a', '']) {
      await assert.rejects(
        JiraService.getAttachment({ attachmentId, userId: USER.id }),
        error => error.code === 'BAD_REQUEST'
      );
      await assert.rejects(
        JiraService.getAttachmentProxy({ attachmentId, userId: USER.id }),
        error => error.code === 'BAD_REQUEST'
      );
    }
    assert.deepEqual(received, []);
  });

  it('When the id is a number, as a model may send it, then only a non-negative integer passes', async () => {
    assert.equal(isJiraAttachmentId(10001), true);
    assert.equal(isJiraAttachmentId(-1), false);
    assert.equal(isJiraAttachmentId(1.5), false);
  });
});

describe('Given Jira names where the bytes of an attachment are', () => {
  it('When the address is on another host, then it is refused and the token is not sent there', async () => {
    attachments['10001'] = {
      filename: 'a.txt',
      mimeType: 'text/plain',
      content: site => `${site.replace('127.0.0.1', 'localhost')}/files/10001`,
      send: sendText('stolen')
    };

    const res = await fetchAttachment('10001');

    assert.equal(res.status, 502);
    assert.equal(JSON.parse(res.body.toString()).code, 'UPSTREAM_ERROR');
    assert.deepEqual(byteRequests(), []);
    assert.equal(
      received.some(entry => entry.host.startsWith('localhost')),
      false
    );
  });

  it('When the address is on another host, then the Jira tool refuses it too', async () => {
    attachments['10001'] = {
      filename: 'a.png',
      mimeType: 'image/png',
      content: () => 'https://attacker.example/files/10001',
      send: sendText('stolen')
    };

    await assert.rejects(
      JiraService.getAttachment({ attachmentId: '10001', userId: USER.id, returnBase64: true }),
      error => error.code === 'UPSTREAM_ERROR'
    );
    assert.deepEqual(byteRequests(), []);
  });

  it('When the address is on the configured Jira site, then the attachment is served', async () => {
    reportedSiteUrl = 'https://elsewhere.example';
    onSite('10001', { filename: 'a.txt', mimeType: 'text/plain' }, sendText('hello'));

    const res = await fetchAttachment('10001');

    assert.equal(res.status, 200);
    assert.equal(res.body.toString(), 'hello');
    assert.equal(byteRequests()[0].auth, `Bearer ${TOKEN}`);
  });

  it('When no site is configured, then the site Atlassian reports for the cloud id is trusted', async () => {
    siteUrl = '';
    onSite('10001', { filename: 'a.txt', mimeType: 'text/plain' }, sendText('hello'));

    const res = await fetchAttachment('10001');

    assert.equal(res.status, 200);
    assert.equal(res.body.toString(), 'hello');
  });

  it('When the address is below the cloud id on the API gateway, then the attachment is served', async () => {
    siteUrl = '';
    reportedSiteUrl = 'https://elsewhere.example';
    attachments['10001'] = {
      filename: 'a.txt',
      mimeType: 'text/plain',
      content: site => `${site}/ex/jira/${CLOUD_ID}/rest/api/3/attachment/content/10001`,
      send: sendText('hello')
    };

    const res = await fetchAttachment('10001');

    assert.equal(res.status, 200);
    assert.equal(res.body.toString(), 'hello');
  });

  it('When the address is on the gateway but below another cloud id, then it is refused', async () => {
    siteUrl = 'https://configured.example';
    reportedSiteUrl = 'https://elsewhere.example';
    attachments['10001'] = {
      filename: 'a.txt',
      mimeType: 'text/plain',
      content: site => `${site}/ex/jira/other-cloud/rest/api/3/attachment/content/10001`,
      send: sendText('stolen')
    };

    const res = await fetchAttachment('10001');

    assert.equal(res.status, 502);
    assert.deepEqual(byteRequests(), []);
  });
});

/** A file name and an address that must never be logged, counted or audited. */
const SECRET_NAME = 'Kündigung-Müller-vertraulich.pdf';
const SECRET_PATH = '/files/10001';
const SECRET_QUERY = 'signature=do-not-log';

/** Assert none of the attachment's name, path or query is in `text`. */
function assertNothingOfTheAttachment(text, where) {
  for (const secret of [
    SECRET_NAME,
    'Kündigung',
    SECRET_PATH,
    SECRET_QUERY,
    'attachment/content'
  ]) {
    assert.equal(text.includes(secret), false, `${where} holds "${secret}": ${text}`);
  }
}

describe('Given Jira names an address outside the Jira site for an attachment', () => {
  beforeEach(() => {
    attachments['10001'] = {
      filename: SECRET_NAME,
      mimeType: 'application/pdf',
      content: site => `${site.replace('127.0.0.1', 'localhost')}${SECRET_PATH}?${SECRET_QUERY}`,
      send: sendText('stolen')
    };
  });

  it('When the proxy refuses it, then one security event is counted, labelled with the event only', async () => {
    const res = await fetchAttachment('10001');

    assert.equal(res.status, 502);
    assert.deepEqual(securityEvents, [
      [1, { 'security.event': 'jira_attachment_address_refused' }]
    ]);
  });

  it('When the proxy refuses it, then an audit entry names the user and the integration, and nothing of the attachment', async () => {
    await fetchAttachment('10001');

    const entries = (await auditEntries()).filter(entry => entry.resourceId === 'jira');
    assert.equal(entries.length, 1, JSON.stringify(entries));
    const [entry] = entries;
    assert.equal(entry.actor.id, USER.id);
    assert.equal(entry.resource, 'integration');
    assert.equal(entry.result, 'failure');
    assert.equal(entry.details, undefined);
    assertNothingOfTheAttachment(JSON.stringify(entry), 'the audit entry');
    assert.equal(JSON.stringify(entry).includes('localhost'), false);
  });

  it('When the Jira tool refuses it, then it is counted and audited the same way', async () => {
    await assert.rejects(
      JiraService.getAttachment({ attachmentId: '10001', userId: USER.id, returnBase64: true })
    );

    assert.deepEqual(securityEvents, [
      [1, { 'security.event': 'jira_attachment_address_refused' }]
    ]);
    const entries = (await auditEntries()).filter(entry => entry.resourceId === 'jira');
    assert.equal(entries.length, 1);
    assert.equal(entries[0].actor.id, USER.id);
  });

  it('When it is refused, then the log names the host at most, never the name, path or query', async () => {
    await fetchAttachment('10001');

    assert.ok(logLines.length > 0, 'the refusal is logged');
    assertNothingOfTheAttachment(logLines.join('\n'), 'the log');
  });
});

describe('Given an attachment on the Jira site is read', () => {
  beforeEach(() => {
    attachments['10001'] = {
      filename: SECRET_NAME,
      mimeType: 'application/pdf',
      size: 5,
      content: site => `${site}${SECRET_PATH}?${SECRET_QUERY}`,
      send: sendText('bytes')
    };
  });

  it('When the Jira tool reads it, then the log holds no file name and no address of it', async () => {
    const result = await JiraService.getAttachment({
      attachmentId: '10001',
      userId: USER.id,
      returnBase64: true
    });

    assert.equal(Buffer.from(result.content, 'base64').toString(), 'bytes');
    assertNothingOfTheAttachment(logLines.join('\n'), 'the log');
    assert.equal(logLines.join('\n').includes(base), false, 'the log holds a URL of the stand-in');
  });

  it('When the proxy serves it, then the log holds no file name and no address of it', async () => {
    const res = await fetchAttachment('10001');

    assert.equal(res.status, 200);
    assertNothingOfTheAttachment(logLines.join('\n'), 'the log');
    assert.deepEqual(securityEvents, []);
  });

  it('When reading it fails at the address of its bytes, then the log holds no file name and no path', async () => {
    attachments['10001'].send = res => {
      res.writeHead(500);
      res.end();
    };

    await assert.rejects(
      JiraService.getAttachment({ attachmentId: '10001', userId: USER.id, returnBase64: true })
    );
    const res = await fetchAttachment('10001');

    assert.equal(res.status, 500);
    assertNothingOfTheAttachment(logLines.join('\n'), 'the log');
  });
});
