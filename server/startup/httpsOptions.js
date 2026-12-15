// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Which certificate files the native HTTPS server loads.
 *
 * Two ways to configure it:
 * - PEM files: `SSL_KEY` + `SSL_CERT`
 * - a PKCS#12 bundle (`.pfx` / `.p12`, the usual export format on Windows):
 *   `SSL_PFX`, with `SSL_PFX_PASSPHRASE` when the bundle has one
 *
 * PEM wins when both are set, so a setup that works today keeps working.
 * `SSL_CA` is added in either case. The passphrase is never logged.
 */

/**
 * @param {object} config - SSL_* settings from `server/config.js`
 * @returns {'pem' | 'pfx' | null} the certificate source, or null for plain HTTP
 */
export function httpsCertificateSource(config) {
  if (config.SSL_KEY && config.SSL_CERT) return 'pem';
  if (config.SSL_PFX) return 'pfx';
  return null;
}

/**
 * Build the TLS part of the `https.createServer` options. Reading a file that
 * is missing throws, and the caller falls back to HTTP as it does for PEM.
 *
 * @param {object} config - SSL_* settings from `server/config.js`
 * @param {object} deps
 * @param {(path: string) => Buffer} deps.readFile - reads a certificate file
 * @param {{ warn: Function }} [deps.logger] - receives the "both set" warning
 * @returns {{ options: object, certPath: string } | null} null when no HTTPS is configured
 */
export function buildHttpsOptions(config, { readFile, logger } = {}) {
  const source = httpsCertificateSource(config);
  if (!source) return null;

  if (source === 'pem' && config.SSL_PFX) {
    logger?.warn({
      component: 'Server',
      message: 'Both SSL_KEY/SSL_CERT and SSL_PFX are set; using the PEM files and ignoring SSL_PFX'
    });
  }

  const options =
    source === 'pem'
      ? { key: readFile(config.SSL_KEY), cert: readFile(config.SSL_CERT) }
      : {
          pfx: readFile(config.SSL_PFX),
          ...(config.SSL_PFX_PASSPHRASE ? { passphrase: config.SSL_PFX_PASSPHRASE } : {})
        };

  if (config.SSL_CA) {
    options.ca = readFile(config.SSL_CA);
  }

  return { options, certPath: source === 'pem' ? config.SSL_CERT : config.SSL_PFX };
}
