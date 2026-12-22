// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The checks of the EU AI Act overview page (#3329), as pure functions of a
 * plain context so each is testable without config files or a network.
 *
 * The server decides what a state means and how it is labelled; the client
 * only renders `level`, `messageKey` (+ `params`) and the English `message`
 * fallback. "ok" means "configured as designed", not "legally compliant".
 *
 * Levels: `ok` < `warn` < `error`. Only the watermark chain of a model marked
 * "ihub" can be an `error` (we would claim a mark we do not deliver); a missing
 * hint, a missing statement or an optional feature that is off is a `warn`.
 *
 * @module services/euAiAct/checks
 */
import { SELF_TEST_STATE } from './selfTestStore.js';
import { detectorConfigOf } from '../provenance/watermark/detect.js';

export const LEVEL = Object.freeze({ OK: 'ok', WARN: 'warn', ERROR: 'error' });
const RANK = { ok: 0, warn: 1, error: 2 };

const KEY = 'admin.euAiAct.checks';
const FIX = 'admin.euAiAct.fix';

/** Worst level of a list (ok for an empty list). */
export function worstLevel(levels) {
  return levels.reduce((worst, level) => (RANK[level] > RANK[worst] ? level : worst), LEVEL.OK);
}

function check(id, level, messageKey, message, extra = {}) {
  const { scope = 'platform', modelId, params = {}, fix = null } = extra;
  const result = { id, scope, level, messageKey: `${KEY}.${messageKey}`, message, params, fix };
  if (modelId) result.modelId = modelId;
  return result;
}

const fixModel = modelId => ({
  href: `/admin/models/${encodeURIComponent(modelId)}`,
  labelKey: `${FIX}.openModel`
});
// The model's page opens its "Sync with provider" dialog for a link with `?sync=1`.
const fixModelSync = modelId => ({
  href: `/admin/models/${encodeURIComponent(modelId)}?sync=1`,
  labelKey: `${FIX}.syncModel`
});
// The AI notice and the acknowledgement settings are cards of the EU AI Act page.
const FIX_NOTICE = { href: '/admin/eu-ai-act#ai-notice', labelKey: `${FIX}.openAdvanced` };
const FIX_ACK = { href: '/admin/eu-ai-act#ai-acknowledgement', labelKey: `${FIX}.openAdvanced` };

/** The marking of a model for one kind, normalised. */
export function markingOf(model, kind) {
  const marking = model?.contentMarking?.[kind];
  return marking && ['none', 'provider', 'ihub'].includes(marking.by) ? marking : { by: 'none' };
}

/** Which marking kinds apply to a model (what it can generate). */
export function kindsOf(model) {
  // Read-aloud audio is neither recorded nor marked by iHub, so there is nothing to check.
  // An entity model only finds passages for guardrails: it writes no output.
  if (['transcription', 'tts', 'entities'].includes(model.modelType)) return [];
  const kinds = ['text'];
  if (model.supportsImageGeneration) kinds.push('image');
  return kinds;
}

/**
 * Platform-level checks.
 *
 * @param {Object} ctx
 * @param {Object} ctx.platform
 * @param {{enabled: boolean, enforce: boolean, requiredVersion: number}} ctx.acknowledgements
 * @param {{storeRecords: boolean, retentionDays: number}} ctx.provenance
 */
export function platformChecks({ platform, acknowledgements, provenance }) {
  const out = [];
  out.push(
    check(
      'guardrail.active',
      LEVEL.OK,
      'guardrail.ok',
      'The AI disclosure rule is part of every system prompt. Only the EU AI Act master switch turns it off.'
    )
  );

  const noticeOn = platform?.aiDisclosure?.firstTurnNotice?.enabled !== false;
  out.push(
    noticeOn
      ? check('notice.enabled', LEVEL.OK, 'notice.ok', 'The first-message notice is on.', {
          fix: FIX_NOTICE
        })
      : check('notice.enabled', LEVEL.WARN, 'notice.off', 'The first-message notice is off.', {
          fix: FIX_NOTICE
        })
  );

  if (!acknowledgements.enabled) {
    out.push(
      check(
        'ack.enabled',
        LEVEL.WARN,
        'ack.off',
        'The AI-use acknowledgement is off. It is optional, but it is the evidence that people were told.',
        { fix: FIX_ACK }
      )
    );
  } else {
    out.push(
      check(
        'ack.enabled',
        LEVEL.OK,
        'ack.on',
        'The AI-use acknowledgement is on (version {{requiredVersion}}).',
        {
          params: { requiredVersion: acknowledgements.requiredVersion }
        }
      )
    );
    out.push(
      acknowledgements.enforce
        ? check(
            'ack.enforcement',
            LEVEL.OK,
            'ack.enforced',
            'Messages without a confirmation are refused.'
          )
        : check(
            'ack.enforcement',
            LEVEL.WARN,
            'ack.notEnforced',
            'Enforcement is off: users are asked, but not blocked.',
            { fix: FIX_ACK }
          )
    );
  }

  if (provenance.storeRecords === false) {
    out.push(
      check(
        'provenance.records',
        LEVEL.WARN,
        'provenance.recordsOff',
        'Provenance records are not stored, so "did this exact output come from here?" cannot be answered.'
      )
    );
  } else if (provenance.retentionDays > 0) {
    out.push(
      check(
        'provenance.records',
        LEVEL.OK,
        'provenance.retention',
        'Provenance records are kept {{days}} days.',
        { params: { days: provenance.retentionDays } }
      )
    );
  } else {
    out.push(
      check(
        'provenance.records',
        LEVEL.OK,
        'provenance.retentionForever',
        'Provenance records are kept without a time limit.'
      )
    );
  }
  return out;
}

