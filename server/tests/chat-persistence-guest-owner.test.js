// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The guest identity an anonymous visitor owns its stored chats through
 * (`services/chat/chatOwner.js`, #2947): minted once per browser, only on API
 * requests, carried as an HttpOnly cookie, stored only as a hash, and never
 * serialized with the user object.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  GUEST_COOKIE,
  GUEST_COOKIE_EMBED,
  attachGuestIdentity,
  guestIdFromCookieHeader,
  guestIdOf,
  guestOwnerId,
  parseGuestId,
  resolveChatOwner,
  setGuestId
} from '../services/chat/chatOwner.js';

const anonymous = () => ({ id: 'anonymous', name: 'Anonymous', groups: ['anonymous'] });
const SECRET = 'c'.repeat(64);

function makeRes() {
  const cookies = [];
  return { cookies, cookie: (name, value, options) => cookies.push({ name, value, options }) };
}

function makeReq({ url = '/api/apps/chat/chat/chat-1', cookies = {}, user = anonymous() } = {}) {
  return { originalUrl: url, cookies, user, get: () => undefined, protocol: 'http' };
}

describe('guest identity', () => {
  it('accepts only a 64-hex secret', () => {
    assert.equal(parseGuestId(SECRET), SECRET);
    for (const bad of ['', 'short', 'g'.repeat(64), `${SECRET}0`, null, 42]) {
      assert.equal(parseGuestId(bad), null);
    }
  });

  it('reads the secret out of a raw Cookie header', () => {
    assert.equal(guestIdFromCookieHeader(`authToken=x; ${GUEST_COOKIE}=${SECRET}; a=b`), SECRET);
    assert.equal(guestIdFromCookieHeader('authToken=x'), null);
    assert.equal(guestIdFromCookieHeader(undefined), null);
  });

  it('mints a cookie for an anonymous API request that has none', () => {
    const req = makeReq();
    const res = makeRes();
    const minted = attachGuestIdentity(req, res);
    assert.ok(parseGuestId(minted));
    assert.equal(res.cookies.length, 1);
    assert.equal(res.cookies[0].name, GUEST_COOKIE);
    assert.equal(res.cookies[0].value, minted);
    assert.equal(res.cookies[0].options.httpOnly, true);
    assert.equal(guestIdOf(req.user), minted);
  });

  it('reuses the cookie it was sent, and sets none', () => {
    const req = makeReq({ cookies: { [GUEST_COOKIE]: SECRET } });
    const res = makeRes();
    assert.equal(attachGuestIdentity(req, res), SECRET);
    assert.equal(res.cookies.length, 0);
  });

  it('sets nothing outside the API and nothing for a signed-in user', () => {
    const page = makeRes();
    assert.equal(attachGuestIdentity(makeReq({ url: '/apps/chat' }), page), null);
    assert.equal(page.cookies.length, 0);
    // Only the path counts, not a query string that happens to name the API.
    assert.equal(attachGuestIdentity(makeReq({ url: '/apps/chat?next=/api/x' }), page), null);
    assert.equal(page.cookies.length, 0);

    const signedIn = makeRes();
    assert.equal(attachGuestIdentity(makeReq({ user: { id: 'user-1' } }), signedIn), null);
    assert.equal(signedIn.cookies.length, 0);
  });

  it('reads the twin of a framed iHub off a raw header only for the iHub page', () => {
    const header = `authToken=x; ${GUEST_COOKIE_EMBED}=${SECRET}`;
    assert.equal(guestIdFromCookieHeader(header), null);
    assert.equal(guestIdFromCookieHeader(header, { sameOrigin: true }), SECRET);
    // The Lax cookie wins where both arrive.
    const other = 'd'.repeat(64);
    assert.equal(
      guestIdFromCookieHeader(`${GUEST_COOKIE_EMBED}=${other}; ${GUEST_COOKIE}=${SECRET}`, {
        sameOrigin: true
      }),
      SECRET
    );
  });

  it('never rides along when the user object is serialized', () => {
    const user = anonymous();
    setGuestId(user, SECRET);
    assert.ok(!JSON.stringify(user).includes(SECRET));
    assert.ok(!JSON.stringify({ ...user }).includes(SECRET));
  });

  it('owns chats under a hash of the secret, and nothing without one', async () => {
    const user = anonymous();
    assert.equal(await resolveChatOwner(user), null);
    setGuestId(user, SECRET);
    const owner = await resolveChatOwner(user, { mode: 'pseudonymized' });
    assert.equal(owner.id, guestOwnerId(SECRET));
    assert.equal(owner.guest, true);
    assert.ok(!owner.id.includes(SECRET));
  });

  it('a signed-in user owns chats under its run principal', async () => {
    const owner = await resolveChatOwner({ id: 'user-1' }, { mode: 'default' });
    assert.deepEqual(owner, { id: 'user-1', mode: 'default', guest: false });
  });
});

