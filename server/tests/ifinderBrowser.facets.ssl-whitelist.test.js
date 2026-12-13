// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The values of one facet of the browser (E4, slice S4a), the children of a
 * folder (E4 for the folder facet, slice S4b) and `ssl.domainWhitelist`: a
 * real TLS handshake against the golden iFinder stand-in served over https
 * with a self-signed certificate. The facet call goes through
 * `iFinderService.getFacetValues` and `httpFetch`, the folder call
 * (`getfacetentries`) through `iFinderFacetEntries.js`, `throttledFetch` and
 * `httpFetch`, so iFinder's certificate is skipped only for a whitelisted
 * host while `ssl.ignoreInvalidCertificates` is on (CLAUDE.md "Outbound
 * Connections").
 */
import crypto from 'node:crypto';
import { createSelfSignedCertificate, opensslAvailable } from './helpers/selfSignedCertificate.js';

const { createHarness } = await import('./helpers/ifinderTierHarness.js');
const ADA = { id: 'user-ada', name: 'Ada', email: 'ada@example.com', groups: ['authenticated'] };
// The harness opens a mock server, storage and a scratch directory. Jest runs no
// teardown of a skipped suite, so start it only when the handshake specs run.
const h = opensslAvailable ? await createHarness({ users: [ADA] }) : null;

const { startBrowserApp, post } = await import('./helpers/ifinderBrowserApp.js');
const { startIFinderStandIn } = await import('./golden/surfaces/ifinderStandIn.js');
const { contractCorpus, contractFixture, CONTRACT_QUERY } =
  await import('./helpers/ifinderSearchCorpus.js');
const { default: router } = await import('../routes/integrations/ifinderBrowser.js');
const { default: errorHandler } = await import('../middleware/errorHandler.js');
const { default: iFinderSearchProfiles } =
  await import('../services/integrations/iFinderSearchProfiles.js');
const { default: iFinderService } = await import('../services/integrations/iFinderService.js');
const { resetFieldCatalog } = await import('../services/integrations/ifinder/profileConfig.js');
const { folderCorpus, facetEntriesFixture } = await import('./helpers/ifinderFolderCorpus.js');
const { isTreeAvailable } = await import('../services/integrations/iFinderFacetEntries.js');

const AS_ADA = { 'x-test-user': 'ada' };
const FACET_VALUES = '/facets/application.keyword/_search';
const FOLDER_CHILDREN = '/facets/navigationTree/_search';

(opensslAvailable ? describe : describe.skip)(
  'E4 and ssl.domainWhitelist: real TLS handshake',
  () => {
    let certificate;
    let standIn;
    let app;

    /** Set the ssl settings of the installation, keeping what iHub has read of iFinder. */
    function setSsl(ssl) {
      h.platform.ssl = ssl;
      h.configCache.setCacheEntry('config/platform.json', h.platform);
    }

    /** Point the installation at the https stand-in with these ssl settings, from scratch. */
    function configure(ssl) {
      h.setPlatform({
        iFinder: { baseUrl: standIn.baseUrl, defaultSearchProfile: 'contracts', timeout: 5000 }
      });
      setSsl(ssl);
      iFinderSearchProfiles.reset();
      resetFieldCatalog();
    }

    const facetCalls = () => standIn.requests.filter(request => request.path.includes('/facets/'));

    beforeAll(async () => {
      certificate = createSelfSignedCertificate();
      standIn = await startIFinderStandIn({
        resultSet: contractCorpus(),
        publicKey: crypto.createPublicKey(process.env.IFINDER_PRIVATE_KEY),
        tls: { key: certificate.key, cert: certificate.cert }
      });
      app = await startBrowserApp({ router, errorHandler, users: { ada: ADA } });
    });

    // Jest runs afterAll even when beforeAll failed half-way: release only what
    // was acquired, and go on past a failed step so it leaves nothing else open.
    afterAll(async () => {
      const errors = [];
      const attempt = async cleanup => {
        try {
          await cleanup();
        } catch (error) {
          errors.push(error);
        }
      };
      if (app) await attempt(() => app.close());
      if (standIn) await attempt(() => standIn.close());
      await attempt(() => h.close());
      if (certificate) await attempt(() => certificate.remove());
      if (errors.length > 0) throw errors[0];
    });

    beforeEach(() => {
      standIn.reset();
      standIn.useResultSet(contractCorpus());
    });

    const folderCalls = () =>
      standIn.requests.filter(request => request.query.action === 'getfacetentries');

    test('Given a whitelisted host with a self-signed certificate, when the user lists the top folders, then they are answered', async () => {
      standIn.useResultSet(folderCorpus());
      configure({ ignoreInvalidCertificates: true, domainWhitelist: ['127.0.0.1'] });
      const res = await post(app.url, FOLDER_CHILDREN, { node: [] }, AS_ADA);
      expect(res.status).toBe(200);
      expect(res.body.items.map(child => [child.value, child.count])).toEqual(
        facetEntriesFixture('root.json').results[0].facets.map(({ term, count }) => [
          term,
          Number(count)
        ])
      );
      expect(folderCalls()).toHaveLength(1);
    });

    test('Given the profiles already read, when the host stops being whitelisted, then the folder call itself fails the handshake with 502 reason tls, and the folder view stays offered', async () => {
      standIn.useResultSet(folderCorpus());
      configure({ ignoreInvalidCertificates: true, domainWhitelist: ['127.0.0.1'] });
      expect((await post(app.url, FOLDER_CHILDREN, { node: [] }, AS_ADA)).status).toBe(200);
      standIn.reset();
      setSsl({ ignoreInvalidCertificates: true, domainWhitelist: ['ifinder.internal'] });

      const res = await post(app.url, FOLDER_CHILDREN, { node: ['Wiki'] }, AS_ADA);
      expect(res.status).toBe(502);
      expect(res.headers.get('content-type')).toContain('application/problem+json');
      expect(res.body).toMatchObject({ code: 'UPSTREAM_ERROR', details: { reason: 'tls' } });
      // The handshake failed: no request reached the handler.
      expect(standIn.requests).toEqual([]);
      // A TLS failure says nothing about whether iFinder offers the folder call.
      expect(isTreeAvailable(standIn.baseUrl)).toBe(true);
    });

    test('Given a whitelisted host with a self-signed certificate, when the user lists a facet, then the values are answered', async () => {
      configure({ ignoreInvalidCertificates: true, domainWhitelist: ['127.0.0.1'] });
      const res = await post(app.url, FACET_VALUES, { q: CONTRACT_QUERY }, AS_ADA);
      expect(res.status).toBe(200);
      expect(res.body).toEqual(contractFixture('facet-values.json'));
      expect(facetCalls()).toHaveLength(1);
    });

    test('Given a host that is not whitelisted, when the user lists a facet, then 502 UPSTREAM_ERROR with details.reason tls and no request reached iFinder', async () => {
      configure({ ignoreInvalidCertificates: true, domainWhitelist: ['ifinder.internal'] });
      const res = await post(app.url, FACET_VALUES, { q: CONTRACT_QUERY }, AS_ADA);
      expect(res.status).toBe(502);
      expect(res.headers.get('content-type')).toContain('application/problem+json');
      expect(res.body).toMatchObject({ code: 'UPSTREAM_ERROR', details: { reason: 'tls' } });
      // The handshake failed: no request reached the handler.
      expect(standIn.requests).toEqual([]);
    });

    test('Given the profiles already read, when the host stops being whitelisted, then the facet call itself fails the handshake with 502 reason tls', async () => {
      configure({ ignoreInvalidCertificates: true, domainWhitelist: ['127.0.0.1'] });
      expect((await post(app.url, FACET_VALUES, { q: CONTRACT_QUERY }, AS_ADA)).status).toBe(200);
      standIn.reset();
      setSsl({ ignoreInvalidCertificates: true, domainWhitelist: ['ifinder.internal'] });

      // Count what the second request asks iFinder for: the profile list and
      // the configuration come from one fetch (`iFinderSearchProfiles.fetch`),
      // the field catalog from `getFields`, the values from `getFacetValues`.
      const originalFetch = iFinderSearchProfiles.fetch;
      const originalGetFields = iFinderService.getFields;
      const originalGetFacetValues = iFinderService.getFacetValues;
      const asked = { configuration: 0, fields: 0, facetValues: 0 };
      iFinderSearchProfiles.fetch = (...args) => {
        asked.configuration += 1;
        return originalFetch(...args);
      };
      iFinderService.getFields = function (...args) {
        asked.fields += 1;
        return originalGetFields.apply(this, args);
      };
      iFinderService.getFacetValues = function (...args) {
        asked.facetValues += 1;
        return originalGetFacetValues.apply(this, args);
      };
      let res;
      try {
        res = await post(app.url, FACET_VALUES, { q: CONTRACT_QUERY }, AS_ADA);
      } finally {
        iFinderSearchProfiles.fetch = originalFetch;
        iFinderService.getFields = originalGetFields;
        iFinderService.getFacetValues = originalGetFacetValues;
      }
      expect(res.status).toBe(502);
      expect(res.body).toMatchObject({ code: 'UPSTREAM_ERROR', details: { reason: 'tls' } });
      expect(facetCalls()).toEqual([]);
      // The profile list and the configuration were served from the cache: the
      // facet call is the one request made, and the one that failed the handshake.
      expect(asked).toEqual({ configuration: 0, fields: 0, facetValues: 1 });
    });

    test('Given a whitelisted host while ignoreInvalidCertificates is off, when the user lists a facet, then 502 with reason tls', async () => {
      configure({ ignoreInvalidCertificates: false, domainWhitelist: ['127.0.0.1'] });
      const res = await post(app.url, FACET_VALUES, { q: CONTRACT_QUERY }, AS_ADA);
      expect(res.status).toBe(502);
      expect(res.body).toMatchObject({ code: 'UPSTREAM_ERROR', details: { reason: 'tls' } });
    });
  }
);
