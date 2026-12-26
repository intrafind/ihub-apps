// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * File in, PDF out: the one way iHub turns an Office file into a PDF.
 *
 * An installed integration of type `pdf-conversion` does the work through its
 * `convert` action. iHub ships one (`com.intrafind/pdf-conversion`), which
 * calls iFinder's access service or any service with the same endpoint.
 * Without an installation that is switched on, nothing is converted and the
 * client offers no PDF preview.
 *
 * Nothing is stored here: the PDF goes to the caller, and the browser keeps it
 * as long as the response allows.
 *
 * @module services/pdfConversion/pdfConversion
 */
import configCache from '../../configCache.js';
import logger from '../../utils/logger.js';
import { ServiceError } from '../../utils/ServiceError.js';
import { officeMediaTypeOf } from '../../../shared/officeFiles.js';
import { getDefinitionTypes } from '../integrations/integrationTypes.js';
import installedIntegrationService from '../integrations/InstalledIntegrationService.js';
import { getProtocolAdapter } from '../integrations/protocols/index.js';
import { errorTypeOf } from '../../telemetry/spans.js';
import { recordActionEvent } from '../integrations/actionUsage.js';
import { runInConversionSlot } from './conversionSlots.js';

const COMPONENT = 'PdfConversion';

/** The integration type of a PDF conversion service. */
export const PDF_CONVERSION_TYPE = 'pdf-conversion';

/** The one action iHub calls on it. */
export const CONVERT_ACTION = 'convert';

/** The installations file, as `InstalledIntegrationService` reads it from the config cache. */
const INTEGRATIONS_FILE = 'config/integrations.json';

/** The id of the installation that converts: the first one that is switched on, or null. */
function activeInstallationId() {
  const installed = configCache.get?.(INTEGRATIONS_FILE)?.data?.installed;
  if (!Array.isArray(installed)) return null;
  const types = getDefinitionTypes();
  const active = installed.find(
    entry => entry?.enabled !== false && types[entry?.definition] === PDF_CONVERSION_TYPE
  );
  return active?.id || null;
}

/**
 * Whether Office files can be shown as PDF.
 * @returns {boolean}
 */
export function isPdfConversionAvailable() {
  return activeInstallationId() !== null;
}

const unavailable = reason =>
  new ServiceError('PDF_CONVERSION_UNAVAILABLE', `No PDF conversion is available: ${reason}`);

/**
 * The error a caller gets for a failed conversion. The service's own words stay out of the
 * answer and the log; an admin sees them in the test under Admin → Integrations.
 */
function conversionError(error, id) {
  const status = Number(error?.status);
  logger.warn('PDF conversion failed', {
    component: COMPONENT,
    integration: id,
    status: Number.isInteger(status) ? status : undefined,
    errorType: errorTypeOf(error)
  });
  const options = { cause: error };
  if (
    error?.name === 'TimeoutError' ||
    error?.name === 'AbortError' ||
    error?.code === 'ETIMEDOUT'
  ) {
    return new ServiceError('TIMEOUT', 'The PDF conversion took too long', options);
  }
  if (status === 413) {
    return new ServiceError('PAYLOAD_TOO_LARGE', 'The file is too large to convert', options);
  }
  if (status === 415) {
    return new ServiceError(
      'UNSUPPORTED_MEDIA_TYPE',
      'The PDF conversion service does not take this type of file',
      options
    );
  }
  if (status === 429 || status === 503) {
    return new ServiceError(
      'SERVICE_UNAVAILABLE',
      'The PDF conversion service is busy, try again later',
      options
    );
  }
  return new ServiceError('PDF_CONVERSION_FAILED', 'The file could not be converted', options);
}

/**
 * The installation that converts, resolved with its `convert` action.
 * @throws {ServiceError} `PDF_CONVERSION_UNAVAILABLE`
 */
