// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * S4a QA: two bugs the S4a QA found on f89568af7, fixed in the S4a fix round
 * (traceability note "12 S4a test traceability", fixes 2 and 4):
 *
 * 1. `matchesPrefix` compared the first N code points of the text with an
 *    N-code-point prefix. A letter the collation expands (ß = ss) or a
 *    combining mark with no precomposed letter changes the length, so
 *    "Straße" matched "STRASSE" but "Straßenbau" did not. It now tries the
 *    starts of the label from one code point to twice the prefix's length.
 * 2. E4 read iFinder's answer through `iFinderService._normaliseFacets`,
 *    which turns a value-less entry into the text "(unknown)", and offered
 *    it as a selectable value, while E3 (which reads the raw answer) did not.
 *    E4 now asks `getFacetValues` for the strict reading E3 uses.
 */
import crypto from 'node:crypto';

const { createHarness } = await import('./helpers/ifinderTierHarness.js');
const ADA = { id: 'user-ada', name: 'Ada', email: 'ada@example.com', groups: ['authenticated'] };
const h = await createHarness({ users: [ADA] });
const { startBrowserApp, post } = await import('./helpers/ifinderBrowserApp.js');
const { matchesPrefix } = await import('../services/integrations/ifinder/browserFacets.js');
const { startIFinderStandIn } = await import('./golden/surfaces/ifinderStandIn.js');
const { contractCorpus } = await import('./helpers/ifinderSearchCorpus.js');
const { default: router } = await import('../routes/integrations/ifinderBrowser.js');
const { default: errorHandler } = await import('../middleware/errorHandler.js');
const { default: iFinderSearchProfiles } =
  await import('../services/integrations/iFinderSearchProfiles.js');
const { resetFieldCatalog } = await import('../services/integrations/ifinder/profileConfig.js');

const standIn = await startIFinderStandIn({
  resultSet: contractCorpus(),
  publicKey: crypto.createPublicKey(process.env.IFINDER_PRIVATE_KEY)
});
const app = await startBrowserApp({ router, errorHandler, users: { ada: ADA } });

afterAll(async () => {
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
});

describe('S4a QA bug: the prefix match counts code points, not what the collation compares', () => {
  test.each([
    ['Straßenbau', 'strasse'],
    ['Straßenbau', 'strass'],
    ['Strassenbau', 'straß'],
    ['quark', 'q̇']
  ])('Given %p and prefix %p, then they match, as "Straße" matches "STRASSE"', (text, prefix) => {
    expect(matchesPrefix('Straße', 'STRASSE')).toBe(true);
    expect(matchesPrefix(text, prefix)).toBe(true);
  });
});

describe('S4a QA bug: E4 offers "(unknown)" for a value-less entry', () => {
  test('Given iFinder answers a facet value without a value, when the user lists the facet, then it is not offered, as E3 does not offer it', async () => {
    standIn.inject({
      on: 'facets',
      status: 200,
      body: {
        metadata: { took: 1 },
        results: [
          {
            id: 'creators.keyword',
            type: 'TERMS',
            has_more: false,
            values: [{ count: 3 }, { value: 'Grace Hopper', count: 1 }]
          }
        ]
      }
    });
    const res = await post(
      app.url,
      '/facets/creators.keyword/_search',
      {},
      { 'x-test-user': 'ada' }
    );
    expect(res.status).toBe(200);
    expect(res.body.items.map(item => item.value)).toEqual(['Grace Hopper']);
  });
});
