// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The browser's document search (E3) and `ssl.domainWhitelist`: a real TLS
 * handshake against the golden iFinder stand-in served over https with a
 * self-signed certificate. iFinder is reached through `httpFetch`, so its
 * certificate is skipped only for a whitelisted host while
 * `ssl.ignoreInvalidCertificates` is on (CLAUDE.md "Outbound Connections").
 */
import crypto from 'node:crypto';
import { createSelfSignedCertificate, opensslAvailable } from './helpers/selfSignedCertificate.js';

const { createHarness } = await import('./helpers/ifinderTierHarness.js');
const ADA = { id: 'user-ada', name: 'Ada', email: 'ada@example.com', groups: ['authenticated'] };
const h = await createHarness({ users: [ADA] });

const { startBrowserApp, post } = await import('./helpers/ifinderBrowserApp.js');
const { startIFinderStandIn } = await import('./golden/surfaces/ifinderStandIn.js');
const { contractCorpus, CONTRACT_QUERY } = await import('./helpers/ifinderSearchCorpus.js');
const { default: router } = await import('../routes/integrations/ifinderBrowser.js');
const { default: errorHandler } = await import('../middleware/errorHandler.js');
const { default: iFinderSearchProfiles } =
  await import('../services/integrations/iFinderSearchProfiles.js');
const { resetFieldCatalog } = await import('../services/integrations/ifinder/profileConfig.js');

const AS_ADA = { 'x-test-user': 'ada' };

(opensslAvailable ? describe : describe.skip)(
  'E3 and ssl.domainWhitelist: real TLS handshake',
  () => {
    let certificate;
    let standIn;
    let app;

    /** Point the installation at the https stand-in with these ssl settings. */
    function configure(ssl) {
      h.setPlatform({
        iFinder: { baseUrl: standIn.baseUrl, defaultSearchProfile: 'contracts', timeout: 5000 }
      });
      h.platform.ssl = ssl;
      h.configCache.setCacheEntry('config/platform.json', h.platform);
      iFinderSearchProfiles.reset();
      resetFieldCatalog();
    }

    beforeAll(async () => {
      certificate = createSelfSignedCertificate();
      standIn = await startIFinderStandIn({
        resultSet: contractCorpus(),
        publicKey: crypto.createPublicKey(process.env.IFINDER_PRIVATE_KEY),
        tls: { key: certificate.key, cert: certificate.cert }
      });
      app = await startBrowserApp({ router, errorHandler, users: { ada: ADA } });
    });

    afterAll(async () => {
      await app.close();
      await standIn.close();
      await h.close();
      certificate.remove();
    });

    beforeEach(() => standIn.reset());

    test('Given the stand-in serves https, then its URL is https', () => {
      expect(standIn.baseUrl).toMatch(/^https:\/\/127\.0\.0\.1:\d+$/);
    });

    test('Given a whitelisted host with a self-signed certificate, when the user searches, then the search succeeds', async () => {
      configure({ ignoreInvalidCertificates: true, domainWhitelist: ['127.0.0.1'] });
      const res = await post(app.url, '/documents/_search', { q: CONTRACT_QUERY }, AS_ADA);
      expect(res.status).toBe(200);
      expect(res.body.total).toBe(143);
      expect(standIn.requests.some(request => request.path.endsWith('/_search'))).toBe(true);
    });

    test('Given a host that is not whitelisted, when the user searches, then 502 UPSTREAM_ERROR with details.reason tls and no search reached iFinder', async () => {
      configure({ ignoreInvalidCertificates: true, domainWhitelist: ['ifinder.internal'] });
      const res = await post(app.url, '/documents/_search', { q: CONTRACT_QUERY }, AS_ADA);
      expect(res.status).toBe(502);
      expect(res.headers.get('content-type')).toContain('application/problem+json');
      expect(res.body).toMatchObject({ code: 'UPSTREAM_ERROR', details: { reason: 'tls' } });
      // The handshake failed: no request reached the handler.
      expect(standIn.requests).toEqual([]);
    });

    test('Given a whitelisted host while ignoreInvalidCertificates is off, when the user searches, then 502 with reason tls', async () => {
      configure({ ignoreInvalidCertificates: false, domainWhitelist: ['127.0.0.1'] });
      const res = await post(app.url, '/documents/_search', { q: CONTRACT_QUERY }, AS_ADA);
      expect(res.status).toBe(502);
      expect(res.body).toMatchObject({ code: 'UPSTREAM_ERROR', details: { reason: 'tls' } });
    });
  }
);
