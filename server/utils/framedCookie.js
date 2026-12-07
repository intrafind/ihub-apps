// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Twin cookies for iHub shown in a frame of another site.
 *
 * The guest identity (`ihubGuest`) and the guest's AI-use acknowledgement
 * (`ihubAiAck`) are `SameSite=Lax`, so a browser never sends them while iHub
 * is framed by another site: every request there looks like a new guest, and a
 * guest's confirmation cannot stick. Each of them therefore has a twin, set with
 * the same value in the same response:
 *
 *   `<name>Embed=<value>; Path=/; HttpOnly; Secure; SameSite=None; Partitioned`
 *
 * - `Partitioned` (CHIPS): the browser keeps the twin per top-level site and
 *   sends it only while iHub is framed by that same site. Another site that
 *   frames iHub gets a guest of its own; nothing crosses from one site to the
 *   next. A twin set while iHub is opened directly is never sent to a frame.
 * - `SameSite=None`: needed for a cookie in a cross-site frame. It gives up the
 *   protection `Lax` gives against forged requests, so a twin is read and
 *   written only for requests the iHub page itself made ({@link isSameOriginRequest}),
 *   as the framed session cookie is (`utils/embedAuth.js`). A browser that does
 *   not know `Partitioned` would otherwise let another site send it, or replace it.
 * - `Secure`: a browser refuses `SameSite=None` without it, so behind plain HTTP
 *   no twin is set and the frame keeps the old limit.
 *
 * The `Lax` cookie wins where both arrive: opened directly, iHub sends both, and
 * they carry the same value.
 *
 * @module utils/framedCookie
 */
import { getCookieSecureFlag } from './cookieSettings.js';
import { isSameOriginRequest } from './embedAuth.js';

/** What the twin of a cookie is called. */
const TWIN_SUFFIX = 'Embed';

const COOKIE_NAME_PATTERN = /^[A-Za-z0-9_-]+$/;
const COOKIE_VALUE_PATTERN = /^[A-Za-z0-9._-]+$/;

/**
 * @param {string} name - Name of the `Lax` cookie.
 * @returns {string} Name of its twin.
 */
export function framedCookieName(name) {
  return `${name}${TWIN_SUFFIX}`;
}

/**
 * The `Set-Cookie` value of a twin.
 *
 * Written by hand: `Partitioned` is not known to every version of the cookie
 * serializer that Express ships.
 *
 * @param {string} name - Name of the `Lax` cookie; the twin is named after it.
 * @param {string} value - Cookie value.
 * @param {number} maxAgeMs - Lifetime in milliseconds, as `res.cookie` takes it.
 * @returns {string}
 * @throws {Error} When the name or the value holds a character that is not safe in a cookie.
 */
export function serializeFramedCookie(name, value, maxAgeMs) {
  if (typeof name !== 'string' || !COOKIE_NAME_PATTERN.test(name)) {
    throw new Error('Refusing to write a cookie whose name is not cookie safe');
  }
  if (typeof value !== 'string' || !COOKIE_VALUE_PATTERN.test(value)) {
    throw new Error('Refusing to write a cookie whose value is not cookie safe');
  }
  const maxAge = Math.max(0, Math.floor(maxAgeMs / 1000));
  return `${framedCookieName(name)}=${value}; Max-Age=${maxAge}; Path=/; HttpOnly; Secure; SameSite=None; Partitioned`;
}

/**
 * Set the twin of a cookie on the response, next to the `Lax` cookie the caller sets.
 *
 * @param {import('express').Request} req
 * @param {import('express').Response} res
 * @param {string} name - Name of the `Lax` cookie.
 * @param {string} value - Cookie value.
 * @param {number} maxAgeMs - Lifetime in milliseconds.
 * @returns {boolean} Whether the twin was set: not behind plain HTTP, and not for
 *   a request another site made.
 */
export function setFramedCookie(req, res, name, value, maxAgeMs) {
  if (typeof res?.append !== 'function') return false;
  if (!getCookieSecureFlag(req) || !isSameOriginRequest(req)) return false;
  res.append('Set-Cookie', serializeFramedCookie(name, value, maxAgeMs));
  return true;
}

/**
 * The values a request carries for a cookie, the `Lax` one first, then its twin
 * where the twin counts. Empty values are left out.
 *
 * @param {import('express').Request} req
 * @param {string} name - Name of the `Lax` cookie.
 * @returns {string[]}
 */
export function cookieValues(req, name) {
  const values = [];
  const own = req?.cookies?.[name];
  if (typeof own === 'string' && own) values.push(own);
  const twin = req?.cookies?.[framedCookieName(name)];
  if (typeof twin === 'string' && twin && isSameOriginRequest(req)) values.push(twin);
  return values;
}
