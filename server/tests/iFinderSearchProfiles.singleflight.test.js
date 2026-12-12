// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The single-flight read of a user's iFinder search profiles
 * (`services/integrations/iFinderSearchProfiles.js`):
 *
 *  - concurrent callers share one request, which runs with its own deadline
 *    only, never with one caller's signal: the first caller going away does
 *    not fail the second (finding K7);
 *  - a caller whose signal fires stops waiting with an `aborted` (or
 *    `timeout`) `IFinderError`;
 *  - iFinder's 403 is remembered for 60 s (control C12): a user without
 *    `fi_ifinder_allow` costs one request a minute, not one a keystroke.
 *    Other failures are not remembered.
 *
 * Slice S1b of the iFinder project browser.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';

const { privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
process.env.IFINDER_PRIVATE_KEY = privateKey.export({ type: 'pkcs8', format: 'pem' });

const { default: iFinderSearchProfiles, NEGATIVE_CACHE_TTL_MS } =
  await import('../services/integrations/iFinderSearchProfiles.js');
const { IFinderError } = await import('../services/integrations/ifinder/IFinderError.js');

const BASE_URL = 'https://ifinder.example.com';
const user = { id: 'user-ada', name: 'Ada', email: 'ada@example.com' };

function configurationResponse(ids) {
  return new Response(
    JSON.stringify({
      results: [
        {
          sources: ids.map((id, index) => ({
            value: Buffer.from(id).toString('base64'),
            name: id.toUpperCase(),
            default: index === 0
          }))
        }
      ]
    }),
    { status: 200, headers: { 'content-type': 'application/json' } }
  );
}

/** A fetch whose answer the test releases, recording each call and its options. */
function heldFetch() {
  const calls = [];
  let release;
  const answered = new Promise(resolve => (release = resolve));
  const fetch = async (_id, url, options) => {
    calls.push({ url, options });
    await answered;
    return configurationResponse(['searchprofile-standard']);
  };
  return { calls, fetch, release: () => release() };
}

const originalFetch = iFinderSearchProfiles.fetch;
test.afterEach(() => {
  iFinderSearchProfiles.fetch = originalFetch;
  iFinderSearchProfiles.reset();
});

test('Given two callers share one read, when the first caller goes away, then the second still gets the list', async () => {
  iFinderSearchProfiles.reset();
  const held = heldFetch();
  iFinderSearchProfiles.fetch = held.fetch;

  const first = new AbortController();
  const second = new AbortController();
  const firstWait = iFinderSearchProfiles.getUserSearchProfiles({
    user,
    baseUrl: BASE_URL,
    signal: first.signal
  });
  const secondWait = iFinderSearchProfiles.getUserSearchProfiles({
    user,
    baseUrl: BASE_URL,
    signal: second.signal
  });

  first.abort();
  await assert.rejects(firstWait, error => {
    assert.ok(error instanceof IFinderError);
    assert.equal(error.kind, 'aborted');
    return true;
  });

  held.release();
  const profiles = await secondWait;
  assert.equal(profiles[0].id, 'searchprofile-standard');
  assert.equal(held.calls.length, 1, 'one request for both callers');
  // The shared request carries its own deadline, not a caller's signal.
  assert.equal(held.calls[0].options.signal, undefined);
  assert.ok(held.calls[0].options.timeout > 0);
});

test('Given every caller goes away, when the shared read settles later, then its list is cached for the next caller', async () => {
  iFinderSearchProfiles.reset();
  const held = heldFetch();
  iFinderSearchProfiles.fetch = held.fetch;

  const only = new AbortController();
  const wait = iFinderSearchProfiles.getUserSearchProfiles({
    user,
    baseUrl: BASE_URL,
    signal: only.signal
  });
  only.abort();
  await assert.rejects(wait);

  held.release();
  // Let the shared request settle.
  await new Promise(resolve => setImmediate(resolve));
  await new Promise(resolve => setImmediate(resolve));
  const profiles = await iFinderSearchProfiles.getUserSearchProfiles({ user, baseUrl: BASE_URL });
  assert.equal(profiles[0].id, 'searchprofile-standard');
  assert.equal(held.calls.length, 1);
});

test('Given a caller whose deadline passes, then it stops waiting with a timeout', async () => {
  iFinderSearchProfiles.reset();
  const held = heldFetch();
  iFinderSearchProfiles.fetch = held.fetch;
  await assert.rejects(
    iFinderSearchProfiles.getUserSearchProfiles({
      user,
      baseUrl: BASE_URL,
      signal: AbortSignal.timeout(20)
    }),
    error => error instanceof IFinderError && error.kind === 'timeout'
  );
  held.release();
});

test('Given iFinder refuses the profile read with 403, when it is asked again within 60 s, then iFinder is asked once', async () => {
  iFinderSearchProfiles.reset();
  let reads = 0;
  iFinderSearchProfiles.fetch = async () => {
    reads += 1;
    return new Response('Forbidden', { status: 403 });
  };

  for (let turn = 0; turn < 3; turn += 1) {
    await assert.rejects(
      iFinderSearchProfiles.getUserSearchProfiles({ user, baseUrl: BASE_URL }),
      error => error instanceof IFinderError && error.status === 403
    );
  }
  assert.equal(reads, 1);
  assert.equal(NEGATIVE_CACHE_TTL_MS, 60000);
});

test('Given a remembered 403 older than 60 s, then iFinder is asked again', async t => {
  iFinderSearchProfiles.reset();
  let reads = 0;
  iFinderSearchProfiles.fetch = async () => {
    reads += 1;
    return new Response('Forbidden', { status: 403 });
  };
  const start = Date.now();
  t.mock.method(Date, 'now', () => start);
  await assert.rejects(iFinderSearchProfiles.getUserSearchProfiles({ user, baseUrl: BASE_URL }));
  Date.now.mock.mockImplementation(() => start + NEGATIVE_CACHE_TTL_MS + 1);
  await assert.rejects(iFinderSearchProfiles.getUserSearchProfiles({ user, baseUrl: BASE_URL }));
  assert.equal(reads, 2);
});

test('Given iFinder answers 500 or cannot be reached, then the failure is not remembered', async () => {
  iFinderSearchProfiles.reset();
  let reads = 0;
  iFinderSearchProfiles.fetch = async () => {
    reads += 1;
    if (reads === 1) return new Response('Broken', { status: 500 });
    if (reads === 2)
      throw Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' });
    return configurationResponse(['searchprofile-hr']);
  };
  await assert.rejects(
    iFinderSearchProfiles.getUserSearchProfiles({ user, baseUrl: BASE_URL }),
    error => error.status === 500
  );
  await assert.rejects(
    iFinderSearchProfiles.getUserSearchProfiles({ user, baseUrl: BASE_URL }),
    error => error.kind === 'network'
  );
  const profiles = await iFinderSearchProfiles.getUserSearchProfiles({ user, baseUrl: BASE_URL });
  assert.equal(profiles[0].id, 'searchprofile-hr');
  assert.equal(reads, 3);
});