describe('guest identity in a frame of another site', () => {
  /** A request as the browser sends it: headers, method, protocol. */
  function framedReq({ cookies = {}, headers = {}, method = 'POST' } = {}) {
    const lower = Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]));
    return {
      originalUrl: '/api/apps/chat/chat/chat-1',
      method,
      cookies,
      user: anonymous(),
      protocol: 'http',
      host: 'ihub.example.com',
      get: name => lower[name.toLowerCase()]
    };
  }

  function framedRes() {
    const res = makeRes();
    res.headers = [];
    res.append = (name, value) => res.headers.push({ name, value });
    return res;
  }

  const HTTPS_SAME_ORIGIN = { 'X-Forwarded-Proto': 'https', 'Sec-Fetch-Site': 'same-origin' };

  it('behind HTTPS, a new guest also gets a partitioned twin with the same secret', () => {
    const req = framedReq({ headers: HTTPS_SAME_ORIGIN });
    const res = framedRes();
    const minted = attachGuestIdentity(req, res);
    assert.equal(res.cookies[0].value, minted);
    assert.equal(res.headers.length, 1);
    assert.equal(res.headers[0].name, 'Set-Cookie');
    assert.equal(
      res.headers[0].value,
      `${GUEST_COOKIE_EMBED}=${minted}; Max-Age=2592000; Path=/; HttpOnly; Secure; SameSite=None; Partitioned`
    );
  });

  it('sets no twin behind plain HTTP, or for a request another site made', () => {
    const http = framedRes();
    attachGuestIdentity(framedReq({ headers: { 'Sec-Fetch-Site': 'same-origin' } }), http);
    assert.equal(http.headers.length, 0);

    const crossSite = framedRes();
    attachGuestIdentity(
      framedReq({ headers: { 'X-Forwarded-Proto': 'https', 'Sec-Fetch-Site': 'cross-site' } }),
      crossSite
    );
    assert.equal(crossSite.headers.length, 0);
  });

  it('a framed request that only carries the twin keeps its guest', () => {
    const req = framedReq({
      cookies: { [GUEST_COOKIE_EMBED]: SECRET },
      headers: HTTPS_SAME_ORIGIN
    });
    const res = framedRes();
    assert.equal(attachGuestIdentity(req, res), SECRET);
    assert.equal(res.cookies.length, 0);
    assert.equal(res.headers.length, 0);
  });

  it('ignores the twin on a request another site made, as if it were not there', () => {
    const req = framedReq({
      cookies: { [GUEST_COOKIE_EMBED]: SECRET },
      headers: { 'X-Forwarded-Proto': 'https', 'Sec-Fetch-Site': 'cross-site' }
    });
    const minted = attachGuestIdentity(req, framedRes());
    assert.notEqual(minted, SECRET);
  });

  it('prefers the Lax cookie where both arrive', () => {
    const req = framedReq({
      cookies: { [GUEST_COOKIE]: SECRET, [GUEST_COOKIE_EMBED]: 'e'.repeat(64) },
      headers: HTTPS_SAME_ORIGIN
    });
    assert.equal(attachGuestIdentity(req, framedRes()), SECRET);
  });
});
