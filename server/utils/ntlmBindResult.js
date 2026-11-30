// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Tells why the domain controller refused an NTLM sign-in.
 *
 * express-ntlm relays the browser's NTLM Type 3 message to the domain
 * controller as an LDAP SASL bind and reduces the answer to "accepted or not":
 * it reads the LDAP result code and the diagnostic message and throws both
 * away. Without them a 403 cannot be told apart: wrong password, LDAP channel
 * binding, an account that may not use NTLM, a locked account.
 *
 * `installNtlmBindResultCapture()` wraps express-ntlm's `authenticate` so the
 * bind response is read here as well, and `getNtlmBindResult()` returns it
 * while express-ntlm runs its `forbidden` handler for that sign-in. The raw
 * diagnostic message never leaves this module: only the LDAP result code and
 * the fixed-format Active Directory error code taken from it are returned.
 */

import { AsyncLocalStorage } from 'node:async_hooks';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);

const BER_SEQUENCE = 0x30;
const LDAP_BIND_RESPONSE = 0x61;
const BER_ENUMERATED = 0x0a;
const BER_OCTET_STRING = 0x04;

/** LDAP result codes (RFC 4511) a bind can answer with. */
const LDAP_RESULT_NAMES = {
  0: 'success',
  1: 'operationsError',
  2: 'protocolError',
  7: 'authMethodNotSupported',
  8: 'strongerAuthRequired',
  13: 'confidentialityRequired',
  14: 'saslBindInProgress',
  49: 'invalidCredentials',
  50: 'insufficientAccessRights',
  51: 'busy',
  52: 'unavailable',
  53: 'unwillingToPerform',
  80: 'other'
};

/**
 * Active Directory error codes, from the `data <code>` part of the diagnostic
 * message (for example `80090308: LdapErr: DSID-…, comment:
 * AcceptSecurityContext error, data 52e, v4563`).
 */
const AD_ERRORS = {
  80090346: {
    name: 'SEC_E_BAD_BINDINGS',
    hint: 'LDAP channel binding: the NTLM message carries a channel binding for iHub’s HTTPS certificate, which does not match the ldaps:// connection to the domain controller (LdapEnforceChannelBinding 1 or 2). NTLM relayed over ldaps:// cannot work here; use Kerberos through a proxy or OIDC.'
  },
  '8009030c': {
    name: 'SEC_E_LOGON_DENIED',
    hint: 'The domain controller denied the logon: wrong password, NTLM blocked by policy, or an account that may not use NTLM (for example a member of Protected Users). Event 4625 on the domain controller gives the reason.'
  },
  80090308: {
    name: 'SEC_E_INVALID_TOKEN',
    hint: 'The domain controller could not accept the NTLM message.'
  },
  '52e': { name: 'INVALID_CREDENTIALS', hint: 'Wrong user name or password.' },
  525: { name: 'USER_NOT_FOUND', hint: 'The domain controller does not know this user.' },
  530: {
    name: 'INVALID_LOGON_HOURS',
    hint: 'The account may not sign in at this time of day.'
  },
  531: {
    name: 'INVALID_WORKSTATION',
    hint: 'The account may not sign in from this workstation (userWorkstations).'
  },
  532: { name: 'PASSWORD_EXPIRED', hint: 'The password has expired.' },
  533: { name: 'ACCOUNT_DISABLED', hint: 'The account is disabled.' },
  701: { name: 'ACCOUNT_EXPIRED', hint: 'The account has expired.' },
  773: { name: 'PASSWORD_MUST_CHANGE', hint: 'The user must change the password first.' },
  775: { name: 'ACCOUNT_LOCKED_OUT', hint: 'The account is locked out.' }
};

const LDAP_RESULT_HINTS = {
  8: 'The domain controller requires LDAP signing: use ldaps:// for domainController.',
  13: 'The domain controller requires an encrypted connection: use ldaps:// for domainController.'
};

/**
 * Reads one BER TLV.
 * @returns {{ tag: number, start: number, end: number }|null}
 */
function readTlv(buf, offset) {
  if (offset + 2 > buf.length) return null;
  const tag = buf[offset];
  let length = buf[offset + 1];
  let start = offset + 2;
  if (length & 0x80) {
    const lengthBytes = length & 0x7f;
    if (lengthBytes < 1 || lengthBytes > 4 || start + lengthBytes > buf.length) return null;
    length = 0;
    for (let i = 0; i < lengthBytes; i++) length = length * 256 + buf[start + i];
    start += lengthBytes;
  }
  const end = start + length;
  if (end > buf.length) return null;
  return { tag, start, end };
}

