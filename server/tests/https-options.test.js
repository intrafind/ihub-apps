// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The certificate files the native HTTPS server loads (`startup/httpsOptions.js`):
 * PEM files (SSL_KEY + SSL_CERT) or a PKCS#12 bundle (SSL_PFX), PEM first.
 *
 * Run: node --test server/tests/https-options.test.js
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import https from 'node:https';
import os from 'node:os';
import path from 'node:path';
import { buildHttpsOptions, httpsCertificateSource } from '../startup/httpsOptions.js';

const readFake = filePath => Buffer.from(`contents of ${filePath}`);

function recordingLogger() {
  const warnings = [];
  return { warnings, warn: entry => warnings.push(entry) };
}

describe('the certificate source of the HTTPS server', () => {
  it('is PEM when SSL_KEY and SSL_CERT are set', () => {
    assert.equal(httpsCertificateSource({ SSL_KEY: 'k.pem', SSL_CERT: 'c.pem' }), 'pem');
  });

  it('is the PFX bundle when only SSL_PFX is set', () => {
    assert.equal(httpsCertificateSource({ SSL_PFX: 'ihub.pfx' }), 'pfx');
  });

  it('is the PFX bundle when only one PEM file is set next to it', () => {
    assert.equal(httpsCertificateSource({ SSL_KEY: 'k.pem', SSL_PFX: 'ihub.pfx' }), 'pfx');
  });

  it('is none without a complete configuration, so the server starts as HTTP', () => {
    assert.equal(httpsCertificateSource({}), null);
    assert.equal(httpsCertificateSource({ SSL_CERT: 'c.pem' }), null);
    assert.equal(buildHttpsOptions({}, { readFile: readFake }), null);
  });
});

describe('the HTTPS options', () => {
  it('load the PEM key and certificate', () => {
    const { options, certPath } = buildHttpsOptions(
      { SSL_KEY: 'k.pem', SSL_CERT: 'c.pem' },
      { readFile: readFake }
    );
    assert.deepEqual(Object.keys(options).sort(), ['cert', 'key']);
    assert.equal(options.key.toString(), 'contents of k.pem');
    assert.equal(certPath, 'c.pem');
  });

  it('load the PFX bundle with its passphrase', () => {
    const { options, certPath } = buildHttpsOptions(
      { SSL_PFX: 'ihub.pfx', SSL_PFX_PASSPHRASE: 'secret' },
      { readFile: readFake }
    );
    assert.deepEqual(Object.keys(options).sort(), ['passphrase', 'pfx']);
    assert.equal(options.pfx.toString(), 'contents of ihub.pfx');
    assert.equal(options.passphrase, 'secret');
    assert.equal(certPath, 'ihub.pfx');
  });

  it('pass no passphrase for a PFX bundle without one', () => {
    const { options } = buildHttpsOptions({ SSL_PFX: 'ihub.pfx' }, { readFile: readFake });
    assert.equal('passphrase' in options, false);
  });

  it('add the CA certificate to a PEM pair and to a PFX bundle', () => {
    const pem = buildHttpsOptions(
      { SSL_KEY: 'k.pem', SSL_CERT: 'c.pem', SSL_CA: 'ca.pem' },
      { readFile: readFake }
    );
    const pfx = buildHttpsOptions(
      { SSL_PFX: 'ihub.pfx', SSL_CA: 'ca.pem' },
      { readFile: readFake }
    );
    assert.equal(pem.options.ca.toString(), 'contents of ca.pem');
    assert.equal(pfx.options.ca.toString(), 'contents of ca.pem');
  });

  it('use the PEM files when both are set, and warn without naming the passphrase', () => {
    const logger = recordingLogger();
    const read = [];
    const { options } = buildHttpsOptions(
      { SSL_KEY: 'k.pem', SSL_CERT: 'c.pem', SSL_PFX: 'ihub.pfx', SSL_PFX_PASSPHRASE: 'secret' },
      { readFile: p => (read.push(p), readFake(p)), logger }
    );
    assert.deepEqual(Object.keys(options).sort(), ['cert', 'key']);
    assert.deepEqual(read, ['k.pem', 'c.pem']);
    assert.equal(logger.warnings.length, 1);
    assert.doesNotMatch(JSON.stringify(logger.warnings), /secret/);
  });

  it('do not warn for a PEM-only or PFX-only setup', () => {
    const logger = recordingLogger();
    buildHttpsOptions({ SSL_KEY: 'k.pem', SSL_CERT: 'c.pem' }, { readFile: readFake, logger });
    buildHttpsOptions({ SSL_PFX: 'ihub.pfx' }, { readFile: readFake, logger });
    assert.equal(logger.warnings.length, 0);
  });

  it('throw when the PFX file is missing, so the server falls back to HTTP', () => {
    assert.throws(
      () =>
        buildHttpsOptions(
          { SSL_PFX: '/does/not/exist.pfx' },
          { readFile: p => fs.readFileSync(p) }
        ),
      { code: 'ENOENT' }
    );
  });
});

function hasOpenssl() {
  try {
    execFileSync('openssl', ['version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

describe(
  'an HTTPS server from a real PFX bundle',
  { skip: !hasOpenssl() && 'openssl not found' },
  () => {
    let dir;
    const passphrase = 'test-passphrase';

    before(() => {
      dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ihub-pfx-'));
      const key = path.join(dir, 'key.pem');
      const cert = path.join(dir, 'cert.pem');
      execFileSync(
        'openssl',
        [
          'req',
          '-x509',
          '-newkey',
          'rsa:2048',
          '-nodes',
          '-keyout',
          key,
          '-out',
          cert,
          '-days',
          '1',
          '-subj',
          '/CN=localhost',
          '-addext',
          'subjectAltName=DNS:localhost'
        ],
        { stdio: 'ignore' }
      );
      execFileSync(
        'openssl',
        [
          'pkcs12',
          '-export',
          '-inkey',
          key,
          '-in',
          cert,
          '-out',
          path.join(dir, 'ihub.pfx'),
          '-passout',
          `pass:${passphrase}`
        ],
        { stdio: 'ignore' }
      );
    });

    after(() => fs.rmSync(dir, { recursive: true, force: true }));

    const load = config => buildHttpsOptions(config, { readFile: p => fs.readFileSync(p) }).options;

    it('serves HTTPS with the certificate from the bundle', async () => {
      const options = load({ SSL_PFX: path.join(dir, 'ihub.pfx'), SSL_PFX_PASSPHRASE: passphrase });
      const server = https.createServer(options, (_req, res) => res.end('ok'));
      await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
      try {
        const { body, subject } = await new Promise((resolve, reject) => {
          https
            .get(
              {
                host: '127.0.0.1',
                servername: 'localhost',
                port: server.address().port,
                // Trust only the certificate the bundle was made from: the
                // handshake proves the server presents it, with full validation
                ca: fs.readFileSync(path.join(dir, 'cert.pem'))
              },
              res => {
                const subject = res.socket.getPeerCertificate().subject;
                let body = '';
                res.on('data', chunk => (body += chunk));
                res.on('end', () => resolve({ body, subject }));
              }
            )
            .on('error', reject);
        });
        assert.equal(body, 'ok');
        assert.equal(subject.CN, 'localhost');
      } finally {
        await new Promise(resolve => server.close(resolve));
      }
    });

    it('cannot start with a wrong passphrase, so the server falls back to HTTP', () => {
      const options = load({ SSL_PFX: path.join(dir, 'ihub.pfx'), SSL_PFX_PASSPHRASE: 'wrong' });
      assert.throws(() => https.createServer(options));
    });
  }
);
