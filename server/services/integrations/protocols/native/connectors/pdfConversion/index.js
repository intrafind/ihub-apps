// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * A service that converts Office files to PDF (`com.intrafind/pdf-conversion`,
 * `type: "pdf-conversion"`, installed as `pdf-conversion`).
 *
 * The API is the one of iFinder's access service (`if-access`, default port
 * 9611), `POST {serviceUrl}/v1/pdf`: the raw file as
 * `application/octet-stream`, its media type in the `content_type` query
 * parameter, the PDF back. Any other service with this endpoint works as well
 * (a LibreOffice container, say), so an admin switches the engine by changing
 * the URL.
 *
 * The user's file name stays in iHub: the service only learns the type, as a
 * media type and as a neutral name (`document.docx`).
 *
 * @module services/integrations/protocols/native/connectors/pdfConversion
 */
import { httpFetch } from '../../../../../../utils/httpConfig.js';
import { OFFICE_MEDIA_TYPES } from '../../../../../../../shared/officeFiles.js';
import {
  assertFileServiceAnswer,
  checkFileServiceTarget,
  fileServiceSettingsStep,
  normalizeFileServiceUrl,
  requestError,
  sendsCredentialInClear,
  resolveFileServiceSettings
} from '../support/fileService.js';

/** The service's API path when the URL names none. */
export const DEFAULT_API_PATH = '/access-api';

/** How long one conversion may take when the installation sets nothing. */
export const DEFAULT_TIMEOUT_MS = 60000;

/** Largest PDF taken back, in bytes. */
const MAX_PDF_BYTES = 200 * 1024 * 1024;

const SERVICE_NAME = 'PDF conversion service';

/**
 * The service's API base URL from what the admin entered.
 * @param {*} raw
 * @returns {string|null}
 * @example
 * normalizeServiceUrl('http://if-access:9611'); // 'http://if-access:9611/access-api'
 */
export function normalizeServiceUrl(raw) {
  return normalizeFileServiceUrl(raw, { defaultPath: DEFAULT_API_PATH, endpoint: '/v1/pdf' });
}

/** What a call needs, from the installation's values. */
function resolveSettings(values) {
  return resolveFileServiceSettings(values, {
    normalizeUrl: normalizeServiceUrl,
    defaultTimeoutMs: DEFAULT_TIMEOUT_MS,
    component: 'PdfConversion'
  });
}

/** The SSRF check of the service address, see `checkFileServiceTarget`. */
export async function checkPdfConversionTarget(baseUrl) {
  return checkFileServiceTarget(baseUrl, {
    label: SERVICE_NAME,
    code: 'PDF_CONVERSION_TARGET_BLOCKED'
  });
}

/**
 * Create the connector. The transport and the SSRF check are injected by tests.
 *
 * @param {Object} [deps]
 * @param {(url: string, options: Object) => Promise<Object>} [deps.fetchImpl]
 * @param {(baseUrl: string) => Promise<{lookup?: Function}>} [deps.targetGuard]
 * @param {(values: Object) => Object} [deps.settingsResolver]
 * @returns {Object} the native connector
 */
