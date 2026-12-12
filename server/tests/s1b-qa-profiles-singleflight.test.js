// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Independent QA of the single-flight profile lookup and its negative cache
 * (`server/services/integrations/iFinderSearchProfiles.js`, finding K7,
 * control C12 of slice S1b).
 *
 * What these tests add to `iFinderSearchProfiles.singleflight.test.js`:
 *
 *  - a caller whose own deadline runs out (not an abort) does not fail the
 *    other callers of the shared read;
 *  - a caller that arrives with an already aborted signal does not cancel the
 *    read others wait for;
 *  - the 403 negative cache is per user, per iFinder base URL and per
 *    application: one user's refusal never answers another user;
 *  - only iFinder's 403 is remembered: 401, 404, 429, 503, a network failure,
 *    an unreadable body and a token exchange failure are asked again;
 *  - `reset()` (a config reload) during a read: the read that started before
 *    the reset neither breaks the single flight of the next read nor writes
 *    its stale answer into the cache after the reset.
 *
 * How to run (from the repository root, Node 24):
 * `node --test server/tests/s1b-qa-profiles-singleflight.test.js`
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';

const { privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
process.env.IFINDER_PRIVATE_KEY = privateKey.export({ type: 'pkcs8', format: 'pem' });

const { default: profiles, NEGATIVE_CACHE_TTL_MS } =
  await import('../services/integrations/iFinderSearchProfiles.js');
const { IFinderError } = await import('../services/integrations/ifinder/IFinderError.js');
const { default: iFinderTokenProvider } =
  await import('../services/integrations/iFinderTokenProvider.js');

const BASE_URL = 'https://ifinder.example.com';
const OTHER_BASE_URL = 'https://ifinder-2.example.com';
const ADA = { id: 'user-ada', name: 'Ada', email: 'ada@example.com' };
const BOB = { id: 'user-bob', name: 'Bob', email: 'bob@example.com' };

/** A `getconfiguration` answer listing the given profile ids. */
function listing(ids) {
  return new Response(
    JSON.stringify({
      results: [
        {
          sources: ids.map((id, index) => ({
            value: Buffer.from(id).toString('base64'),
            name: id,
            default: index === 0
          }))
        }
      ]
    }),
    { status: 200, headers: { 'content-type': 'application/json' } }
  );
}

/** An answer with a status and a body holding text the caller must not see. */
function refusal(status) {
  return new Response(JSON.stringify({ message: 'nope' }), {
    status,
    headers: { 'content-type': 'application/json' }
  });
}

/**
 * A fetch whose answers the test hands out one by one: `calls` records each
 * call; `answer(i, response)` settles the i-th call; an answer may be a
 * Response, or an Error to reject with.
 */
function scriptedFetch() {
  const calls = [];
  const fetch = (_bucket, url, options) =>
    new Promise((resolve, reject) => {
      calls.push({
        url,
        options,
        settle: value => (value instanceof Error ? reject(value) : resolve(value))
      });
    });
  const answer = (index, value) => calls[index].settle(value);
  return { calls, fetch, answer };
}

/** A fetch that always answers with `make()`, counting the calls. */
function countingFetch(make) {
  const state = { count: 0 };
  state.fetch = async () => {
    state.count += 1;
    const value = make();
    if (value instanceof Error) throw value;
    return value;
  };
  return state;
}

/** Wait until `check()` holds (polling), or fail. */
async function until(check, ms = 2000) {
  const deadline = Date.now() + ms;
  while (!check()) {
    if (Date.now() > deadline) throw new Error('condition not reached in time');
    await new Promise(resolve => setTimeout(resolve, 5));
  }
}

const originalFetch = profiles.fetch;
const originalNow = Date.now;
const originalHeader = iFinderTokenProvider.getAuthorizationHeader;

test.beforeEach(() => {
  profiles.reset();
});

test.afterEach(() => {
  profiles.fetch = originalFetch;
  Date.now = originalNow;
  iFinderTokenProvider.getAuthorizationHeader = originalHeader;
  profiles.reset();
});

test.describe('Given callers share one profile read, then one caller leaving never fails another', () => {
  test("Given two callers share a read, when the first caller's own deadline runs out, then the first gets a timeout and the second still gets the list", async () => {
    const scripted = scriptedFetch();
    profiles.fetch = scripted.fetch;

    const hurried = profiles.getUserSearchProfiles({
      user: ADA,
      baseUrl: BASE_URL,
      signal: AbortSignal.timeout(20)
    });
    // Checked from the start: on a loaded machine the 20 ms run out before the
    // shared request is made, and a rejection nobody handles yet fails the run.
    const hurriedTimesOut = assert.rejects(
      hurried,
      error => error instanceof IFinderError && error.kind === 'timeout'
    );
    const patient = profiles.getUserSearchProfiles({ user: ADA, baseUrl: BASE_URL });
    await until(() => scripted.calls.length === 1);

    await hurriedTimesOut;
    scripted.answer(0, listing(['standard']));
    const list = await patient;
    assert.deepEqual(
      list.map(profile => profile.id),
      ['standard']
    );
    assert.equal(scripted.calls.length, 1);
  });

  test('Given a caller that arrives with an aborted signal, when a second caller joins the read, then the second still gets the list from the one shared request', async () => {
    const scripted = scriptedFetch();
    profiles.fetch = scripted.fetch;
    const gone = new AbortController();
    gone.abort();

    const leaving = profiles.getUserSearchProfiles({
      user: ADA,
      baseUrl: BASE_URL,
      signal: gone.signal
    });
    await assert.rejects(
      leaving,
      error => error instanceof IFinderError && error.kind === 'aborted'
    );

    const staying = profiles.getUserSearchProfiles({ user: ADA, baseUrl: BASE_URL });
    await until(() => scripted.calls.length >= 1);
    scripted.answer(0, listing(['standard', 'contracts']));
    const list = await staying;
    assert.deepEqual(
      list.map(profile => profile.id),
      ['standard', 'contracts']
    );
    assert.equal(scripted.calls.length, 1);
  });

  test('Given the shared request carries no caller signal, when callers with signals wait, then the outbound fetch never gets one of their signals', async () => {
    const scripted = scriptedFetch();
    profiles.fetch = scripted.fetch;
    const caller = new AbortController();

    const waiting = profiles.getUserSearchProfiles({
      user: ADA,
      baseUrl: BASE_URL,
      signal: caller.signal
    });
    await until(() => scripted.calls.length === 1);
    assert.notEqual(scripted.calls[0].options.signal, caller.signal);
    assert.equal(typeof scripted.calls[0].options.timeout, 'number');
    caller.abort();
    await assert.rejects(waiting);
    scripted.answer(0, listing(['standard']));
  });

  test("Given one user's read is in flight, when another user asks, then the other user gets a request of their own", async () => {
    const scripted = scriptedFetch();
    profiles.fetch = scripted.fetch;

    const ada = profiles.getUserSearchProfiles({ user: ADA, baseUrl: BASE_URL });
    const bob = profiles.getUserSearchProfiles({ user: BOB, baseUrl: BASE_URL });
    await until(() => scripted.calls.length === 2);
    scripted.answer(0, listing(['ada-only']));
    scripted.answer(1, listing(['bob-only']));
    assert.deepEqual(
      (await ada).map(profile => profile.id),
      ['ada-only']
    );
    assert.deepEqual(
      (await bob).map(profile => profile.id),
      ['bob-only']
    );
  });
});

test.describe('Given iFinder refuses a user (403), then the refusal is remembered for that user only', () => {
  test('Given Ada is refused, when Bob asks within the minute, then Bob is asked for and gets his list', async () => {
    const answers = { [ADA.email]: () => refusal(403), [BOB.email]: () => listing(['standard']) };
    let calls = 0;
    profiles.fetch = async (_bucket, _url, options) => {
      calls += 1;
      const token = String(options.headers.Authorization);
      // The token names the user by e-mail (jwtSubjectField); decode its payload.
      const payload = JSON.parse(
        Buffer.from(token.replace(/^Bearer\s+/, '').split('.')[1], 'base64url').toString()
      );
      const subject = Object.values(payload).find(value => answers[value]);
      return answers[subject]();
    };

    await assert.rejects(
      profiles.getUserSearchProfiles({ user: ADA, baseUrl: BASE_URL }),
      error => error.status === 403
    );
    const bobs = await profiles.getUserSearchProfiles({ user: BOB, baseUrl: BASE_URL });
    assert.deepEqual(
      bobs.map(profile => profile.id),
      ['standard']
    );
    assert.equal(calls, 2);
  });

  test('Given Ada is refused by one iFinder, when she asks another iFinder or another application, then that one is asked', async () => {
    const counting = countingFetch(() => refusal(403));
    profiles.fetch = counting.fetch;

    await assert.rejects(profiles.getUserSearchProfiles({ user: ADA, baseUrl: BASE_URL }));
    await assert.rejects(profiles.getUserSearchProfiles({ user: ADA, baseUrl: OTHER_BASE_URL }));
    await assert.rejects(
      profiles.getUserSearchProfiles({ user: ADA, baseUrl: BASE_URL, application: 'other-app' })
    );
    assert.equal(counting.count, 3);
  });

  test('Given Ada is refused, when she asks again within 60 s, then iFinder is not asked and she gets the same 403', async () => {
    const counting = countingFetch(() => refusal(403));
    profiles.fetch = counting.fetch;
    const start = originalNow();
    Date.now = () => start;

    const first = await profiles
      .getUserSearchProfiles({ user: ADA, baseUrl: BASE_URL })
      .catch(error => error);
    Date.now = () => start + NEGATIVE_CACHE_TTL_MS - 1;
    const second = await profiles
      .getUserSearchProfiles({ user: ADA, baseUrl: BASE_URL })
      .catch(error => error);
    assert.equal(counting.count, 1);
    assert.equal(second.status, 403);
    assert.equal(second.kind, 'http');
    assert.equal(first, second);

    Date.now = () => start + NEGATIVE_CACHE_TTL_MS + 1;
    await profiles.getUserSearchProfiles({ user: ADA, baseUrl: BASE_URL }).catch(() => {});
    assert.equal(counting.count, 2);
  });

  test('Given Ada is refused and then granted, when the minute has passed, then her list is read and cached', async () => {
    let refused = true;
    const counting = countingFetch(() => (refused ? refusal(403) : listing(['standard'])));
    profiles.fetch = counting.fetch;
    const start = originalNow();
    Date.now = () => start;
    await profiles.getUserSearchProfiles({ user: ADA, baseUrl: BASE_URL }).catch(() => {});

    refused = false;
    Date.now = () => start + NEGATIVE_CACHE_TTL_MS + 1;
    const list = await profiles.getUserSearchProfiles({ user: ADA, baseUrl: BASE_URL });
    assert.deepEqual(
      list.map(profile => profile.id),
      ['standard']
    );
    await profiles.getUserSearchProfiles({ user: ADA, baseUrl: BASE_URL });
    assert.equal(counting.count, 2);
  });
});

test.describe("Given a failure other than iFinder's 403, then it is not remembered", () => {
  const failures = [
    ['an upstream 401', () => refusal(401)],
    ['an upstream 404', () => refusal(404)],
    ['an upstream 429', () => refusal(429)],
    ['an upstream 500', () => refusal(500)],
    ['an upstream 503', () => refusal(503)],
    [
      'a refused connection',
      () => Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' })
    ],
    [
      'a 200 without a sources block',
      () =>
        new Response(JSON.stringify({ results: [] }), {
          status: 200,
          headers: { 'content-type': 'application/json' }
        })
    ],
    [
      'a 200 that is not JSON',
      () => new Response('<html>', { status: 200, headers: { 'content-type': 'text/html' } })
    ]
  ];

  for (const [label, make] of failures) {
    test(`Given ${label}, when the user asks again at once, then iFinder is asked again`, async () => {
      const counting = countingFetch(make);
      profiles.fetch = counting.fetch;
      await assert.rejects(profiles.getUserSearchProfiles({ user: ADA, baseUrl: BASE_URL }));
      await assert.rejects(profiles.getUserSearchProfiles({ user: ADA, baseUrl: BASE_URL }));
      assert.equal(counting.count, 2);
    });
  }

  test('Given the token exchange fails with a status 403, when the user asks again, then it is tried again (a fixed sign-in works at once)', async () => {
    let exchanges = 0;
    iFinderTokenProvider.getAuthorizationHeader = async () => {
      exchanges += 1;
      throw Object.assign(new Error('token exchange refused'), {
        status: 403,
        code: 'ifinder_reauthorization_required'
      });
    };
    profiles.fetch = async () => listing(['standard']);
    await assert.rejects(profiles.getUserSearchProfiles({ user: ADA, baseUrl: BASE_URL }));
    await assert.rejects(profiles.getUserSearchProfiles({ user: ADA, baseUrl: BASE_URL }));
    assert.equal(exchanges, 2);
  });

  test('Given an anonymous caller, when profiles are asked for, then nothing is fetched and nothing is remembered', async () => {
    const counting = countingFetch(() => listing(['standard']));
    profiles.fetch = counting.fetch;
    await assert.rejects(
      profiles.getUserSearchProfiles({ user: { id: 'anonymous' }, baseUrl: BASE_URL })
    );
    assert.equal(counting.count, 0);
    assert.equal(profiles.failures.size, 0);
  });
});

test.describe('a read that started before reset() does not write after it', () => {
  // `reset()` clears `inFlight`, `cache` and `failures` (a config reload).
  // The read that was in flight keeps running; its `.finally` deletes
  // `inFlight[key]` unconditionally (the entry of the read started after
  // the reset), and its `.then` / `.catch` write its pre-reset answer into
  // `cache` / `failures` after the reset.
  test('Given a read in flight that fails after reset(), when a third caller asks while the read started after the reset is still running, then the third caller joins it instead of starting a third request', async () => {
    const scripted = scriptedFetch();
    profiles.fetch = scripted.fetch;

    const before = profiles.getUserSearchProfiles({ user: ADA, baseUrl: BASE_URL });
    await until(() => scripted.calls.length === 1);
    profiles.reset();
    const after = profiles.getUserSearchProfiles({ user: ADA, baseUrl: BASE_URL });
    await until(() => scripted.calls.length === 2);

    // The old read fails with a 500, which is not cached: only its
    // `.finally` (the in-flight bookkeeping) runs.
    scripted.answer(0, refusal(500));
    await assert.rejects(before);
    const joining = profiles.getUserSearchProfiles({ user: ADA, baseUrl: BASE_URL });
    // Give a third request the chance to start.
    await new Promise(resolve => setTimeout(resolve, 30));
    const requests = scripted.calls.length;
    for (let index = 1; index < scripted.calls.length; index += 1) {
      scripted.answer(index, listing(['new']));
    }
    await after;
    await joining;
    assert.equal(requests, 2, 'the read after the reset is no longer shared');
  });

  test('Given a read in flight, when reset() runs and the old read answers after the new one, then the cache holds the answer read after the reset', async () => {
    const scripted = scriptedFetch();
    profiles.fetch = scripted.fetch;

    const before = profiles.getUserSearchProfiles({ user: ADA, baseUrl: BASE_URL });
    await until(() => scripted.calls.length === 1);
    profiles.reset();
    const after = profiles.getUserSearchProfiles({ user: ADA, baseUrl: BASE_URL });
    await until(() => scripted.calls.length === 2);

    scripted.answer(1, listing(['after-reset']));
    await after;
    scripted.answer(0, listing(['before-reset']));
    await before;

    const cached = await profiles.getUserSearchProfiles({ user: ADA, baseUrl: BASE_URL });
    assert.equal(scripted.calls.length, 2);
    assert.deepEqual(
      cached.map(profile => profile.id),
      ['after-reset']
    );
  });

  test('Given a read in flight that iFinder refuses, when reset() runs before the refusal arrives, then the refusal is not remembered after the reset', async () => {
    const scripted = scriptedFetch();
    profiles.fetch = scripted.fetch;

    const before = profiles.getUserSearchProfiles({ user: ADA, baseUrl: BASE_URL });
    await until(() => scripted.calls.length === 1);
    profiles.reset();
    scripted.answer(0, refusal(403));
    await assert.rejects(before);

    const counting = countingFetch(() => listing(['standard']));
    profiles.fetch = counting.fetch;
    const list = await profiles.getUserSearchProfiles({ user: ADA, baseUrl: BASE_URL });
    assert.deepEqual(
      list.map(profile => profile.id),
      ['standard']
    );
    assert.equal(counting.count, 1);
  });
});
