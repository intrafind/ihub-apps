// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Admin API of the watermark detectors (#3331): list, connectivity test and
 * end-to-end self-test. The admin overview page (#3329) consumes these.
 *
 * @module routes/admin/watermarkDetectors
 */
import { requireEuAiActEnabled } from '../../services/euAiAct/conformity.js';
import configCache from '../../configCache.js';
import { adminAuth } from '../../middleware/adminAuth.js';
import { buildServerPath } from '../../utils/basePath.js';
import { ServiceError } from '../../utils/ServiceError.js';
import { logAudit } from '../../services/AuditLogService.js';
import llmClient from '../../services/loop/LLMClient.js';
import { getActiveKeyId } from '../../services/provenance/watermark/activeKeySnapshot.js';
import {
  detectorConfigOf,
  listDetectorConfigs
} from '../../services/provenance/watermark/detect.js';
import { checkDetectorUrl } from '../../services/provenance/watermark/detectorUrlPolicy.js';
import { recordSelfTest } from '../../services/euAiAct/selfTestStore.js';
import { pingDetector, runSelfTest } from '../../services/provenance/watermark/selfTest.js';

function findIhubModel(modelId) {
  const model = (configCache.getModels(true)?.data || []).find(item => item.id === modelId);
  if (!model || model.contentMarking?.text?.by !== 'ihub') {
    throw new ServiceError('NOT_FOUND', 'No model marked by iHub with this id');
  }
  return model;
}

export default function registerAdminWatermarkDetectorRoutes(app) {
  const base = '/api/admin/eu-ai-act/watermark-detectors';

  /**
   * @swagger
   * /api/admin/eu-ai-act/watermark-detectors:
   *   get:
   *     summary: List the detector settings of every model marked by iHub
   *     description: Static configuration; no network call and no key.
   *     tags: [Admin - Watermark]
   *     responses:
   *       200:
   *         description: "`{ items: [{ modelId, keyHolder, detectorApi: ihub|model|gateway, detectorUrl, tokenizer, algorithm, prf, contextWidth, credentialRef, hasActiveKey, urlPolicyOk, urlPolicyProblem? }], nextCursor: null }`"
   */
  app.get(buildServerPath(base), adminAuth, async (req, res) => {
    const configs = listDetectorConfigs({ includeDisabled: true });
    const hasActiveKey = Boolean(getActiveKeyId());
    const items = [];
    for (const config of configs) {
      const item = {
        modelId: config.modelId,
        keyHolder: config.keyHolder,
        detectorApi: config.api,
        detectorUrl: config.detectorUrl,
        tokenizer: config.tokenizer,
        algorithm: config.algorithm,
        prf: config.prf,
        contextWidth: config.contextWidth,
        credentialRef: config.credentialRef,
        hasActiveKey,
        urlPolicyOk: false
      };
      if (!config.detectorUrl) {
        item.urlPolicyProblem = 'No detector URL is configured';
      } else {
        const check = await checkDetectorUrl(config.detectorUrl);
        item.urlPolicyOk = check.ok;
        if (!check.ok) item.urlPolicyProblem = check.reason;
      }
      items.push(item);
    }
    res.json({ items, nextCursor: null });
  });

  /**
   * @swagger
   * /api/admin/eu-ai-act/watermark-detectors/{modelId}/_test:
   *   post:
   *     summary: Test the connection to a model's detector
   *     description: >-
   *       Calls the detector with a fixed sentence (a detector of iHub's contract also gets a
   *       throwaway random key; a model image or Model Gateway holds its own keys), so URL,
   *       TLS, token and response contract are checked without sending a real key. "Not
   *       reachable" is a result, not an error.
   *     tags: [Admin - Watermark]
   *     responses:
   *       200: { description: "`{ reachable, authenticated, contractValid, latencyMs, error? }`" }
   *       404: { description: No such model }
   *       403: { description: The EU AI Act features are switched off (FEATURE_DISABLED) }
   *       409: { description: No detector URL or credential configured }
   */
  app.post(
    buildServerPath(`${base}/:modelId/_test`),
    adminAuth,
    requireEuAiActEnabled('watermark'),
    async (req, res) => {
      const model = findIhubModel(req.params.modelId);
      res.json(await pingDetector(model));
    }
  );

  /**
   * @swagger
   * /api/admin/eu-ai-act/watermark-detectors/{modelId}/_self-test:
   *   post:
   *     summary: Generate text with the model and detect it with all keys
   *     description: >-
   *       One real generation (about 350 words, temperature 1). Admin only, no retries.
   *       Tells whether iHub and vLLM agree on the key or, for a key held by the model
   *       image, whether the image or the Model Gateway found the watermark.
   *     tags: [Admin - Watermark]
   *     responses:
   *       200:
   *         description: "`{ ok, diagnosis: keys_match|matches_retired_key|watermark_found|no_watermark_found|too_short|detector_unreachable|not_applied|no_keys, status, matchedKeyId?, matchedKeyLabel?, scoredTokens, pValue? }`"
   *       404: { description: No such model }
   *       403: { description: The EU AI Act features are switched off (FEATURE_DISABLED) }
   *       409: { description: No detector URL or credential configured }
   */
  app.post(
    buildServerPath(`${base}/:modelId/_self-test`),
    adminAuth,
    requireEuAiActEnabled('watermark'),
    async (req, res) => {
      const model = findIhubModel(req.params.modelId);
      // The overview page (#3329) shows the last result and marks it outdated after a
      // change of the key, the key holder or the detection route. Captured before the
      // generation, so a change during the test does not count as tested. A model
      // whose image holds the key does not depend on iHub's keys.
      const tested = detectorConfigOf(model);
      const modelHeld = tested?.keyHolder === 'model';
      const activeKeyId = modelHeld ? null : getActiveKeyId();
      const result = await runSelfTest(model, { llmClient, user: req.user });
      await recordSelfTest(model.id, result, {
        activeKeyId,
        keyHolder: modelHeld ? 'model' : 'ihub',
        detector: tested ? { api: tested.api, url: tested.detectorUrl } : null
      });
      await logAudit({
        req,
        action: 'execute',
        resource: 'watermarkDetector',
        resourceId: model.id,
        summary: `Watermark self-test of ${model.id}: ${result.diagnosis}`,
        details: {
          diagnosis: result.diagnosis,
          matchedKeyId: result.matchedKeyId,
          matchedKeyLabel: result.matchedKeyLabel
        }
      });
      res.json(result);
    }
  );
}
