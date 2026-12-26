// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * What the connectors of the file services share (text recognition, PDF
 * conversion): one service URL and an optional credential from the
 * installation, a raw file in the request body, the answer in the response
 * body.
 *
 * The address is the admin's, so it goes through the SSRF guard with private
 * addresses allowed (an on-prem service), the connection is pinned to the
 * checked address and redirects are not followed.
 *
 * @module services/integrations/protocols/native/connectors/support/fileService
 */
import net from 'node:net';
import credentialService from '../../../../../CredentialService.js';
import { describeProxyRouting, isSsrfTrustedHost } from '../../../../../../utils/httpConfig.js';
import { assertPublicTarget, createPinnedLookup } from '../../../../../../utils/ssrfGuard.js';
import logger from '../../../../../../utils/logger.js';

/** Most characters of an error body kept in a message. */
const MAX_ERROR_DETAIL = 300;

/**
 * The service's API base URL from what the admin entered: http(s), no
 * credentials in it, no trailing slash; a URL without a path gets
 * `defaultPath`, a trailing `endpoint` is removed.
 *
 * @param {*} raw
 * @param {{defaultPath: string, endpoint: string}} api
 * @returns {string|null}
 * @example
 * normalizeFileServiceUrl('http://h:9618/ocr-api/v1/text/', { defaultPath: '/ocr-api', endpoint: '/v1/text' });
 * // 'http://h:9618/ocr-api'
 */
export function normalizeFileServiceUrl(raw, { defaultPath, endpoint }) {
  if (typeof raw !== 'string' || !raw.trim()) return null;
  let url;
  try {
    url = new URL(raw.trim());
  } catch {
    return null;
  }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) return null;
  let path = url.pathname.replace(/\/+$/, '');
  if (path.toLowerCase().endsWith(endpoint)) path = path.slice(0, -endpoint.length);
  return `${url.origin}${path || defaultPath}`;
}

/** The `Authorization` header value of a secret: as it is with a scheme, else a Bearer token. */
export function authorizationHeaderOf(secret) {
  const value = String(secret).trim();
  return /^(basic|bearer)\s+\S/i.test(value) ? value : `Bearer ${value}`;
}

/**
 * What a call needs, from the installation's values.
 *
 * @param {Object} values - `serviceUrl`, `authorizationRef`, `timeoutMs`
 * @param {Object} service
 * @param {(raw: *) => string|null} service.normalizeUrl
 * @param {number} service.defaultTimeoutMs
 * @param {string} service.component - Of the log lines.
 * @returns {{baseUrl: string|null, authorization: string|undefined, ref: string|null, refMissing: boolean, timeoutMs: number}}
 */
export function resolveFileServiceSettings(values, { normalizeUrl, defaultTimeoutMs, component }) {
  const baseUrl = normalizeUrl(values?.serviceUrl);
  const timeout = Number(values?.timeoutMs);
  const timeoutMs =
    Number.isFinite(timeout) && timeout > 0 ? Math.floor(timeout) : defaultTimeoutMs;
  const ref = values?.authorizationRef;
  if (typeof ref !== 'string' || !ref) {
    return { baseUrl, authorization: undefined, ref: null, refMissing: false, timeoutMs };
  }
  let secret = null;
  try {
    secret = credentialService.tryResolveSecret(ref);
  } catch (error) {
    logger.error('Failed to resolve the credential of a file service', {
      component,
      error: error.message
    });
  }
  return {
    baseUrl,
    authorization: secret ? authorizationHeaderOf(secret) : undefined,
    ref,
    refMissing: !secret,
    timeoutMs
  };
}

/** An error with the `status` and `code` the callers of a connector read. */
export function requestError(message, { status, code } = {}) {
  const error = new Error(message);
  if (status !== undefined) error.status = status;
  if (code) error.code = code;
  return error;
}

/**
 * The SSRF check of the service address: a host on `ssrf.allowedHosts` or
 * `ssl.domainWhitelist` passes unchecked; any other must resolve to addresses
 * the guard accepts with private ranges allowed, and the connection is pinned
 * to them.
 *
 * @param {string} baseUrl
 * @param {{label: string, code: string}} service - `label` names it in the message ("OCR service")
 * @returns {Promise<{lookup?: Function}>}
 * @throws {Error} with `code` and status 400
 */
