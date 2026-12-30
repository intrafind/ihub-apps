// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * PDFs repaired for accessibility: who may start a repair, what an admin may
 * not do either, and what the routes answer to paths instead of ids, to an
 * outdated or missing `If-Match` and to corrections that are none. That bob,
 * carol and an anonymous visitor reach nothing of alice's is in the matrix of
 * `cross-user-authz.spec.js`; here alice has a repair of her own to correct.
 */

import { test, expect } from '@playwright/test';
import { contextFor, DENY, pdfFile, send } from './harness.js';
import { REPAIRS, SECRET, seedRepair } from './resources.js';

const ctx = {};
let repair;
let fileUrl;
let pageUrl;

test.beforeAll(async () => {
  for (const name of ['alice', 'bob', 'carol', 'admin', 'anonymous']) {
    ctx[name] = await contextFor(name);
  }
  repair = await seedRepair(ctx.alice, ['Second report', `${SECRET} one`, 'Two', 'Three']);
  fileUrl = `${REPAIRS}/${repair.repairId}/files/${repair.repairFileId}`;
  pageUrl = `${fileUrl}/pages/1`;
});

test.afterAll(async () => {
  await ctx.alice?.delete(`${REPAIRS}/${repair?.repairId}`);
  for (const context of Object.values(ctx)) await context.dispose();
});

const correct = (who, data, headers) =>
  send(ctx[who], { method: 'POST', url: `${pageUrl}/_correct`, data, headers });
const versionNow = async () => (await ctx.alice.get(pageUrl)).headers().etag;
const start = async (who, appId) =>
  send(ctx[who], {
    method: 'POST',
    url: REPAIRS,
    multipart: { ...(appId && { appId }), files: await pdfFile('a.pdf', ['A page']) }
  });
const countOf = async who => (await (await ctx[who].get(REPAIRS)).json()).items.length;

test('only who may use the app can start a repair', async () => {
  const refused = await start('carol', 'repair-pdfs');
  expect([refused.status, refused.json.code]).toEqual([404, 'NOT_FOUND']);
  // Leaving out the app is no way round it, for nobody.
  for (const who of ['carol', 'bob', 'admin']) {
    const unnamed = await start(who, null);
    expect([unnamed.status, unnamed.json.code], who).toEqual([400, 'VALIDATION_FAILED']);
  }
  // An app she may use, but one that repairs nothing.
  const other = await start('carol', 'chat');
  expect([other.status, other.json.code]).toEqual([400, 'BAD_REQUEST']);
  expect(await countOf('carol')).toBe(0);
  expect((await start('anonymous', 'repair-pdfs')).status).toBe(401);
  expect((await send(ctx.anonymous, { method: 'GET', url: REPAIRS })).status).toBe(401);
});

test('an admin reaches nobody else’s repair either', async () => {
  const etag = await versionNow();
  const calls = [
    ['GET', `${REPAIRS}/${repair.repairId}`],
    ['GET', fileUrl],
    ['GET', pageUrl],
    ['GET', `${fileUrl}/reading-list`],
    ['GET', `${fileUrl}/original`],
    ['GET', `${fileUrl}/result`],
    ['GET', `${REPAIRS}/${repair.repairId}/archive`],
    ['PATCH', fileUrl, { title: 'pwned' }],
    ['POST', `${pageUrl}/_correct`, { order: repair.repairOrder }],
    ['POST', `${REPAIRS}/${repair.repairId}/_resume`, {}],
    ['DELETE', `${REPAIRS}/${repair.repairId}`]
  ];
  for (const [method, url, data] of calls) {
    const headers = { 'if-match': etag };
    const res = await send(ctx.admin, { method, url, data, headers });
    expect([res.status, res.json?.code], `${method} ${url}`).toEqual([404, 'REPAIR_NOT_FOUND']);
    expect(res.text).not.toContain(SECRET);
  }
  expect(await versionNow()).toBe(etag);
});

