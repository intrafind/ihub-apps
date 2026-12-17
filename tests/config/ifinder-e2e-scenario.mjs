// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Names, ports, users and documents of the real-server iFinder browser suite
 * (`tests/e2e-ifinder/`), shared by the stack script (`ifinder-e2e-server.mjs`),
 * the corpus of the iFinder stand-in (`ifinder-e2e-corpus.mjs`), the Playwright
 * config (`playwright.ifinder.config.js`) and the specs. Ports and the contents
 * directory are the suite's own, so it runs next to another suite in the same
 * checkout.
 *
 * No side effects on import: the specs import it too.
 */

import { DEMO_ADMIN } from './demo-credentials.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

/** The iHub server (production mode, serving `client/dist`). */
export const SERVER_PORT = Number(process.env.E2E_IFINDER_SERVER_PORT) || 3601;
/** The public port of the root deployment: a proxy that passes every path on as it is. */
export const PUBLIC_PORT = Number(process.env.E2E_IFINDER_PUBLIC_PORT) || 5601;
/**
 * The public port of the deployment under {@link SUBPATH}: a proxy that
 * answers only under the prefix and 404s everything else, so a request that
 * drops the prefix fails here as it would behind a real reverse proxy (the
 * session cookie has path `/`, so on the root's port it would still succeed).
 */
export const SUBPATH_PORT = Number(process.env.E2E_IFINDER_SUBPATH_PORT) || 5602;
/** The model stub every e2e contents directory points its models at (unused by the specs). */
export const LLM_PORT = Number(process.env.E2E_IFINDER_LLM_PORT) || 8996;
/** The control endpoint of the stand-in, for the specs (see ifinder-e2e-server.mjs). */
export const CONTROL_PORT = Number(process.env.E2E_IFINDER_CONTROL_PORT) || 8997;
export const CONTENTS_DIR = 'contents-e2e-ifinder';

/** The path prefix of the subpath deployment, as a reverse proxy sets it. */
export const SUBPATH = '/ihub';

export const PUBLIC_URL = `http://127.0.0.1:${PUBLIC_PORT}`;
/** The origin of the subpath deployment; its pages live under `${SUBPATH_URL}${SUBPATH}/`. */
export const SUBPATH_URL = `http://127.0.0.1:${SUBPATH_PORT}`;
export const CONTROL_URL = `http://127.0.0.1:${CONTROL_PORT}`;

/**
 * The largest number of items a project may hold on this server
 * (`platform.projects.limits.maxFiles`): low, so a project runs full in a few
 * adds (the quota scenario). Every other scenario adds fewer than this.
 */
export const MAX_FILES = 6;

/** The search profile the browser opens with (the default of the stand-in's configuration). */
export const PROFILE = 'contracts';

/** The query the specs search for: the stand-in answers it with every document of the profile. */
export const QUERY = 'rahmenvertrag';

/** The default local admin of a fresh install. */
export const ADMIN = {
  id: 'user_demo_admin',
  ...DEMO_ADMIN,
  email: 'admin@example.com'
};

/**
 * A regular user (group `users`, which grants every integration, iFinder too).
 * The stand-in signs her in by the e-mail address iHub puts in the token's `sub`.
 */
export const ADA = {
  id: 'user_ifinder_ada',
  username: 'ifinder-ada',
  password: 'ifinder-ada-password-1',
  name: 'Ada iFinder',
  email: 'ada@ifinder-e2e.example'
};

/** A second regular user with the same grant, who may read fewer documents in iFinder. */
export const BOB = {
  id: 'user_ifinder_bob',
  username: 'ifinder-bob',
  password: 'ifinder-bob-password-1',
  name: 'Bob iFinder',
  email: 'bob@ifinder-e2e.example'
};

/**
 * The hits of page 1 of the contract fixture (`tests/fixtures/ifinder-browser/
 * search-page1.json`): the stand-in's index is built from it
 * (`server/tests/helpers/ifinderSearchCorpus.js`), so these are the first
 * twenty documents the browser lists for {@link QUERY}, in this order.
 *
 * @type {Array<{documentId: string, title: string, fileName: string}>}
 */
export const PAGE1 = JSON.parse(
  fs.readFileSync(
    path.join(root, 'tests', 'fixtures', 'ifinder-browser', 'search-page1.json'),
    'utf8'
  )
).items.map(({ documentId, title, fileName }) => ({ documentId, title, fileName }));

/** All documents of the profile for {@link QUERY}, for every reader (contract fixture total). */
export const TOTAL_HITS = 143;

/**
 * The folders the specs browse (slice S8), as the stand-in lists them for
 * Ada without a query (`suiteCorpus()` sets `facetEntries`, so the stand-in
 * answers `getfacetentries`). Each folder counts the documents in it and
 * below it; a level lists its folders most documents first.
 *
 * - `top`: the top level;
 * - `opened`: the two folders the specs open, in order (SharePoint, then
 *   Einkauf inside it), each with the subfolders iFinder answers;
 * - `chosen`: the subfolder the specs choose (the second of Einkauf's, one ↓
 *   from the first), with its path and count;
 * - `leaf`: a folder without subfolders: opening it gets an empty answer;
 * - `query` / `queryHits`: a query inside `chosen` and how many documents match.
 *
 * `server/tests/e2e-ifinder-suite.test.js` checks the counts against the index.
 */
export const FOLDER = Object.freeze({
  top: Object.freeze([
    Object.freeze({ name: 'SharePoint', count: 99 }),
    Object.freeze({ name: 'Fileshare', count: 33 }),
    Object.freeze({ name: 'Exchange', count: 11 })
  ]),
  opened: Object.freeze([
    Object.freeze({
      path: Object.freeze(['SharePoint']),
      count: 99,
      children: Object.freeze([
        Object.freeze({ name: 'Einkauf', count: 61 }),
        Object.freeze({ name: 'Vertrieb', count: 38 })
      ])
    }),
    Object.freeze({
      path: Object.freeze(['SharePoint', 'Einkauf']),
      count: 61,
      children: Object.freeze([
        Object.freeze({ name: 'Archiv', count: 45 }),
        Object.freeze({ name: 'Verträge', count: 9 }),
        Object.freeze({ name: 'Lieferantenbewertung', count: 3 }),
        Object.freeze({ name: 'Planung', count: 3 }),
        Object.freeze({ name: 'Organisation', count: 1 })
      ])
    })
  ]),
  chosen: Object.freeze({ path: Object.freeze(['SharePoint', 'Einkauf', 'Verträge']), count: 9 }),
  leaf: Object.freeze({ path: Object.freeze(['SharePoint', 'Einkauf', 'Organisation']), count: 1 }),
  query: 'hosting',
  queryHits: 3
});

/**
 * The document of page 1 that only Ada and the admin may read: the stand-in
 * leaves it out of Bob's searches, and out of the existence check of a batch
 * he sends.
 */
export const ADA_ONLY = PAGE1[8];