export async function checkFileServiceTarget(baseUrl, { label, code }) {
  const url = new URL(baseUrl);
  if (isSsrfTrustedHost(url.hostname)) return {};
  const verdict = await assertPublicTarget(url, { allowPrivate: true });
  if (!verdict.ok) {
    throw requestError(
      `The ${label} address ${url.hostname} is refused: ${verdict.reason}. A loopback, link-local or metadata address, or a name that does not resolve, needs the host on ssrf.allowedHosts (Admin → Security).`,
      { status: 400, code }
    );
  }
  return { lookup: createPinnedLookup(verdict.addresses, { allowPrivate: true }) };
}

/** The service's own words about a failed request: a problem+json `detail`/`title`, else the body. */
function errorDetailOf(body) {
  const text = String(body || '').trim();
  if (!text) return '';
  try {
    const parsed = JSON.parse(text);
    const detail = parsed?.detail || parsed?.message || parsed?.title || parsed?.error;
    if (typeof detail === 'string' && detail) return detail.slice(0, MAX_ERROR_DETAIL);
  } catch {
    // Not JSON: the text as it is.
  }
  return text.slice(0, MAX_ERROR_DETAIL);
}

/**
 * Throw when the service did not answer with a result: a redirect (never
 * followed) or an HTTP error, whose status the error carries.
 *
 * @param {Object} response
 * @param {string} name - The service in the message ("iFinder OCR service").
 */
export async function assertFileServiceAnswer(response, name) {
  if (response.status >= 300 && response.status < 400) {
    const location = response.headers?.get?.('location');
    throw requestError(
      `The ${name} answered a redirect (HTTP ${response.status}${
        location ? ` to ${location}` : ''
      }); use the address it leads to as the service URL`
    );
  }
  if (!response.ok) {
    const detail = errorDetailOf(await response.text().catch(() => ''));
    throw requestError(
      `The ${name} answered HTTP ${response.status}${detail ? `: ${detail}` : ''}`,
      {
        status: response.status
      }
    );
  }
}

/**
 * Whether a credential would leave this machine in clear text: plain http, unless it goes
 * straight to a loopback address. A name such as `127.example.com` is no loopback address, and
 * a request a proxy handles leaves the machine whatever its host is.
 *
 * @param {string} url - Of the request; the service URL alone does not decide the proxy when
 *   `proxy.urlPatterns` names a path.
 * @returns {boolean}
 */
export function sendsCredentialInClear(url) {
  const { protocol, hostname } = new URL(url);
  if (protocol !== 'http:') return false;
  const loopback =
    hostname === 'localhost' ||
    hostname === '[::1]' ||
    (net.isIPv4(hostname) && hostname.startsWith('127.'));
  return !loopback || describeProxyRouting(url).decision === 'proxied';
}

/**
 * The address and credential step of an installation test.
 *
 * @param {Object} settings - {@link resolveFileServiceSettings}
 * @param {string} urlHint - What to enter when there is no valid URL.
 * @param {{refusesClearCredential?: boolean}} [options] - Whether the connector refuses to send a
 *   credential over plain http: the step then fails instead of warning.
 */
export function fileServiceSettingsStep(
  settings,
  urlHint,
  { refusesClearCredential = false } = {}
) {
  const step = { id: 'service', label: 'Service' };
  if (!settings.baseUrl) {
    return {
      ...step,
      status: 'fail',
      message: 'No service URL, or it is not an http(s) URL without credentials',
      hints: [urlHint]
    };
  }
  if (settings.refMissing) {
    return {
      ...step,
      status: 'warn',
      message: `${settings.baseUrl}; credential "${settings.ref}" has no value or does not exist, so no Authorization header is sent`,
      hints: [
        'Pick a credential that holds the secret, or clear the field if the service needs none'
      ]
    };
  }
  if (settings.authorization && sendsCredentialInClear(settings.baseUrl)) {
    return {
      ...step,
      status: refusesClearCredential ? 'fail' : 'warn',
      message: refusesClearCredential
        ? `${settings.baseUrl}: credential "${settings.ref}" is not sent over plain http, where anyone on the network path can read it`
        : `${settings.baseUrl}: the Authorization header from credential "${settings.ref}" is sent over plain http, so anyone on the network path can read it`,
      hints: ['Use an https:// service URL when the service needs a credential']
    };
  }
  return {
    ...step,
    status: 'ok',
    message: settings.authorization
      ? `${settings.baseUrl}, with an Authorization header from credential "${settings.ref}"`
      : `${settings.baseUrl}, without credentials`
  };
}
