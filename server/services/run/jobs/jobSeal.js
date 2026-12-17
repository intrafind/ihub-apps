// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The seal of a job record: an HMAC-SHA256 over the record, with a sub-key
 * derived (HKDF-SHA256, info `ihub/run-job/v1`) from the installation's
 * encryption key (`contents/.encryption-key` or `TOKEN_ENCRYPTION_KEY`), the
 * key that already protects every other platform secret.
 *
 * A record that does not verify was changed outside iHub (an edited owner or
 * chat id), or the key was replaced: the job ends as failed with
 * `JOB_INTEGRITY`, is audited and is never retried.
 *
 * The seal is defence in depth and never the control: the key sits on the
 * same volume as the records, so a record that verifies still grants no
 * right. The principal is rebuilt and the recipe re-authorised at every claim
 * (`claim.js`).
 *
 * What is sealed is the record without its `mac`, in canonical JSON (keys
 * sorted), prefixed by the kind of record, so a head cannot pass for an epoch
 * or a stop marker. Each record carries its own run id and epoch, and the store
 * checks them against the key it read, so a valid record copied under another
 * key does not pass either.
 *
 * @module services/run/jobs/jobSeal
 */
import crypto from 'node:crypto';
import { canonicalJson } from '../../../storage/canonicalJson.js';
import tokenStorageService from '../../TokenStorageService.js';

/** HKDF info of the sub-key; changing it invalidates every stored job. */
export const JOB_SEAL_INFO = 'ihub/run-job/v1';

/** The code a job ends with when a record does not verify. */
export const JOB_INTEGRITY = 'JOB_INTEGRITY';

/** The kinds of record that are sealed. */
export const SEALED_KINDS = Object.freeze(['head', 'epoch', 'stop', 'answer']);

/** A record that does not verify. */
export class JobIntegrityError extends Error {
  /**
   * @param {string} message
   * @param {Object} [details]
   * @param {string} [details.runId]
   * @param {string} [details.record] - `head`, `epoch` or `stop`
   */
  constructor(message, { runId, record } = {}) {
    super(message);
    this.name = 'JobIntegrityError';
    this.code = JOB_INTEGRITY;
    this.runId = runId;
    this.record = record;
  }
}

/** The installation key cannot be read: no record can be sealed or verified. */
export class JobSealUnavailableError extends Error {
  constructor() {
    super('The encryption key is not loaded; job records can be neither sealed nor verified');
    this.name = 'JobSealUnavailableError';
    this.code = 'JOB_SEAL_UNAVAILABLE';
  }
}

/** The sub-key of an installation key given as 64 hex characters. */
export function deriveJobKey(installationKeyHex) {
  return deriveSealKey(installationKeyHex, JOB_SEAL_INFO);
}

/**
 * The sub-key for one kind of sealed store (`info` names it, HKDF-SHA256) of
 * an installation key given as 64 hex characters.
 *
 * @param {string} installationKeyHex
 * @param {string} info
 * @returns {Buffer}
 */
export function deriveSealKey(installationKeyHex, info) {
  if (typeof installationKeyHex !== 'string' || !/^[0-9a-f]{64}$/i.test(installationKeyHex)) {
    throw new JobSealUnavailableError();
  }
  return Buffer.from(
    crypto.hkdfSync('sha256', Buffer.from(installationKeyHex, 'hex'), Buffer.alloc(0), info, 32)
  );
}

/** The record without its `mac`. */
function unsealed(record) {
  const { mac: _mac, ...rest } = record || {};
  return rest;
}

/**
 * A seal over a key source.
 *
 * @param {Object} [options]
 * @param {() => string|null|undefined} [options.keySource] - The installation key
 *   (64 hex characters); the default reads `TokenStorageService`, which the
 *   server initialises at start
 * @returns {{sign: (kind: string, record: Object) => string,
 *   verify: (kind: string, record: Object) => boolean,
 *   seal: (kind: string, record: Object) => Object}}
 */
export function createJobSeal({ keySource } = {}) {
  return createRecordSeal({ info: JOB_SEAL_INFO, kinds: SEALED_KINDS, keySource });
}

/**
 * A seal for one kind of sealed store: its own sub-key (`info`) and the kinds
 * of record it seals. The job records use {@link createJobSeal}; the events
 * of a chat (`run/events/EventQueue.js`) use their own info.
 *
 * @param {Object} params
 * @param {string} params.info - HKDF info of the sub-key
 * @param {readonly string[]} params.kinds - The kinds of record that are sealed
 * @param {() => string|null|undefined} [params.keySource] - see {@link createJobSeal}
 * @returns {{sign: Function, verify: Function, seal: Function}}
 */
export function createRecordSeal({ info, kinds, keySource }) {
  let derivedFrom = null;
  let derived = null;

  const key = () => {
    const base = typeof keySource === 'function' ? keySource() : defaultKeySource();
    if (!base) throw new JobSealUnavailableError();
    if (base !== derivedFrom) {
      derived = deriveSealKey(base, info);
      derivedFrom = base;
    }
    return derived;
  };

  const sign = (kind, record) => {
    if (!kinds.includes(kind)) throw new TypeError(`Unknown sealed record: ${kind}`);
    return crypto
      .createHmac('sha256', key())
      .update(`${kind}\u0000${canonicalJson(unsealed(record))}`)
      .digest('hex');
  };

  return {
    sign,
    /** The record with its `mac`. */
    seal(kind, record) {
      return { ...unsealed(record), mac: sign(kind, record) };
    },
    /** Whether the record's `mac` is the seal of the rest of it. */
    verify(kind, record) {
      if (!record || typeof record.mac !== 'string' || !/^[0-9a-f]{64}$/.test(record.mac)) {
        return false;
      }
      const expected = Buffer.from(sign(kind, record), 'hex');
      return crypto.timingSafeEqual(expected, Buffer.from(record.mac, 'hex'));
    }
  };
}

/** The installation key as the token storage service holds it, or null. */
function defaultKeySource() {
  return tokenStorageService.encryptionKey || null;
}

/** The process-wide seal over the installation key. */
let defaultSeal = null;
export function getJobSeal() {
  defaultSeal ??= createJobSeal();
  return defaultSeal;
}