/**
 * Parses an LDAP BindResponse.
 * @param {Buffer} data - The bytes the domain controller sent.
 * @returns {{ resultCode: number, diagnosticMessage: string }|null} null when
 *   the bytes are not a complete BindResponse.
 */
export function parseLdapBindResponse(data) {
  if (!Buffer.isBuffer(data)) return null;
  const message = readTlv(data, 0);
  if (!message || message.tag !== BER_SEQUENCE) return null;
  const messageId = readTlv(data, message.start);
  if (!messageId) return null;
  const bindResponse = readTlv(data, messageId.end);
  if (!bindResponse || bindResponse.tag !== LDAP_BIND_RESPONSE) return null;
  const resultCode = readTlv(data, bindResponse.start);
  if (!resultCode || resultCode.tag !== BER_ENUMERATED || resultCode.end === resultCode.start) {
    return null;
  }
  let code = 0;
  for (let i = resultCode.start; i < resultCode.end; i++) code = code * 256 + data[i];
  const matchedDn = readTlv(data, resultCode.end);
  const diagnostic = matchedDn && readTlv(data, matchedDn.end);
  const diagnosticMessage =
    diagnostic && diagnostic.tag === BER_OCTET_STRING
      ? data.toString('utf8', diagnostic.start, diagnostic.end)
      : '';
  return { resultCode: code, diagnosticMessage };
}

/**
 * The Active Directory error code in a diagnostic message: the `data <code>`
 * part, else the leading status code. Only hex digits are returned, so the
 * value is safe to log.
 * @param {string} diagnosticMessage
 * @returns {string|null}
 */
function extractAdErrorCode(diagnosticMessage) {
  const data = /\bdata ([0-9a-f]{1,8})\b/i.exec(diagnosticMessage || '');
  if (data) return data[1].toLowerCase();
  const leading = /^([0-9a-f]{8}):/i.exec(diagnosticMessage || '');
  return leading ? leading[1].toLowerCase() : null;
}

/**
 * What a rejected bind means, as fields for the log. Never contains the raw
 * diagnostic message.
 * @param {{ resultCode: number, diagnosticMessage: string }|null} bindResult
 * @returns {{ ldapResultCode: number, ldapResult: string, adErrorCode: string|null,
 *   adError: string|null, hint: string|null }|null}
 */
export function describeNtlmBindResult(bindResult) {
  if (!bindResult) return null;
  const adErrorCode = extractAdErrorCode(bindResult.diagnosticMessage);
  const adError = adErrorCode ? AD_ERRORS[adErrorCode] : null;
  return {
    ldapResultCode: bindResult.resultCode,
    ldapResult: LDAP_RESULT_NAMES[bindResult.resultCode] || 'unknown',
    adErrorCode,
    adError: adError ? adError.name : null,
    hint: adError ? adError.hint : LDAP_RESULT_HINTS[bindResult.resultCode] || null
  };
}

const bindResultStore = new AsyncLocalStorage();

/**
 * Wraps express-ntlm's `authenticate` (the Type 3 relay to the domain
 * controller) to keep the bind response of a rejected sign-in. Idempotent.
 */
export function installNtlmBindResultCapture() {
  // The module express-ntlm itself loads: the same file, so the same class.
  const NtlmProxy = require('express-ntlm/lib/NTLM_Proxy.js');
  const original = NtlmProxy.prototype.authenticate;
  if (original.__ihubBindResultCapture) return;

  function authenticate(ntlmAuthenticate, callback) {
    let bindResult = null;
    // Registered before express-ntlm's own listener, which answers the
    // callback synchronously, so the result is read first.
    this.socket?.prependListener('data', data => {
      if (!bindResult) bindResult = parseLdapBindResponse(data);
    });
    return original.call(this, ntlmAuthenticate, (error, result) => {
      if (error || result) return callback(error, result);
      // express-ntlm calls its `forbidden` handler from inside this callback.
      return bindResultStore.run(bindResult, () => callback(error, result));
    });
  }
  authenticate.__ihubBindResultCapture = true;
  NtlmProxy.prototype.authenticate = authenticate;
}

/**
 * The bind response of the sign-in being rejected right now. Only set while
 * express-ntlm runs its `forbidden` handler.
 * @returns {{ resultCode: number, diagnosticMessage: string }|null}
 */
export function getNtlmBindResult() {
  return bindResultStore.getStore() ?? null;
}
