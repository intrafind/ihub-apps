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
   *         description: "`{ items: [{ modelId, detectorApi: model|gateway, detectorUrl, sendsModelKey, urlPolicyOk, urlPolicyProblem? }], nextCursor: null }`"
   */
  app.get(buildServerPath(base), adminAuth, async (req, res) => {
    const configs = listDetectorConfigs({ includeDisabled: true });
    const items = [];
    for (const config of configs) {
      const item = {
        modelId: config.modelId,
        detectorApi: config.api,
        detectorUrl: config.detectorUrl,
        sendsModelKey: config.sendModelKey,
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
   *       Calls the model's detection endpoint (its if-vllm image, or the Model Gateway its
   *       chat goes through) with a fixed sentence, so URL, TLS, authentication and response
   *       contract are checked. The model's API key goes along only when the endpoint is on
   *       the model URL's origin; a `detectorUrl` elsewhere is called without it. "Not
   *       reachable" is a result, not an error.
   *     tags: [Admin - Watermark]
   *     responses:
   *       200: { description: "`{ reachable, authenticated, contractValid, keySent, latencyMs, error? }`" }
   *       404: { description: No such model }
   *       403: { description: The EU AI Act features are switched off (FEATURE_DISABLED) }
   *       409: { description: No detection endpoint can be derived }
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
   *     summary: Generate text with the model and detect its watermark
   *     description: >-
   *       One real generation (about 350 words, temperature 1). Admin only, no retries.
   *       Tells whether the model's detection endpoint (its if-vllm image, or the Model
   *       Gateway its chat goes through) found the watermark, and with which key file.
   *     tags: [Admin - Watermark]
   *     responses:
   *       200:
   *         description: "`{ ok, diagnosis: watermark_found|no_watermark_found|too_short|detector_unreachable|not_applied, status, matchedKeyLabel?, scoredTokens, pValue? }`"
   *       404: { description: No such model }
   *       403: { description: The EU AI Act features are switched off (FEATURE_DISABLED) }
   *       409: { description: No detection endpoint can be derived }
   */
  app.post(
    buildServerPath(`${base}/:modelId/_self-test`),
    adminAuth,
    requireEuAiActEnabled('watermark'),
    async (req, res) => {
      const model = findIhubModel(req.params.modelId);
      // The overview page (#3329) shows the last result and marks it outdated after a
      // change of the detection route. Captured before the generation, so a change
      // during the test does not count as tested.
      const tested = detectorConfigOf(model);
      const result = await runSelfTest(model, { llmClient, user: req.user });
      await recordSelfTest(model.id, result, {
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
          matchedKeyLabel: result.matchedKeyLabel
        }
      });
      res.json(result);
    }
  );
}
