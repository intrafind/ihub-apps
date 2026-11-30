// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The 403 log of a rejected NTLM sign-in names the domain controller's reason.
 *
 * express-ntlm reads the LDAP result code and diagnostic message of the bind
 * and throws both away, so a rejection by channel binding looked exactly like
 * a wrong password. These tests run the real express-ntlm against a fake
 * domain controller and check that the result code and the Active Directory
 * error code reach the log, and that the raw diagnostic message does not.
 */
import { describe, it, before } from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import { createNtlmMiddleware } from '../middleware/ntlmAuth.js';
import { parseLdapBindResponse, describeNtlmBindResult } from '../utils/ntlmBindResult.js';
import logger from '../utils/logger.js';

const CHANNEL_BINDING_DIAGNOSTIC =
  '80090346: LdapErr: DSID-0C090569, comment: AcceptSecurityContext error, data 80090346, v4563';

function tlv(tag, payload) {
  const body = Buffer.isBuffer(payload) ? payload : Buffer.from(payload);
  if (body.length < 128) return Buffer.concat([Buffer.from([tag, body.length]), body]);
  return Buffer.concat([Buffer.from([tag, 0x82, body.length >> 8, body.length & 0xff]), body]);
}

function bindResponse(messageId, resultCode, diagnosticMessage, saslCreds) {
  return tlv(
    0x30,
    Buffer.concat([
      tlv(0x02, Buffer.from([messageId])),
      tlv(
        0x61,
        Buffer.concat([
          tlv(0x0a, Buffer.from([resultCode])),
          tlv(0x04, ''),
          tlv(0x04, diagnosticMessage),
          ...(saslCreds ? [tlv(0x87, saslCreds)] : [])
        ])
      )
    ])
  );
}

function ntlmType1() {
  const msg = Buffer.alloc(32);
  msg.write('NTLMSSP\0', 0, 'latin1');
  msg.writeUInt32LE(1, 8);
  return msg;
}

/** A Type 3 message with OEM strings: enough for express-ntlm to read the identity. */
function ntlmType3(domain, user, workstation) {
  const header = Buffer.alloc(64);
  header.write('NTLMSSP\0', 0, 'latin1');
  header.writeUInt32LE(3, 8);
  let offset = header.length;
  const fields = [
    [0x1c, domain],
    [0x24, user],
    [0x2c, workstation]
  ];
  const payloads = fields.map(([at, value]) => {
    const buf = Buffer.from(value, 'latin1');
    header.writeUInt16LE(buf.length, at);
    header.writeUInt16LE(buf.length, at + 2);
    header.writeUInt32LE(offset, at + 4);
    offset += buf.length;
    return buf;
  });
  return Buffer.concat([header, ...payloads]);
}

/** A domain controller that sends a challenge, then answers the Type 3 bind with `finalResponse`. */
function startFakeDomainController(finalResponse) {
  const server = net.createServer(socket => {
    let messages = 0;
    socket.on('data', () => {
      messages += 1;
      if (messages === 1) {
        socket.write(bindResponse(1, 14, '', Buffer.from('NTLMSSP\0challenge', 'latin1')));
      } else {
        socket.write(finalResponse);
      }
    });
  });
  return new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve(server)));
}

function makeReq(connection, authorization) {
  return {
    headers: { authorization },
    connection,
    method: 'GET',
    protocol: 'https',
    originalUrl: '/api/auth/ntlm/login',
    get: () => 'ihub.example.com'
  };
}

function makeRes() {
  const res = {
    statusCode: 200,
    headers: {},
    locals: {},
    setHeader(name, value) {
      res.headers[name.toLowerCase()] = value;
    },
    end() {
      res.ended = true;
      res.onEnd?.();
    }
  };
  return res;
}

/** Runs the NTLM handshake and returns the warn log entry of the 403. */
async function rejectedSignIn(finalResponse) {
  const server = await startFakeDomainController(finalResponse);
  const { port } = server.address();
  const warnings = [];
  const originalWarn = logger.warn;
  logger.warn = (message, meta) => warnings.push({ message, meta });
  try {
    const middleware = createNtlmMiddleware({
      domain: 'EXAMPLE',
      domainController: `ldap://127.0.0.1:${port}`
    });
    const connection = {};

    const challengeRes = makeRes();
    await new Promise((resolve, reject) => {
      challengeRes.onEnd = resolve;
      middleware(makeReq(connection, `NTLM ${ntlmType1().toString('base64')}`), challengeRes, () =>
        reject(new Error('Type 1 must be answered with a challenge'))
      );
    });
    assert.equal(challengeRes.statusCode, 401);
    assert.match(challengeRes.headers['www-authenticate'], /^NTLM /);

    const req = makeReq(
      connection,
      `NTLM ${ntlmType3('EXAMPLE', 'jdoe', 'WS01').toString('base64')}`
    );
    await new Promise(resolve => middleware(req, makeRes(), resolve));
    assert.equal(req.ntlm.Authenticated, false);
    assert.equal(req.ntlmFailure.code, 'FORBIDDEN');
    return warnings.find(w => w.message === 'NTLM Auth: 403 Forbidden from express-ntlm');
  } finally {
    logger.warn = originalWarn;
    server.close();
  }
}

