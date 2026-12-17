// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The seal of an admin workflow trigger's owner snapshot.
 *
 * A trigger of an admin workflow runs as the admin who set it, and the
 * snapshot of that admin lives in the workflow's file (`trigger.owner`). Files
 * reach `contents/workflows/` by other ways than the admin save route: the
 * marketplace installer, a copied or restored file, a hand edit. A snapshot
 * that came that way must not make a run act as whoever it names.
 *
 * So the save route seals the snapshot: an HMAC-SHA256 (`owner.mac`) over the
 * workflow id, the trigger id and the snapshot, with a sub-key derived
 * (HKDF-SHA256, info `ihub/workflow-trigger-owner/v1`) from the installation's
 * encryption key. A snapshot that does not verify is not an owner: the trigger
 * runs as the non-privileged `system` principal, as one without an owner
 * does, until an admin saves it.
 *
 * @module services/workflow/triggers/ownerSeal
 */
import crypto from 'node:crypto';
import { canonicalJson } from '../../../storage/canonicalJson.js';
import tokenStorageService from '../../TokenStorageService.js';

/** HKDF info of the sub-key; changing it unseals every stored owner. */
export const OWNER_SEAL_INFO = 'ihub/workflow-trigger-owner/v1';

let keySourceForTests = null;
let derivedFrom = null;
let derived = null;

function key() {
  const base =
    typeof keySourceForTests === 'function'
      ? keySourceForTests()
      : tokenStorageService.encryptionKey || null;
  if (typeof base !== 'string' || !/^[0-9a-f]{64}$/i.test(base)) return null;
  if (base !== derivedFrom) {
    derived = Buffer.from(
      crypto.hkdfSync('sha256', Buffer.from(base, 'hex'), Buffer.alloc(0), OWNER_SEAL_INFO, 32)
    );
    derivedFrom = base;
  }
  return derived;
}

function sign(owner, workflowId, triggerId) {
  const secret = key();
  if (!secret) return null;
  const { mac: _mac, ...rest } = owner || {};
  return crypto
    .createHmac('sha256', secret)
    .update(`${workflowId}\u0000${triggerId}\u0000${canonicalJson(rest)}`)
    .digest('hex');
}

/**
 * The owner snapshot with its seal. Without a loaded key it stays unsealed
 * (and so runs as `system`).
 *
 * @param {Object} owner
 * @param {string} workflowId
 * @param {string} triggerId
 * @returns {Object}
 */
export function sealTriggerOwner(owner, workflowId, triggerId) {
  const { mac: _mac, ...rest } = owner || {};
  const mac = sign(rest, String(workflowId), String(triggerId));
  return mac ? { ...rest, mac } : rest;
}

/**
 * Whether an owner snapshot was sealed by this installation for this trigger.
 *
 * @param {Object} owner
 * @param {string} workflowId
 * @param {string} triggerId
 * @returns {boolean}
 */
export function isTriggerOwnerSealed(owner, workflowId, triggerId) {
  if (!owner || typeof owner.mac !== 'string' || !/^[0-9a-f]{64}$/.test(owner.mac)) return false;
  const expected = sign(owner, String(workflowId), String(triggerId));
  if (!expected) return false;
  return crypto.timingSafeEqual(Buffer.from(expected, 'hex'), Buffer.from(owner.mac, 'hex'));
}

/** Tests: the installation key to seal with (64 hex characters), or null for the real one. */
export function setOwnerSealKeyForTests(hex) {
  keySourceForTests = hex == null ? null : () => hex;
  derivedFrom = null;
  derived = null;
}
