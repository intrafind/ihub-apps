// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The iFinder OCR service as an OCR engine (`com.intrafind/ifinder-ocr`,
 * `type: "ocr"`, installed as `ifinder-ocr`).
 *
 * The service (`if-ocr`, a Spring Boot service running Tesseract, default port
 * 9618) has one synchronous endpoint, `POST {serviceUrl}/v1/text`: the raw file
 * as `application/octet-stream`, the media type in the `contenttype` query
 * parameter, the recognized text back as `text/plain`. It reads PDFs as well,
 * but iHub only ever sends it images: a PDF page goes as a PNG, and only a
 * page without a text layer (`services/ocr/textRecognition.js`). Images it
 * reads: PNG, JPEG, GIF, BMP, TIFF (Java ImageIO); not WebP.
 *
 * In its default setup the service accepts every request (pre-auth header
 * mode). An installation configured for JWT or OAuth2 gets the optional
 * credential as `Authorization: Bearer <secret>`.
 *
 * The address is the admin's, so it goes through the SSRF guard with private
 * addresses allowed (an on-prem service), the connection is pinned to the
 * checked address, redirects are not followed, and `httpFetch` applies the
 * proxy and `ssl.domainWhitelist`.
 *
 * @module services/integrations/protocols/native/connectors/ifinderOcr
 */
import { httpFetch } from '../../../../../../utils/httpConfig.js';
import {
  assertFileServiceAnswer,
  checkFileServiceTarget,
  fileServiceSettingsStep,
  normalizeFileServiceUrl,
  requestError,
  resolveFileServiceSettings
} from '../support/fileService.js';

const COMPONENT = 'IFinderOcr';

/** The service's API path when the URL names none. */
export const DEFAULT_API_PATH = '/ocr-api';

/** How long one image may take when the installation sets nothing. */
export const DEFAULT_TIMEOUT_MS = 120000;

/** The image types the service reads (Java ImageIO without plugins). */
export const IFINDER_OCR_IMAGE_TYPES = Object.freeze([
  'image/png',
  'image/jpeg',
  'image/gif',
  'image/bmp',
  'image/tiff'
]);

/**
 * The service's API base URL from what the admin entered: http(s), no
 * credentials in it, no trailing slash; a URL without a path gets
 * `/ocr-api`, a trailing `/v1/text` is removed.
 *
 * @param {*} raw
 * @returns {string|null}
 * @example
 * normalizeServiceUrl('http://if-ocr:9618');                   // 'http://if-ocr:9618/ocr-api'
 * normalizeServiceUrl('http://if-ocr:9618/ocr-api/v1/text/');  // 'http://if-ocr:9618/ocr-api'
 */
export function normalizeServiceUrl(raw) {
  return normalizeFileServiceUrl(raw, { defaultPath: DEFAULT_API_PATH, endpoint: '/v1/text' });
}

/**
 * What a call needs, from the installation's values.
 *
 * @param {Object} values - `serviceUrl`, `authorizationRef`, `timeoutMs`
 * @returns {{baseUrl: string|null, authorization: string|undefined, ref: string|null, refMissing: boolean, timeoutMs: number}}
 */
export function resolveIfinderOcrSettings(values = {}) {
  return resolveFileServiceSettings(values, {
    normalizeUrl: normalizeServiceUrl,
    defaultTimeoutMs: DEFAULT_TIMEOUT_MS,
    component: COMPONENT
  });
}

/**
 * The SSRF check of the service address: a host on `ssrf.allowedHosts` or
 * `ssl.domainWhitelist` passes unchecked; any other must resolve to addresses
 * the guard accepts with private ranges allowed, and the connection is pinned
 * to them.
 *
 * @param {string} baseUrl
 * @returns {Promise<{lookup?: Function}>}
 * @throws {Error} code `IFINDER_OCR_TARGET_BLOCKED`, status 400
 */
export async function checkIfinderOcrTarget(baseUrl) {
  return checkFileServiceTarget(baseUrl, {
    label: 'OCR service',
    code: 'IFINDER_OCR_TARGET_BLOCKED'
  });
}

/**
 * Create the connector. The transport and the SSRF check are injected by tests.
 *
 * @param {Object} [deps]
 * @param {(url: string, options: Object) => Promise<Object>} [deps.fetchImpl] - defaults to `httpFetch`
 * @param {(baseUrl: string) => Promise<{lookup?: Function}>} [deps.targetGuard]
 * @param {(values: Object) => Object} [deps.settingsResolver]
 * @returns {Object} the native connector
 */
