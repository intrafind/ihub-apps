// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { makeAdminApiCall } from './adminApi';

/**
 * Calls of the EU AI Act overview page. Thin wrappers over `makeAdminApiCall`;
 * the detector endpoints belong to the text watermark feature, the verification
 * endpoint to provenance. iHub holds no watermark key, so there is no key endpoint.
 */

/** The configuration check (`refresh` probes the detectors again). */
export async function fetchEuAiActStatus({ refresh = false } = {}) {
  const response = await makeAdminApiCall(
    `/admin/eu-ai-act/status${refresh ? '?refresh=true' : ''}`
  );
  return response.data;
}

/**
 * @returns {Promise<{items: Array<{modelId: string, detectorApi: 'model'|'gateway',
 *   detectorUrl: string|null, sendsModelKey: boolean, urlPolicyOk: boolean,
 *   urlPolicyProblem?: string}>}>} Static detector settings per "ihub" model.
 */
export async function fetchWatermarkDetectors() {
  const response = await makeAdminApiCall('/admin/eu-ai-act/watermark-detectors');
  return response.data;
}

export async function testWatermarkDetector(modelId) {
  const response = await makeAdminApiCall(
    `/admin/eu-ai-act/watermark-detectors/${encodeURIComponent(modelId)}/_test`,
    { method: 'POST' }
  );
  return response.data;
}

/** One real generation: costs about 400 tokens. */
export async function runWatermarkSelfTest(modelId) {
  const response = await makeAdminApiCall(
    `/admin/eu-ai-act/watermark-detectors/${encodeURIComponent(modelId)}/_self-test`,
    { method: 'POST' }
  );
  return response.data;
}

/** Look up a text (`{text}`) or hash (`{contentHash}`). */
export async function verifyText(text) {
  const response = await makeAdminApiCall('/eu-ai-act/provenance/_verify', {
    method: 'POST',
    body: { text }
  });
  return response.data;
}

/** Look up an image or audio file (multipart). */
export async function verifyFile(file, kind) {
  const form = new FormData();
  if (kind) form.append('kind', kind);
  form.append('file', file);
  const response = await makeAdminApiCall('/eu-ai-act/provenance/_verify', {
    method: 'POST',
    body: form
  });
  return response.data;
}

/** The master switch record: `{ enabled, valid, changedAt, changedBy, reason, history }`. */
export async function fetchConformity() {
  const response = await makeAdminApiCall('/admin/eu-ai-act/conformity');
  return response.data;
}

/** Switch every EU AI Act feature off. The server records who, when and why. */
export async function disableConformity({ reason }) {
  const response = await makeAdminApiCall('/admin/eu-ai-act/conformity/_disable', {
    method: 'POST',
    body: { reason, acceptResponsibility: true }
  });
  return response.data;
}

/** Switch the features on again; the reason is optional. */
export async function enableConformity({ reason } = {}) {
  const response = await makeAdminApiCall('/admin/eu-ai-act/conformity/_enable', {
    method: 'POST',
    body: reason ? { reason } : {}
  });
  return response.data;
}
