// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * E3 (`POST /api/integrations/ifinder/documents/_search`): the paging over hits
 * iFinder returns without a document id, and the log privacy of a project id
 * that names no project. Found by the S3b QA round:
 *
 * 1. A hit iFinder returns without a document id is dropped by the hit view;
 *    the next cursor still starts behind every hit iFinder returned
 *    (`browserSearch.js` `searchDocuments`), so page 2 repeats no hit of page 1.
 * 2. A project id that names no project reaches no log line of any level,
 *    ConfigStore's line about a missing `projects/<id>.json` included
 *    (acceptance line 12: "a project id appears on no span, metric, log or
 *    detail").
 */
import crypto from 'node:crypto';

const { createHarness } = await import('./helpers/ifinderTierHarness.js');
const ADA = { id: 'user-ada', name: 'Ada', email: 'ada@example.com', groups: ['authenticated'] };
const h = await createHarness({ users: [ADA] });

const { startBrowserApp, post } = await import('./helpers/ifinderBrowserApp.js');
const { startIFinderStandIn, answer } = await import('./golden/surfaces/ifinderStandIn.js');
const { contractCorpus, CONTRACT_QUERY } = await import('./helpers/ifinderSearchCorpus.js');
const { default: router } = await import('../routes/integrations/ifinderBrowser.js');
const { default: errorHandler } = await import('../middleware/errorHandler.js');
const { default: logger } = await import('../utils/logger.js');
const { default: iFinderSearchProfiles } =
  await import('../services/integrations/iFinderSearchProfiles.js');
const { resetFieldCatalog } = await import('../services/integrations/ifinder/profileConfig.js');

const corpus = contractCorpus();
const standIn = await startIFinderStandIn({
  resultSet: corpus,
  publicKey: crypto.createPublicKey(process.env.IFINDER_PRIVATE_KEY)
});
const app = await startBrowserApp({ router, errorHandler, users: { ada: ADA } });
const search = body => post(app.url, '/documents/_search', body, { 'x-test-user': 'ada' });
const cursorOf = cursor => JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));

const LEVELS = ['error', 'warn', 'info', 'http', 'verbose', 'debug', 'silly'];
const records = [];
const originalLogger = {};

beforeAll(() => {
  for (const level of LEVELS) {
    originalLogger[level] = logger[level];
    logger[level] = (...args) => records.push({ level, args });
  }
});

afterAll(async () => {
  for (const level of LEVELS) logger[level] = originalLogger[level];
  await app.close();
  await standIn.close();
  await h.close();
});

beforeEach(() => {
  h.reset();
  standIn.reset();
  h.setPlatform({
    iFinder: { baseUrl: standIn.baseUrl, defaultSearchProfile: 'contracts', timeout: 5000 }
  });
  iFinderSearchProfiles.reset();
  resetFieldCatalog();
  records.length = 0;
});

test('Given iFinder answers page 1 with one hit that has no document id, when the user pages on, then the next cursor starts behind every hit iFinder returned, so no hit repeats on page 2', async () => {
  // iFinder's own page 1 of 20, with the id of its fifth hit gone.
  const page = answer(
    corpus,
    {
      method: 'POST',
      pathname: '/public-api/retrieval/api/v1/search-profiles/contracts/_search',
      searchParams: new URLSearchParams([['size', '20']]),
      body: { query: { query: CONTRACT_QUERY, query_type: 'QueryStringQuery' } }
    },
    { subject: ADA.email }
  ).body;
  expect(page.results).toHaveLength(20);
  delete page.results[4].document.id;
  standIn.inject({ status: 200, body: page });

  const page1 = await search({ q: CONTRACT_QUERY, facets: false });
  expect(page1.status).toBe(200);
  expect(page1.body.items).toHaveLength(19);
  // iFinder was asked for hits 0–19: page 2 starts at 20, not at 19.
  expect(cursorOf(page1.body.nextCursor).o).toBe(20);

  const page2 = await search({ q: CONTRACT_QUERY, facets: false, cursor: page1.body.nextCursor });
  const shown = new Set(page1.body.items.map(item => item.documentId));
  expect(page2.body.items.filter(item => shown.has(item.documentId))).toEqual([]);
});

test('Given a project id that names no project, when E3 searches and restores with it, then the id is in no log line of any level', async () => {
  const sentinel = 'zq-sentinel-project-5d2e';
  const answers = [
    await search({ q: CONTRACT_QUERY, projectId: sentinel }),
    await search({ documentIds: ['offers:open-1'], profileId: 'offers', projectId: sentinel })
  ];
  expect(answers.map(res => res.status)).toEqual([404, 404]);
  const offending = records
    .filter(({ args }) => JSON.stringify(args).includes(sentinel))
    .map(({ level, args }) => [level, args[0], args[1]?.component]);
  expect(offending).toEqual([]);
});
