// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The errors of the projects API (spec 1 §5.4): a code the routes map to an
 * HTTP status, and the client to a message. Kept apart from the service so
 * the kinds and the ingest pipeline can throw them without a module cycle.
 *
 * @module services/projects/projectErrors
 */
import { ServiceError } from '../../utils/ServiceError.js';

/** HTTP status per error code. */
export const STATUS_BY_CODE = Object.freeze({
  FEATURE_DISABLED: 403,
  USER_PROJECTS_DISABLED: 403,
  PROJECTS_NOT_ALLOWED: 403,
  PERMISSION_DENIED: 403,
  PROJECT_NOT_FOUND: 404,
  PROJECT_ACCESS_CHANGED: 403,
  PROJECT_EXISTS: 409,
  PROJECT_IN_USE: 400,
  CASCADE_INCOMPLETE: 500,
  PROJECT_MISMATCH: 409,
  QUOTA_PROJECTS: 409,
  QUOTA_FILES: 413,
  QUOTA_FILE_BYTES: 413,
  QUOTA_PROJECT_BYTES: 413,
  KIND_DISABLED: 400,
  KIND_UNKNOWN: 400,
  INVALID_REF: 400,
  UNSUPPORTED_TYPE: 415,
  EXTRACTION_FAILED: 422,
  EXTRACTION_TIMEOUT: 422,
  NO_TEXT: 422,
  SCAN_REJECTED: 422,
  SOURCE_FORBIDDEN: 403,
  SOURCE_GONE: 404,
  SOURCE_TIMEOUT: 504,
  // The adder's groups do not grant the integration an item reads from (iFinder).
  INTEGRATION_NOT_GRANTED: 403,
  SHARE_TARGET_INVALID: 400,
  ITEM_NOT_FOUND: 404,
  ITEM_NOT_READY: 409,
  INGEST_UNAVAILABLE: 501,
  STORAGE_UNAVAILABLE: 503,
  INTERRUPTED: 422,
  // The iFinder tier (smart collections), iteration 2.
  TIER_NOT_AVAILABLE: 403,
  IFINDER_WRITES_DISABLED: 403,
  IFINDER_FORBIDDEN: 403,
  IFINDER_UNAVAILABLE: 503,
  IFINDER_REJECTED: 422,
  IFINDER_WRITE_FAILED: 502,
  COLLECTION_BUSY: 409,
  QUOTA_COLLECTION_DOCUMENTS: 413,
  DOCUMENT_NOT_READABLE: 403,
  KIND_NOT_ALLOWED: 400,
  COLLECTION_ALREADY_ADDED: 409
});

/**
 * An error the routes know how to answer.
 */
export class ProjectError extends ServiceError {
  /**
   * @param {string} code - One of the codes of spec 1 §5.4.
   * @param {string} message
   * @param {Object} [details]
   */
  constructor(code, message, details = undefined) {
    super(code, message, { status: STATUS_BY_CODE[code] || 400, details: details || undefined });
    this.name = 'ProjectError';
  }
}

export default ProjectError;
