// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * S3b QA: `ssl.domainWhitelist` on E3's iFinder calls once the profile list
 * is cached (CLAUDE.md "Outbound Connections").
 *
 * `ifinderBrowser.ssl-whitelist.test.js` refuses a host that is not
 * whitelisted on a cold start, and only for a search. Here the profile list
 * and the field catalog are read once over a whitelisted connection and stay
 * cached; then the host leaves the whitelist, and only the search call or the
 * restore lookup still goes out. Each must fail the handshake (502
 * `UPSTREAM_ERROR`, `reason: tls`, counted as `upstream_error` of its search
 * kind), and no request may reach the stand-in: a connection kept alive from
 * the whitelisted round must not carry it either.
 */
import crypto from 'node:crypto';
// Imported, not global: the runner (`scripts/run-server-tests.js`) tells a jest file by
// `@jest/globals` or a bare `describe(`, and `(… ? describe : describe.skip)(` is neither.
import { describe } from '@jest/globals';
import { createSelfSignedCertificate, opensslAvailable } from './helpers/selfSignedCertificate.js';

const { createHarness } = await import('./helpers/ifinderTierHarness.js');
const ADA = { id: 'user-ada', name: 'Ada', email: 'ada@example.com', groups: ['authenticated'] };
const h = await createHarness({ users: [ADA] });

const { startBrowserApp, post } = await import('./helpers/ifinderBrowserApp.js');
const { startIFinderStandIn } = await import('./golden/surfaces/ifinderStandIn.js');
const { contractCorpus, contractFixture, CONTRACT_QUERY } =
  await import('./helpers/ifinderSearchCorpus.js');
const { default: router } = await import('../routes/integrations/ifinderBrowser.js');
const { default: errorHandler } = await import('../middleware/errorHandler.js');
const { default: iFinderSearchProfiles } =
  await import('../services/integrations/iFinderSearchProfiles.js');
const { resetFieldCatalog } = await import('../services/integrations/ifinder/profileConfig.js');
const { initializeMetrics } = await import('../telemetry/metrics.js');

const AS_ADA = { 'x-test-user': 'ada' };

let recorded;
function fakeMeter() {
  const byName = {};
  const instrument = name => {
    byName[name] = [];
    const push = (value, labels) => byName[name].push([value, labels || {}]);
    return { add: push, record: push };
  };
  initializeMetrics({
    getMeter: () => ({
      createHistogram: instrument,
      createCounter: instrument,
      createUpDownCounter: instrument,
      createObservableGauge: () => ({ addCallback: () => {} })
    })
  });
  return byName;
}

(opensslAvailable ? describe : describe.skip)(
  'S3b QA: the whitelist on the search call itself (real TLS handshake)',
  () => {
    let certificate;
    let standIn;
    let app;

    /** Change the ssl settings only: the cached profile list and field catalog stay. */
    function setSsl(ssl) {
      h.platform.ssl = ssl;
      h.configCache.setCacheEntry('config/platform.json', h.platform);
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

    beforeEach(() => {
      standIn.reset();
      h.setPlatform({
        iFinder: { baseUrl: standIn.baseUrl, defaultSearchProfile: 'contracts', timeout: 5000 }
      });
      iFinderSearchProfiles.reset();
      resetFieldCatalog();
    });

    test.each([
      ['a search', { q: CONTRACT_QUERY }, 'search'],
      ['a restore', { profileId: 'offers', documentIds: ['offers:open-1'] }, 'restore']
    ])(
      'Given the profiles were read from a whitelisted host, when the host leaves the whitelist and the user sends %s, then the iFinder call fails the handshake: 502 UPSTREAM_ERROR with reason tls',
      async (_label, body, kind) => {
        setSsl({ ignoreInvalidCertificates: true, domainWhitelist: ['127.0.0.1'] });
        const warm = await post(app.url, '/documents/_search', body, AS_ADA);
        expect(warm.status).toBe(200);

        setSsl({ ignoreInvalidCertificates: true, domainWhitelist: ['ifinder.internal'] });
        standIn.reset();
        recorded = fakeMeter();
        const res = await post(app.url, '/documents/_search', body, AS_ADA);
        expect(res.status).toBe(502);
        const { type, title, status, code } = res.body;
        const expected = contractFixture('errors/upstream-error.json');
        expect({ type, title, status, code }).toEqual({
          type: expected.type,
          title: expected.title,
          status: expected.status,
          code: expected.code
        });
        expect(res.body.details).toEqual({ reason: 'tls' });
        // Nothing reached the stand-in: neither a profile read nor the search.
        expect(standIn.requests).toEqual([]);
        expect(recorded['ihub.ifinder.browser.requests'].map(([, labels]) => labels)).toEqual([
          {
            'ihub.ifinder.operation': 'search',
            'ihub.ifinder.outcome': 'upstream_error',
            'ihub.ifinder.search_kind': kind
          }
        ]);
      }
    );
  }
);