test('a path is no id', async () => {
  const paths = [
    '..%2F..%2Fconfig%2Fplatform.json',
    '..%5C..%5Cconfig',
    '%2e%2e%2f%2e%2e',
    '%2Fetc%2Fpasswd',
    `${repair.repairId}%2F..%2F${repair.repairId}`,
    `${repair.repairId}%00`,
    'x'.repeat(3000)
  ];
  for (const path of paths) {
    for (const url of [
      `${REPAIRS}/${path}`,
      `${REPAIRS}/${path}/archive`,
      `${REPAIRS}/${repair.repairId}/files/${path}`,
      `${REPAIRS}/${repair.repairId}/files/${path}/original`,
      `${REPAIRS}/${repair.repairId}/files/${path}/pages/1`,
      `${fileUrl}/pages/${path}`
    ]) {
      const res = await send(ctx.alice, { method: 'GET', url });
      expect([400, 404], `${res.status} ${url}`).toContain(res.status);
      expect(res.text).not.toContain(SECRET);
    }
  }
  for (const page of ['0', '-1', '1.5', 'abc', '2', '1e99']) {
    const res = await send(ctx.alice, { method: 'GET', url: `${fileUrl}/pages/${page}` });
    expect([res.status, res.json?.code], page).toEqual([404, 'REPAIR_PAGE_NOT_FOUND']);
  }
});

test('a correction is made once, on the version it was made for', async () => {
  const etag = await versionNow();
  const order = [...repair.repairOrder].reverse();
  for (const headers of [undefined, { 'if-match': '*' }]) {
    const res = await correct('alice', { order }, headers);
    expect([res.status, res.json.code]).toEqual([400, 'BAD_REQUEST']);
  }
  for (const stale of ['"999"', 'nonsense', '"../0"', '""']) {
    const res = await correct('alice', { order }, { 'if-match': stale });
    expect([400, 409], `${res.status} ${stale}`).toContain(res.status);
  }
  expect(DENY).toContain((await correct('bob', { order }, { 'if-match': etag })).status);
  expect(await versionNow()).toBe(etag);

  // Two people with the same page open: the first one wins, the second one is told.
  const answers = await Promise.all(
    [1, 2].map(() => correct('alice', { order }, { 'if-match': etag }))
  );
  expect(answers.map(({ status }) => status).sort()).toEqual([200, 409]);
  expect(answers.find(({ status }) => status === 409).json.code).toBe('ETAG_MISMATCH');
  const { blocks } = await (await ctx.alice.get(pageUrl)).json();
  expect(blocks.map(({ text }) => text).join(' ')).toContain(SECRET);
  expect(await versionNow()).not.toBe(etag);
});

test('a broken or much too large correction changes nothing and gets a short answer', async () => {
  const etag = await versionNow();
  const headers = { 'if-match': etag, 'content-type': 'application/json' };
  const many = (length, value) => Array.from({ length }, () => value);
  const bodies = [
    [400, '{"order": [1,'],
    [400, '[]'],
    [400, '{}'],
    [400, '"order"'],
    [400, { order: 'all' }],
    [400, { order: [1.5, -1, null, '1'] }],
    [400, { order: repair.repairOrder, text: 'other words' }],
    [400, { order: repair.repairOrder, roles: [{ id: 1, role: 'JavaScript' }] }],
    [400, { order: many(1_000_000, 1) }],
    [400, { order: many(5000, 'x') }],
    [400, { order: [1], join: many(3000, many(1000, 1)) }],
    [413, `{"order": [${'1,'.repeat(27 * 1024 * 1024)}1]}`],
    // Well formed, but not this page: a block is missing, twice there or unknown.
    [409, { order: repair.repairOrder.slice(1) }],
    [409, { order: [...repair.repairOrder, repair.repairOrder[0]] }],
    [409, { order: [...repair.repairOrder, 4999] }],
    [409, { order: repair.repairOrder, join: [[repair.repairOrder[0], 4999]] }]
  ];
  for (const [status, body] of bodies) {
    const data = typeof body === 'string' ? Buffer.from(body) : body;
    const startedAt = Date.now();
    const res = await correct('alice', data, headers);
    const name = `${JSON.stringify(body).slice(0, 80)} -> ${res.status} ${res.text.slice(0, 200)}`;
    expect(res.status, name).toBe(status);
    expect(res.text.length, name).toBeLessThan(5000);
    expect(Date.now() - startedAt, name).toBeLessThan(10_000);
  }
  expect(await versionNow()).toBe(etag);
});