function nameOf(model) {
  const name = model.name;
  if (name && typeof name === 'object') return name.en || Object.values(name)[0] || model.id;
  return name || model.id;
}

/**
 * The checks of one enabled model.
 *
 * @param {Object} model
 * @param {Object} ctx
 * @param {Object|undefined} ctx.probe - Result of the detector probe
 * @param {{ok: boolean, reason?: string}|undefined} ctx.urlPolicy
 * @param {{state: string}} ctx.selfTest - See `selfTestSummary`
 * @param {string[]} [ctx.providerDeclares] - Kinds the model's provider declares a mark for
 *   that the model does not carry (see `providerMarkingOffer`): the hint then points at the
 *   model's Sync button instead of at a manual entry
 */
export function modelChecks(model, { probe, urlPolicy, selfTest, providerDeclares = [] }) {
  const out = [];
  const modelId = model.id;
  const params = { model: nameOf(model), modelId };
  const base = { scope: 'model', modelId, fix: fixModel(modelId) };

  for (const kind of kindsOf(model)) {
    const marking = markingOf(model, kind);
    const id = `model.marking.${kind}`;
    const p = { ...params, kind };
    if (marking.by === 'ihub') {
      out.push(
        check(id, LEVEL.OK, 'model.markedByIhub', '{{model}}: marked by iHub.', {
          ...base,
          params: p
        })
      );
    } else if (marking.by === 'provider') {
      out.push(
        marking.statementRef
          ? check(
              id,
              LEVEL.OK,
              'model.markedByProvider',
              '{{model}} ({{kind}}): the provider marks the output; statement on file.',
              { ...base, params: p }
            )
          : check(
              id,
              LEVEL.WARN,
              'model.statementMissing',
              '{{model}} ({{kind}}): marked by the provider, but no statement is referenced.',
              { ...base, params: p }
            )
      );
    } else if (providerDeclares.includes(kind)) {
      // The provider marks this model's output and the model does not say so yet:
      // "Sync with provider" on the model's page offers the declaration for review.
      out.push(
        check(
          id,
          LEVEL.WARN,
          'model.markingAvailable',
          '{{model}} ({{kind}}): the provider declares a mark for this model, but the model does not say so. Sync with the provider to review it.',
          { ...base, params: p, fix: fixModelSync(modelId) }
        )
      );
    } else {
      out.push(
        check(
          id,
          LEVEL.WARN,
          'model.notMarked',
          '{{model}} ({{kind}}): output is not marked. This is a hint, nothing is blocked.',
          { ...base, params: p }
        )
      );
    }
  }

  if (markingOf(model, 'text').by === 'ihub') {
    out.push(...watermarkChecks(model, { probe, urlPolicy, selfTest, base, params }));
  }
  return out;
}

/**
 * Why a detector refused the probe, worded by whether the probe carried the
 * model's API key: a refusal without one is not a rejected key.
 */
function unauthorizedText(probe, detector) {
  if (probe.keySent) {
    return [
      'watermark.detectorUnauthorized',
      "{{model}}: the detector rejected the model's API key."
    ];
  }
  if (detector.sendModelKey) {
    return [
      'watermark.detectorUnauthorizedNoModelKey',
      '{{model}}: the detector asks for authentication, but the model has no API key to send.'
    ];
  }
  return [
    'watermark.detectorUnauthorizedNoKey',
    "{{model}}: the detector asks for authentication, but iHub sends the model's API key only to the model URL's own host."
  ];
}

/** The text of a failed self-test, by its recorded diagnosis. */
const SELF_TEST_FAILURE_TEXTS = {
  detector_unreachable: [
    'watermark.selfTestUnreachable',
    '{{model}}: the last self-test failed: the detector did not answer.'
  ],
  not_applied: [
    'watermark.selfTestNotApplied',
    '{{model}}: the last self-test failed: iHub did not request a watermark for the sample text.'
  ],
  default: [
    'watermark.selfTestFailed',
    '{{model}}: the last self-test failed: the watermark was not found in the sample text.'
  ]
};

/**
 * The watermark chain of a model marked by iHub: its detection endpoint and the
 * last self-test.
 */