async function activeConverter() {
  const id = activeInstallationId();
  if (!id) throw unavailable('no integration for it is installed and switched on');
  const resolved = await installedIntegrationService.resolve(id, 'en');
  if (!resolved?.definition || resolved.incompatible || resolved.blocked) {
    throw unavailable('its integration cannot run, see Admin → Integrations');
  }
  const action = resolved.definition.actions.find(entry => entry.name === CONVERT_ACTION);
  if (!action) throw unavailable(`its integration has no ${CONVERT_ACTION} action`);
  return { id, resolved, action };
}

/**
 * Convert an Office file to PDF.
 *
 * The admin set the service up for the whole installation, so it runs for
 * every user, whatever their integration grants. The caller checks that the
 * user may read the file.
 *
 * @param {Buffer} bytes
 * @param {Object} file
 * @param {string} [file.mimeType]
 * @param {string} [file.name] - Only read for the type; it does not leave iHub.
 * @param {Object} [options]
 * @param {Object} [options.user] - Who asked.
 * @param {AbortSignal} [options.signal] - Nobody waits for the PDF any more: a conversion that has
 *   not started yet is dropped, and the promise rejects with the signal's reason.
 * @returns {Promise<Buffer>} the PDF
 * @throws {ServiceError} `PDF_CONVERSION_UNAVAILABLE`, `PDF_CONVERSION_FAILED`,
 *   `UNSUPPORTED_MEDIA_TYPE`, `PAYLOAD_TOO_LARGE`, `SERVICE_UNAVAILABLE` or `TIMEOUT`
 * @example
 * const pdf = await convertToPdf(bytes, { name: 'report.docx' }, { user: req.user });
 */
export async function convertToPdf(bytes, file, { user, signal } = {}) {
  const mimeType = officeMediaTypeOf(file);
  if (!mimeType) {
    throw new ServiceError('UNSUPPORTED_MEDIA_TYPE', 'This type of file is not converted to PDF');
  }
  const { values } = (await activeConverter()).resolved;

  const convert = async () => {
    // Read again: an admin may have switched it off or moved it while the file waited.
    const { id, resolved, action } = await activeConverter();
    recordActionEvent(id, CONVERT_ACTION, 'call');
    try {
      const result = await getProtocolAdapter(resolved.definition.protocol.type).run({
        definition: resolved.definition,
        instance: resolved.instance,
        document: resolved.document,
        security: resolved.security,
        action,
        args: { content: bytes.toString('base64'), mimeType },
        context: { user, params: { user } }
      });
      return pdfOf(result);
    } catch (error) {
      recordActionEvent(id, CONVERT_ACTION, 'error');
      throw conversionError(error, id);
    }
  };
  return runInConversionSlot(convert, {
    maxParallel: Number(values?.maxParallel),
    signal
  });
}

/** The PDF in the answer of a `convert` action; a tool error is thrown with its status. */
function pdfOf(result) {
  if (result?.error) {
    throw Object.assign(new Error(String(result.message || result.error)), {
      status: result.status
    });
  }
  const pdf = typeof result?.content === 'string' ? Buffer.from(result.content, 'base64') : null;
  if (pdf?.subarray(0, 5).toString('latin1') !== '%PDF-') {
    throw new Error('The integration answered without a PDF');
  }
  return pdf;
}

/**
 * Answer a request for a stored file as PDF (`?format=pdf`).
 *
 * @param {import('express').Request} req
 * @param {import('express').Response} res
 * @param {{data: Buffer, mimeType?: string, name?: string}} file - The caller checked the access.
 */
export async function sendAsPdf(req, res, file) {
  let pdf = file.data;
  if (file.mimeType !== 'application/pdf') {
    const gone = new AbortController();
    res.once('close', () => gone.abort());
    // The user may have left while the file was read from the storage.
    if (res.destroyed) gone.abort();
    try {
      pdf = await convertToPdf(file.data, file, { user: req.user, signal: gone.signal });
    } catch (error) {
      if (gone.signal.aborted) return undefined;
      throw error;
    }
  }
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Length', String(pdf.length));
  // The file never changes, but the service that converts it can.
  res.setHeader('Cache-Control', 'private, max-age=86400');
  res.setHeader('Content-Disposition', 'inline');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  return res.send(pdf);
}
