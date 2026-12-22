// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { makeAdminApiCall } from './adminApi.js';

/**
 * Admin API of the content guardrails (`server/routes/admin/guardrails.js`).
 *
 * Reads return the revision of `guardrails.json` (`etag`); a write sends it
 * back as `If-Match`, so a save over another admin's newer change is refused
 * (412) instead of erasing it.
 */

const BASE = '/admin/guardrails';
const enc = encodeURIComponent;

const etagOf = response => response.headers?.etag || response.headers?.ETag || null;
const ifMatch = etag => (etag ? { 'If-Match': etag } : {});

/** @returns {Promise<{items: Object[], etag: string|null}>} Every guardrail, enabled or not. */
export async function fetchGuardrails() {
  const response = await makeAdminApiCall(BASE);
  return {
    items: Array.isArray(response.data?.items) ? response.data.items : [],
    etag: etagOf(response)
  };
}

/** @returns {Promise<{guardrail: Object, etag: string|null}>} */
export async function fetchGuardrail(id) {
  const response = await makeAdminApiCall(`${BASE}/${enc(id)}`);
  return { guardrail: response.data, etag: etagOf(response) };
}

/** @returns {Promise<Array<{templateId: string, guardrail: Object}>>} */
export async function fetchGuardrailTemplates() {
  const response = await makeAdminApiCall('/admin/guardrail-templates');
  return Array.isArray(response.data?.items) ? response.data.items : [];
}

/** @returns {Promise<{guardrail: Object, etag: string|null}>} */
export async function createGuardrail(guardrail, etag) {
  const response = await makeAdminApiCall(BASE, {
    method: 'POST',
    body: guardrail,
    headers: ifMatch(etag)
  });
  return { guardrail: response.data, etag: etagOf(response) };
}

/** @returns {Promise<{guardrail: Object, etag: string|null}>} */
export async function saveGuardrail(id, guardrail, etag) {
  const response = await makeAdminApiCall(`${BASE}/${enc(id)}`, {
    method: 'PUT',
    body: guardrail,
    headers: ifMatch(etag)
  });
  return { guardrail: response.data, etag: etagOf(response) };
}

export async function deleteGuardrail(id, etag) {
  await makeAdminApiCall(`${BASE}/${enc(id)}`, { method: 'DELETE', headers: ifMatch(etag) });
}

/**
 * Run a guardrail (saved or not) over a sample text. Nothing is stored.
 *
 * @returns {Promise<{findings: Array<{kind: string, label?: string, detector: string,
 *   start: number, end: number}>, kinds: Object, verdict: string, failure: string|null,
 *   durationMs: number}>}
 */
export async function testGuardrail(guardrail, text) {
  const response = await makeAdminApiCall(`${BASE}/_test`, {
    method: 'POST',
    body: { guardrail, text }
  });
  return response.data;
}

const MODELS = '/admin/guardrail-entity-models';

/**
 * The entity models of the catalogue and of this installation, with their
 * state (`available`, `installing`, `installed`, `failed`, `missing`).
 *
 * @returns {Promise<Object[]>}
 */
export async function fetchEntityModels() {
  const response = await makeAdminApiCall(MODELS);
  return Array.isArray(response.data?.items) ? response.data.items : [];
}

/** Start downloading a catalogue model; follow its state with {@link fetchEntityModels}. */
export async function installEntityModel(id) {
  await makeAdminApiCall(`${MODELS}/${enc(id)}/_install`, { method: 'POST' });
}

/** Remove an installed model, or forget a failed install. */
export async function removeEntityModel(id) {
  await makeAdminApiCall(`${MODELS}/${enc(id)}`, { method: 'DELETE' });
}