function watermarkChecks(model, { probe, urlPolicy, selfTest, base, params }) {
  const out = [];

  // The watermark chain: detector, self-test. The vLLM server holds the key; iHub
  // proves the chain by finding the mark again. Errors: we must not claim marking
  // we do not deliver.
  const detector = detectorConfigOf(model);

  const detectorId = 'model.watermark.detector';
  const stId = 'model.watermark.selftest';
  const stFix = { href: '/admin/eu-ai-act#text-watermark', labelKey: `${FIX}.runSelfTest` };
  const stBase = { ...base, fix: stFix, params };
  const selfTestFailed = () => {
    // Name what failed: a detector that did not answer or a mark that was not
    // requested is no "watermark not found".
    const [key, text] =
      SELF_TEST_FAILURE_TEXTS[selfTest?.diagnosis] || SELF_TEST_FAILURE_TEXTS.default;
    return check(stId, LEVEL.ERROR, key, text, stBase);
  };

  if (!detector.detectorUrl) {
    // The output is still watermarked; only "is this text ours?" cannot detect
    // it. A hint, not a failure. The self-test needs a detector to run, so only
    // a failure it already recorded is still reported.
    out.push(
      check(
        detectorId,
        LEVEL.WARN,
        'watermark.detectorNotSet',
        '{{model}}: no detector URL. Verify cannot detect the watermark and the self-test cannot run.',
        { ...base, params }
      )
    );
    if (selfTest?.state === SELF_TEST_STATE.FAILED) out.push(selfTestFailed());
    return out;
  }
  if (urlPolicy?.ok === false) {
    out.push(
      check(
        detectorId,
        LEVEL.ERROR,
        'watermark.detectorUrlRefused',
        '{{model}}: the detector URL is not allowed: {{reason}}',
        {
          ...base,
          params: { ...params, reason: urlPolicy.reason }
        }
      )
    );
  } else if (!probe || probe.error === 'not_configured') {
    out.push(
      check(
        detectorId,
        LEVEL.WARN,
        'watermark.detectorNotChecked',
        '{{model}}: the detection endpoint could not be checked.',
        { ...base, params }
      )
    );
  } else if (probe.error === 'timeout') {
    // The page's probe waits 3 s; a gateway that waits for its own detectors may
    // need longer. Not answering in time is no proof of a dead detector.
    out.push(
      check(
        detectorId,
        LEVEL.WARN,
        'watermark.detectorSlow',
        '{{model}}: the detector did not answer within the 3 s of this check. Test the connection to wait longer.',
        { ...base, params: { ...params, checkedAt: probe.checkedAt } }
      )
    );
  } else if (!probe.reachable) {
    out.push(
      check(
        detectorId,
        LEVEL.ERROR,
        'watermark.detectorUnreachable',
        '{{model}}: the detector did not answer ({{reason}}).',
        {
          ...base,
          params: { ...params, reason: probe.error || 'network', checkedAt: probe.checkedAt }
        }
      )
    );
  } else if (!probe.authenticated) {
    out.push(
      check(detectorId, LEVEL.ERROR, ...unauthorizedText(probe, detector), { ...base, params })
    );
  } else if (!probe.contractValid) {
    out.push(
      check(
        detectorId,
        LEVEL.ERROR,
        'watermark.detectorContract',
        '{{model}}: the detector answered, but not in the expected format.',
        { ...base, params }
      )
    );
  } else {
    out.push(
      check(
        detectorId,
        LEVEL.OK,
        'watermark.detectorOk',
        '{{model}}: the detector answered in {{latencyMs}} ms.',
        {
          ...base,
          fix: null,
          params: { ...params, latencyMs: probe.latencyMs, checkedAt: probe.checkedAt }
        }
      )
    );
  }

  switch (selfTest?.state) {
    case SELF_TEST_STATE.PASSED:
      out.push(
        check(
          stId,
          LEVEL.OK,
          'watermark.selfTestPassed',
          '{{model}}: the self-test found the watermark.',
          { ...stBase, fix: null }
        )
      );
      break;
    case SELF_TEST_STATE.FAILED:
      out.push(selfTestFailed());
      break;
    case SELF_TEST_STATE.INCONCLUSIVE:
      out.push(
        check(
          stId,
          LEVEL.WARN,
          'watermark.selfTestInconclusive',
          '{{model}}: the last self-test was inconclusive (text too short). Run it again.',
          stBase
        )
      );
      break;
    case SELF_TEST_STATE.STALE:
      out.push(
        check(
          stId,
          LEVEL.WARN,
          'watermark.selfTestStale',
          '{{model}}: the detection route changed since the last self-test. Run it again.',
          stBase
        )
      );
      break;
    default:
      out.push(
        check(
          stId,
          LEVEL.WARN,
          'watermark.selfTestNever',
          '{{model}}: the self-test has not been run.',
          stBase
        )
      );
  }
  return out;
}
