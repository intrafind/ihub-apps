// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { hostMatchesPattern } from '../services/mcp/safeFetch.js';

/**
 * The approval gate for clients created by dynamic client registration.
 *
 * Registration is unauthenticated by design, so under `approvalMode:
 * 'approval'` a newly registered client is stored inactive and waits for an
 * administrator. `auto` (the shipped default) keeps the behaviour from before
 * the gate: the client can be used at once, with sign-in and consent as the
 * only check.
 *
 * `autoApproveRedirectHosts` lets an administrator who requires approval still
 * let known software through without a click. The patterns are matched against
 * the **redirect URIs**, never the client name: a name is whatever the caller
 * typed, while an authorization code sent to `https://claude.ai/...` only ever
 * reaches the real Claude. For the same reason every redirect URI has to match
 * and has to be `https`: one loopback or private-use-scheme URI on the list is
 * an address any local program can claim, so such a client always waits.
 *
 * @module utils/dcrApproval
 */

/** Approval modes for dynamically registered clients. */
export const DCR_APPROVAL_MODES = Object.freeze(['auto', 'approval']);

/**
 * Normalize `platform.oauth.dcr` into the approval policy.
 *
 * Unknown modes fall back to `auto`, the shipped default. A bare `*` pattern
 * is dropped: it would approve any https redirect, which is the same as not
 * requiring approval and would read as a gate that is not there.
 *
 * @param {Object} [dcrConfig] - `platform.oauth.dcr`
 * @returns {{approvalMode: string, autoApproveRedirectHosts: Array<string>}}
 */
export function getDcrApprovalConfig(dcrConfig = {}) {
  const hosts = Array.isArray(dcrConfig?.autoApproveRedirectHosts)
    ? dcrConfig.autoApproveRedirectHosts
        .filter(host => typeof host === 'string')
        .map(host => host.trim())
        .filter(host => host && host !== '*')
    : [];

  return {
    approvalMode: dcrConfig?.approvalMode === 'approval' ? 'approval' : 'auto',
    autoApproveRedirectHosts: hosts
  };
}

/**
 * Is this host the user's own computer? Any program there can receive a code
 * sent to it, so a loopback redirect never stands for a known service, even
 * over https and even when an administrator lists the host.
 *
 * @param {string} hostname - `URL.hostname`
 * @returns {boolean} True for localhost, `*.localhost`, 127.0.0.0/8, ::1 and 0.0.0.0
 */
function isLoopbackHost(hostname) {
  const host = String(hostname || '')
    .toLowerCase()
    .replace(/^\[|\]$/g, '')
    .replace(/\.$/, '');
  return (
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    isLoopbackIPv4(host) ||
    host === '::1' ||
    host === '::' ||
    isLoopbackIPv4(ipv4MappedAddress(host))
  );
}

/** 127.0.0.0/8 or 0.0.0.0. */
function isLoopbackIPv4(host) {
  return (
    typeof host === 'string' &&
    (/^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(host) || host === '0.0.0.0')
  );
}

/**
 * The IPv4 address inside an IPv4-mapped IPv6 address, in dotted form. The URL
 * parser writes `[::ffff:127.0.0.1]` as `[::ffff:7f00:1]`, so both forms are read.
 *
 * @param {string} host - Lower-case host without brackets
 * @returns {string|null} Dotted IPv4 address, or null when the host is not one
 */
function ipv4MappedAddress(host) {
  const match = /^(?:0{0,4}:){1,5}ffff:(.+)$/.exec(host);
  if (!match) return null;
  const rest = match[1];
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(rest)) return rest;
  const hex = /^([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(rest);
  if (!hex) return null;
  const high = Number.parseInt(hex[1], 16);
  const low = Number.parseInt(hex[2], 16);
  return [high >> 8, high & 0xff, low >> 8, low & 0xff].join('.');
}

/**
 * Do all redirect URIs point at hosts the administrator approves in advance?
 *
 * @param {Array<string>} redirectUris - Registered redirect URIs
 * @param {Array<string>} patterns - Host patterns (`claude.ai`, `*.example.com`)
 * @returns {boolean} True only when there is at least one URI and every one is
 *   an https URI on a listed host that is not a loopback address
 */
export function redirectUrisMatchHosts(redirectUris, patterns) {
  if (!Array.isArray(redirectUris) || redirectUris.length === 0) return false;
  if (!Array.isArray(patterns) || patterns.length === 0) return false;

  return redirectUris.every(uri => {
    let parsed;
    try {
      parsed = new URL(uri);
    } catch {
      return false;
    }
    if (parsed.protocol !== 'https:') return false;
    if (isLoopbackHost(parsed.hostname)) return false;
    return patterns.some(pattern => hostMatchesPattern(parsed.hostname, pattern));
  });
}

/**
 * The approval state a new registration starts in.
 *
 * - `auto` — no approval required, or every redirect URI is on an
 *   auto-approved host; the client is active at once.
 * - `pending` — the client is stored inactive until an administrator
 *   approves it.
 *
 * @param {Array<string>} redirectUris - Registered redirect URIs
 * @param {Object} [dcrConfig] - `platform.oauth.dcr`
 * @returns {'auto'|'pending'} The initial approval state
 */
export function initialDcrApprovalState(redirectUris, dcrConfig = {}) {
  const { approvalMode, autoApproveRedirectHosts } = getDcrApprovalConfig(dcrConfig);
  if (approvalMode !== 'approval') return 'auto';
  return redirectUrisMatchHosts(redirectUris, autoApproveRedirectHosts) ? 'auto' : 'pending';
}

/**
 * Is this a dynamically registered client still waiting for an administrator?
 *
 * @param {Object} client - Stored OAuth client
 * @returns {boolean} True for a pending DCR client
 */
export function isDcrClientPending(client) {
  return client?.metadata?.dcr === true && client?.approvalState === 'pending';
}