export function createPdfConversionConnector({
  fetchImpl = httpFetch,
  targetGuard = checkPdfConversionTarget,
  settingsResolver = resolveSettings
} = {}) {
  /**
   * @param {Object} settings
   * @param {Buffer} bytes
   * @param {string} mimeType
   * @returns {Promise<Buffer>} the PDF
   * @throws {Error} with `status` for an answer of the service
   */
  async function convert(settings, bytes, mimeType) {
    if (!settings.baseUrl) {
      throw requestError(`The ${SERVICE_NAME} has no valid service URL`, { status: 400 });
    }
    const extension = OFFICE_MEDIA_TYPES[mimeType];
    if (!extension) {
      throw requestError(`Files of type ${mimeType} are not converted`, { status: 415 });
    }
    const query = new URLSearchParams({
      filename: `document.${extension}`,
      content_type: mimeType
    });
    const url = `${settings.baseUrl}/v1/pdf?${query}`;
    // The whole URL: `proxy.urlPatterns` may match its path only.
    if (settings.authorization && sendsCredentialInClear(url)) {
      throw requestError(
        `The ${SERVICE_NAME} needs an https:// URL when a credential is set: plain http would show it to anyone on the network path`,
        { status: 400 }
      );
    }
    const { lookup } = await targetGuard(settings.baseUrl);
    const headers = {
      'Content-Type': 'application/octet-stream',
      Accept: 'application/pdf, application/problem+json, application/json'
    };
    if (settings.authorization) headers.Authorization = settings.authorization;
    const response = await fetchImpl(url, {
      method: 'POST',
      headers,
      body: bytes,
      redirect: 'manual',
      dependency: 'pdf_conversion',
      size: MAX_PDF_BYTES,
      // Not the `timeout` option: the deadline covers reading the PDF too.
      signal: AbortSignal.timeout(settings.timeoutMs),
      ...(lookup ? { lookup } : {})
    });
    await assertFileServiceAnswer(response, SERVICE_NAME);
    const pdf = Buffer.from(await response.arrayBuffer());
    if (pdf.subarray(0, 5).toString('latin1') !== '%PDF-') {
      throw requestError(`The ${SERVICE_NAME} did not answer with a PDF`, { status: 502 });
    }
    return pdf;
  }

  return {
    id: 'pdfConversion',
    actions: {
      convert: {
        /** The contract: `{ content (base64), mimeType }` in, `{ content (base64) }` out. */
        async run(args = {}, ctx = {}) {
          const content = typeof args.content === 'string' ? args.content : '';
          if (!content) throw requestError('No file to convert', { status: 400 });
          const pdf = await convert(
            settingsResolver(ctx.values || {}),
            Buffer.from(content, 'base64'),
            String(args.mimeType || '')
          );
          return { content: pdf.toString('base64') };
        }
      }
    },

    /** The installation test: the address and the credential, then a small file is converted. */
    async test({ values } = {}) {
      const settings = settingsResolver(values || {});
      const step = fileServiceSettingsStep(
        settings,
        'Enter the address of the service, e.g. http://if-access:9611/access-api',
        { refusesClearCredential: true }
      );
      if (step.status === 'fail') return [step];
      return [step, await conversionStep(settings)];
    },

    /** Nothing is cached here; the settings are read on every call. */
    invalidate() {}
  };

  async function conversionStep(settings) {
    const base = { id: 'convert', label: 'Convert a test document' };
    const started = Date.now();
    try {
      await convert(settings, Buffer.from(TEST_RTF, 'latin1'), 'application/rtf');
      return {
        ...base,
        status: 'ok',
        message: `The service answered with a PDF in ${Date.now() - started} ms`
      };
    } catch (error) {
      return { ...base, status: 'fail', message: error.message, hints: hintsFor(error) };
    }
  }
}

/** The document of the installation test: RTF is text, so no binary fixture is needed. */
const TEST_RTF = '{\\rtf1\\ansi{\\fonttbl{\\f0 Arial;}}\\f0\\fs24 Test\\par}';

/** What to look at for a failed test conversion. */
function hintsFor(error) {
  const status = Number(error?.status);
  if (error?.code === 'PDF_CONVERSION_TARGET_BLOCKED') {
    return ['Add the host to ssrf.allowedHosts (Admin → Security) if it is your service'];
  }
  if (status === 404 || status === 405) {
    return [
      'Check the API path: the access service answers under /access-api by default',
      'An access service before iFinder 6.10 cannot convert uploaded files'
    ];
  }
  if (status === 401 || status === 403) {
    return ['The service asks for a sign-in: pick the credential it expects'];
  }
  if (status >= 500) return ['Check the log of the service'];
  if (!status) {
    return [
      'Check that the service runs and that iHub reaches its host and port (9611 by default)',
      'For a certificate from a private CA, add the CA to the certificate store of the iHub server'
    ];
  }
  return [];
}

export default createPdfConversionConnector();