export function createIfinderOcrConnector({
  fetchImpl = httpFetch,
  targetGuard = checkIfinderOcrTarget,
  settingsResolver = resolveIfinderOcrSettings
} = {}) {
  /**
   * Send one image to the service.
   *
   * @param {Object} settings - {@link resolveIfinderOcrSettings}
   * @param {Buffer} bytes
   * @param {string} mimeType
   * @returns {Promise<string>} the recognized text
   * @throws {Error} with `status` for an answer of the service (4xx stops the document)
   */
  async function recognize(settings, bytes, mimeType) {
    if (!settings.baseUrl) {
      throw requestError('The iFinder OCR service has no valid service URL', { status: 400 });
    }
    if (!IFINDER_OCR_IMAGE_TYPES.includes(mimeType)) {
      throw requestError(`The iFinder OCR service does not read images of type ${mimeType}`, {
        status: 415
      });
    }
    const { lookup } = await targetGuard(settings.baseUrl);
    const url = `${settings.baseUrl}/v1/text?contenttype=${encodeURIComponent(mimeType)}`;
    const headers = {
      'Content-Type': 'application/octet-stream',
      Accept: 'text/plain, application/problem+json, application/json'
    };
    if (settings.authorization) headers.Authorization = settings.authorization;
    const response = await fetchImpl(url, {
      method: 'POST',
      headers,
      body: bytes,
      redirect: 'manual',
      dependency: 'ocr',
      signal: AbortSignal.timeout(settings.timeoutMs),
      ...(lookup ? { lookup } : {})
    });
    await assertFileServiceAnswer(response, 'iFinder OCR service');
    return String(await response.text()).trim();
  }

  return {
    id: 'ifinderOcr',
    actions: {
      recognize: {
        /**
         * The OCR engine contract: `{ content (base64), mimeType, name? }` in,
         * `{ text }` out.
         */
        async run(args = {}, ctx = {}) {
          const content = typeof args.content === 'string' ? args.content : '';
          if (!content) throw requestError('No image to recognize', { status: 400 });
          const mimeType = String(args.mimeType || '')
            .split(';')[0]
            .trim()
            .toLowerCase();
          const settings = settingsResolver(ctx.values || {});
          const text = await recognize(settings, Buffer.from(content, 'base64'), mimeType);
          return { text };
        }
      }
    },

    /**
     * The installation test, against the values as entered: the address and
     * the credential, then one recognition of a small blank image.
     */
    async test({ values } = {}) {
      const settings = settingsResolver(values || {});
      const step = fileServiceSettingsStep(
        settings,
        'Enter the address of the OCR service, e.g. http://if-ocr:9618/ocr-api'
      );
      if (step.status === 'fail') return [step];
      return [step, await recognitionStep(settings)];
    },

    /** Nothing is cached here; the settings are read on every call. */
    invalidate() {}
  };

  async function recognitionStep(settings) {
    const label = 'Recognize a test image';
    const started = Date.now();
    try {
      const text = await recognize(settings, blankTestImage(), 'image/png');
      return {
        id: 'recognize',
        label,
        status: 'ok',
        message: `The service answered in ${Date.now() - started} ms${
          text ? '' : ' (no text on the blank test image, as expected)'
        }`
      };
    } catch (error) {
      return {
        id: 'recognize',
        label,
        status: 'fail',
        message: error.message,
        hints: hintsFor(error)
      };
    }
  }
}

/** What to look at for a failed test recognition. */
function hintsFor(error) {
  const status = Number(error?.status);
  if (error?.code === 'IFINDER_OCR_TARGET_BLOCKED') {
    return ['Add the host to ssrf.allowedHosts (Admin → Security) if it is your OCR service'];
  }
  if (status === 404) {
    return [
      'Check the API path: the service answers under /ocr-api by default (openapi.ocr.base-path)'
    ];
  }
  if (status === 401 || status === 403) {
    return ['The service asks for a sign-in: pick the credential it expects'];
  }
  if (status >= 500) {
    return [
      'Check the log of the OCR service: a missing license for service.ocr or a wrong Tesseract data path (intrafind.ocr.engine.tesseract.data-path) fails every request'
    ];
  }
  if (!status) {
    return [
      'Check that the service runs and that iHub reaches its host and port (9618 by default)',
      'For a certificate from a private CA, add the CA to the certificate store of the iHub server'
    ];
  }
  return [];
}

/**
 * A small white PNG (64 × 32): enough for the service to run a recognition,
 * with no text on it. A constant, so this module needs no image library.
 */
const BLANK_TEST_PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAEAAAAAgCAYAAACinX6EAAAAR0lEQVR4AeXBAQEAAAiAIPP/5+qHMPsIkziJkziJkziJkziJkziJkziJkziJkziJkziJkziJkziJkziJkziJkziJkziJk7gDIWYEPMz9We4AAAAASUVORK5CYII=';

function blankTestImage() {
  return Buffer.from(BLANK_TEST_PNG_BASE64, 'base64');
}

export default createIfinderOcrConnector();
