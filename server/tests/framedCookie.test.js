// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Twin cookies for iHub in a frame of another site (`utils/framedCookie.js`):
 * partitioned, `SameSite=None`, set only behind HTTPS and only for the iHub
 * page itself, and read only for the iHub page itself.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  cookieValues,
  framedCookieName,
  serializeFramedCookie,
  setFramedCookie
} from '../utils/framedCookie.js';

function req({ cookies = {}, headers = {}, method = 'POST' } = {}) {
  const lower = Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]));
  return {
    method,
    cookies,
    protocol: 'http',
    host: 'ihub.example.com',
    get: name => lower[name.toLowerCase()]
  };
}

function res() {
  const headers = [];
  return { headers, append: (name, value) => headers.push({ name, value }) };
}

describe('framed cookie', () => {
  it('names the twin after the cookie', () => {
    assert.equal(framedCookieName('ihubGuest'), 'ihubGuestEmbed');
  });

  it('serializes a partitioned, HttpOnly, Secure, SameSite=None cookie in seconds', () => {
    assert.equal(
      serializeFramedCookie('ihubAiAck', 'v1.123.abc_-', 90_500),
      'ihubAiAckEmbed=v1.123.abc_-; Max-Age=90; Path=/; HttpOnly; Secure; SameSite=None; Partitioned'
    );
  });

  it('refuses a name or a value that could inject attributes', () => {
    assert.throws(() => serializeFramedCookie('a;b', 'x', 1000));
    assert.throws(() => serializeFramedCookie('a', 'x; Domain=evil.example', 1000));
    assert.throws(() => serializeFramedCookie('a', '', 1000));
  });

  it('is set only behind HTTPS and for a request the iHub page made', () => {
    const https = { 'X-Forwarded-Proto': 'https' };
    const cases = [
      [{ ...https, 'Sec-Fetch-Site': 'same-origin' }, true],
      [{ ...https, Origin: 'http://ihub.example.com' }, true],
      [{ ...https, 'Sec-Fetch-Site': 'cross-site' }, false],
      [{ ...https, 'Sec-Fetch-Site': 'same-site' }, false],
      [{ ...https }, false],
      [{ 'Sec-Fetch-Site': 'same-origin' }, false]
    ];
    for (const [headers, expected] of cases) {
      const response = res();
      assert.equal(setFramedCookie(req({ headers }), response, 'ihubGuest', 'v', 1000), expected);
      assert.equal(response.headers.length, expected ? 1 : 0, JSON.stringify(headers));
    }
  });

  it('reads the Lax cookie first, and the twin only for the iHub page', () => {
    const cookies = { ihubGuest: 'lax', ihubGuestEmbed: 'twin' };
    assert.deepEqual(
      cookieValues(req({ cookies, headers: { 'Sec-Fetch-Site': 'same-origin' } }), 'ihubGuest'),
      ['lax', 'twin']
    );
    assert.deepEqual(
      cookieValues(req({ cookies, headers: { 'Sec-Fetch-Site': 'cross-site' } }), 'ihubGuest'),
      ['lax']
    );
    // A forged POST without any proof of origin.
    assert.deepEqual(cookieValues(req({ cookies: { ihubGuestEmbed: 'twin' } }), 'ihubGuest'), []);
    assert.deepEqual(cookieValues(req(), 'ihubGuest'), []);
  });
});