describe('NTLM 403 log names the domain controller’s reason', () => {
  let channelBindingLog;
  before(async () => {
    channelBindingLog = await rejectedSignIn(bindResponse(2, 49, CHANNEL_BINDING_DIAGNOSTIC));
  });

  it('logs the LDAP result code and the Active Directory error code', () => {
    assert.ok(channelBindingLog, 'the 403 is logged');
    assert.equal(channelBindingLog.meta.ldapResultCode, 49);
    assert.equal(channelBindingLog.meta.ldapResult, 'invalidCredentials');
    assert.equal(channelBindingLog.meta.adErrorCode, '80090346');
    assert.equal(channelBindingLog.meta.adError, 'SEC_E_BAD_BINDINGS');
    assert.match(channelBindingLog.meta.hint, /channel binding/i);
  });

  it('does not log the raw diagnostic message', () => {
    assert.equal(JSON.stringify(channelBindingLog.meta).includes('DSID-0C090569'), false);
  });

  it('falls back to the generic hint when the answer cannot be read', async () => {
    const log = await rejectedSignIn(tlv(0x30, Buffer.from([0x02, 0x01, 0x02, 0x61])));
    assert.equal(log.meta.ldapResultCode, null);
    assert.equal(log.meta.adErrorCode, null);
    assert.match(log.meta.hint, /AD rejected the SASL bind/);
  });
});

describe('parseLdapBindResponse', () => {
  it('reads result code and diagnostic message', () => {
    assert.deepEqual(parseLdapBindResponse(bindResponse(2, 49, CHANNEL_BINDING_DIAGNOSTIC)), {
      resultCode: 49,
      diagnosticMessage: CHANNEL_BINDING_DIAGNOSTIC
    });
  });

  it('reads long-form lengths', () => {
    const longDiagnostic = `${'x'.repeat(300)}, data 775`;
    const parsed = parseLdapBindResponse(bindResponse(2, 49, longDiagnostic));
    assert.equal(parsed.resultCode, 49);
    assert.equal(parsed.diagnosticMessage, longDiagnostic);
  });

  it('returns null for anything that is not a complete BindResponse', () => {
    assert.equal(parseLdapBindResponse(Buffer.alloc(0)), null);
    assert.equal(parseLdapBindResponse(Buffer.from([0x30, 0x10, 0x02])), null);
    assert.equal(parseLdapBindResponse(tlv(0x30, tlv(0x02, Buffer.from([1])))), null);
    assert.equal(parseLdapBindResponse('not a buffer'), null);
  });
});

describe('describeNtlmBindResult', () => {
  it('names common Active Directory codes', () => {
    const wrongPassword = describeNtlmBindResult({
      resultCode: 49,
      diagnosticMessage:
        '80090308: LdapErr: DSID-0C09044E, comment: AcceptSecurityContext error, data 52e, v4563'
    });
    assert.equal(wrongPassword.adErrorCode, '52e');
    assert.equal(wrongPassword.adError, 'INVALID_CREDENTIALS');

    const denied = describeNtlmBindResult({
      resultCode: 49,
      diagnosticMessage: '8009030C: LdapErr: DSID-0C0906B5, comment: AcceptSecurityContext error'
    });
    assert.equal(denied.adErrorCode, '8009030c');
    assert.equal(denied.adError, 'SEC_E_LOGON_DENIED');
  });

  it('hints at LDAP signing for strongerAuthRequired', () => {
    const result = describeNtlmBindResult({ resultCode: 8, diagnosticMessage: '' });
    assert.equal(result.ldapResult, 'strongerAuthRequired');
    assert.equal(result.adErrorCode, null);
    assert.match(result.hint, /signing/);
  });

  it('keeps unknown codes without a hint', () => {
    const result = describeNtlmBindResult({ resultCode: 99, diagnosticMessage: 'data 1234' });
    assert.equal(result.ldapResult, 'unknown');
    assert.equal(result.adErrorCode, '1234');
    assert.equal(result.adError, null);
    assert.equal(result.hint, null);
  });

  it('returns null without a result', () => {
    assert.equal(describeNtlmBindResult(null), null);
  });
});
