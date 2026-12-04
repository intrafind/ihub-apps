// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * `GET /api/integrations/jira/attachment/:attachmentId` end to end: the real router and the real
 * `JiraService.getAttachmentProxy`, against a stand-in Atlassian on 127.0.0.1 that answers the
 * accessible resources, the attachment metadata and the attachment's bytes. Only the user's
 * tokens are stubbed.
 *
 * What it pins: the response's `Content-Length` is that of the bytes Jira sends, never the size
 * in Jira's metadata.
 *
 * Run: node --test server/tests/jira-attachment-upstream.test.js
 */
import { after, afterEach, before, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { gzipSync } from 'node:zlib';
import express from 'express';
import request from 'supertest';
import configCache from '../configCache.js';
import JiraService from '../services/integrations/JiraService.js';
import jiraRouter from '../routes/integrations/jira.js';
import errorHandler from '../middleware/errorHandler.js';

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
});

beforeEach(() => {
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
