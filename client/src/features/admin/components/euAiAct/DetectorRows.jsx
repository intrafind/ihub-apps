// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import Icon from '../../../../shared/components/Icon';
import { getAdminApiErrorMessage } from '../../../../api/adminApi';
import { runWatermarkSelfTest, testWatermarkDetector } from '../../../../api/euAiActAdminApi';
import CheckStatus from './CheckStatus';
import { BUTTON_SECONDARY } from './styles';
import { useEuAiActEnabled } from './EuAiActStateNote';

/**
 * The detection route of a row, as the server decided it from the model URL: the
 * iFinder Model Gateway the model's chat goes through, or the model's vLLM image.
 */
function detectorApiLabel(t, detector) {
  if (detector.detectorApi === 'gateway') {
    return t(
      'admin.euAiAct.detector.apiGateway',
      'iFinder Model Gateway (all detectors configured there)'
    );
  }
  return t('admin.euAiAct.detector.apiModel', 'Model image (holds the keys)');
}

/**
 * What a detector row authenticates with: the model's own API key, which the
 * server sends only to the model URL's own origin.
 */
function credentialLabel(t, detector) {
  if (detector.sendsModelKey) {
    return t('admin.euAiAct.detector.credentialModel', "The model's API key");
  }
  return t(
    'admin.euAiAct.detector.credentialNotSent',
    "None: the model's API key goes only to the model URL's own host."
  );
}

/** "No watermark found", worded for the route that looked for it. */
function notFoundText(t, detectorApi) {
  if (detectorApi === 'gateway') {
    return t(
      'admin.euAiAct.selfTest.notFoundGateway',
      "Failed: the iFinder Model Gateway found no watermark in the sample text. The model image probably runs without a key file, or none of the gateway's detectors knows its key. Check the image's watermark configuration and the gateway's detectors, then run the test again."
    );
  }
  return t(
    'admin.euAiAct.selfTest.notFoundModel',
    "Failed: the model image's detector found no watermark in the sample text. The image probably runs without a key file, or detects with another key than it generated with. Check the image's watermark configuration and run the test again."
  );
}

/**
 * Self-test diagnosis -> level and sentence. Never over-claims.
 *
 * @param {{diagnosis: string, scoredTokens?: number, matchedKeyLabel?: string,
 *   reason?: string}} result - The answer of `_self-test`
 * @param {Function} t
 * @param {'model'|'gateway'} detectorApi - The route of the row
 * @returns {{level: 'ok'|'warn'|'error', text: string}}
 */
function describeSelfTest(result, t, detectorApi) {
  const n = result.scoredTokens ?? 0;
  switch (result.diagnosis) {
    case 'watermark_found':
      return {
        level: 'ok',
        text: t(
          'admin.euAiAct.selfTest.watermarkFound',
          'Passed: the detector found the watermark of the key {{label}} ({{n}} tokens scored).',
          { label: result.matchedKeyLabel || '-', n }
        )
      };
    case 'no_watermark_found':
      return { level: 'error', text: notFoundText(t, detectorApi) };
    case 'too_short':
      return {
        level: 'warn',
        text: t(
          'admin.euAiAct.selfTest.tooShort',
          'Inconclusive: the sample text was too short ({{n}} tokens scored). Run the test again.',
          { n }
        )
      };
    case 'detector_unreachable':
      return {
        level: 'error',
        text: t(
          'admin.euAiAct.selfTest.unreachable',
          'Failed: the detector could not be reached or rejected the request. Use "Test connection" for details.'
        )
      };
    case 'not_applied':
      return {
        level: 'error',
        text: t(
          'admin.euAiAct.selfTest.notApplied',
          'Failed: the model did not apply the watermark to the sample ({{reason}}).',
          { reason: result.reason || '-' }
        )
      };
    default:
      return {
        level: 'warn',
        text: t(
          'admin.euAiAct.selfTest.unknown',
          'The self-test ended without a known result ({{diagnosis}}).',
          { diagnosis: result.diagnosis || '-' }
        )
      };
  }
}

/**
 * The word for the state of the last self-test (`selfTest.state` of the status).
 * `stale` means the detection route changed since the test.
 *
 * @param {Function} t
 * @param {'passed'|'failed'|'inconclusive'|'stale'|string} state
 * @returns {string}
 */
function selfTestStateLabel(t, state) {
  switch (state) {
    case 'passed':
      return t('admin.euAiAct.selfTest.state.passed', 'Passed');
    case 'failed':
      return t('admin.euAiAct.selfTest.state.failed', 'Failed');
    case 'inconclusive':
      return t('admin.euAiAct.selfTest.state.inconclusive', 'Inconclusive');
    case 'stale':
      return t('admin.euAiAct.selfTest.state.stale', 'Outdated (detection route changed)');
    default:
      return state;
  }
}

/** Why the detector refused the test, by whether the call carried the model's API key. */
function unauthorizedText(t, result, sendsModelKey) {
  if (result.keySent ?? sendsModelKey) {
    return t('admin.euAiAct.test.unauthorized', "The detector rejected the model's API key.");
  }
  if (sendsModelKey) {
    return t(
      'admin.euAiAct.test.unauthorizedNoModelKey',
      'The detector asks for authentication, but the model has no API key to send.'
    );
  }
  return t(
    'admin.euAiAct.test.unauthorizedNoKey',
    "The detector asks for authentication, but $t(product.nameShort) sends the model's API key only to the model URL's own host."
  );
}

function describeConnection(result, t, sendsModelKey = true) {
  if (!result.reachable) {
    return {
      level: 'error',
      text: t('admin.euAiAct.test.unreachable', 'The detector did not answer ({{reason}}).', {
        reason: result.error || 'network'
      })
    };
  }
  if (!result.authenticated) {
    return { level: 'error', text: unauthorizedText(t, result, sendsModelKey) };
  }
  if (!result.contractValid) {
    return {
      level: 'error',
      text: t(
        'admin.euAiAct.test.contract',
        'The detector answered, but not in the expected format.'
      )
    };
  }
  return {
    level: 'ok',
    text: t('admin.euAiAct.test.ok', 'The detector answered in {{ms}} ms.', {
      ms: result.latencyMs
    })
  };
}

function DetectorRow({ detector, modelStatus, onChanged }) {
  const { t } = useTranslation();
  const [busy, setBusy] = useState(null); // 'test' | 'selfTest' | null
  // The detector actions are outbound calls that only serve the EU AI Act measures.
  const paused = !useEuAiActEnabled();
  const [outcome, setOutcome] = useState(null);
  const modelId = detector.modelId;

  const run = async (kind, call, describe) => {
    setBusy(kind);
    setOutcome(null);
    try {
      const result = await call(modelId);
      setOutcome(describe(result, t));
    } catch (error) {
      setOutcome({ level: 'error', text: getAdminApiErrorMessage(error) });
    } finally {
      setBusy(null);
      onChanged?.();
    }
  };

  const last = modelStatus?.selfTest;
  const lastText =
    !last || last.state === 'never'
      ? t('admin.euAiAct.selfTest.never', 'Not run yet')
      : selfTestStateLabel(t, last.state) +
        (last.at ? ` (${new Date(last.at).toLocaleDateString()})` : '');

  return (
    <li className="border-t border-dashed border-gray-200 dark:border-gray-700 pt-4 first:border-t-0 first:pt-0">
      <h4 className="text-sm font-semibold text-gray-900 dark:text-gray-100">{modelId}</h4>
      <dl className="mt-2 grid grid-cols-1 sm:grid-cols-[10rem_1fr] gap-x-4 gap-y-1 text-sm">
        <dt className="text-gray-600 dark:text-gray-400">
          {t('admin.euAiAct.detector.api', 'Detector')}
        </dt>
        <dd className="text-gray-900 dark:text-gray-100">{detectorApiLabel(t, detector)}</dd>
        <dt className="text-gray-600 dark:text-gray-400">
          {t('admin.euAiAct.detector.url', 'Detector URL')}
        </dt>
        <dd className="text-gray-900 dark:text-gray-100 break-all font-mono text-xs">
          {detector.detectorUrl || t('admin.euAiAct.detector.notSet', 'Not set')}
          {detector.urlPolicyProblem && (
            <span className="block font-sans text-red-700 dark:text-red-300">
              {detector.urlPolicyProblem}
            </span>
          )}
        </dd>
        <dt className="text-gray-600 dark:text-gray-400">
          {t('admin.euAiAct.detector.credential', 'Credential')}
        </dt>
        <dd className="text-gray-900 dark:text-gray-100">{credentialLabel(t, detector)}</dd>
        <dt className="text-gray-600 dark:text-gray-400">
          {t('admin.euAiAct.detector.lastSelfTest', 'Last self-test')}
        </dt>
        <dd className="text-gray-900 dark:text-gray-100">{lastText}</dd>
      </dl>
      <div className="mt-3 flex flex-wrap items-center gap-2">
        <Link to={`/admin/models/${encodeURIComponent(modelId)}`} className={BUTTON_SECONDARY}>
          {t('admin.euAiAct.detector.edit', 'Edit detector settings')}
          <span className="sr-only"> {modelId}</span>
        </Link>
        <button
          type="button"
          disabled={Boolean(busy) || paused}
          onClick={() =>
            run('test', testWatermarkDetector, (result, tr) =>
              describeConnection(result, tr, detector.sendsModelKey !== false)
            )
          }
          className={BUTTON_SECONDARY}
        >
          {t('admin.euAiAct.detector.test', 'Test connection')}
          <span className="sr-only"> {modelId}</span>
        </button>
        <button
          type="button"
          disabled={Boolean(busy) || paused}
          aria-busy={busy === 'selfTest'}
          onClick={() =>
            run('selfTest', runWatermarkSelfTest, (result, tr) =>
              describeSelfTest(result, tr, detector.detectorApi)
            )
          }
          className={BUTTON_SECONDARY}
        >
          <Icon
            name={busy === 'selfTest' ? 'refresh' : 'shield-check'}
            size="sm"
            className={busy === 'selfTest' ? 'animate-spin motion-reduce:animate-none' : ''}
          />
          {t('admin.euAiAct.selfTest.run', 'Run self-test')}
          <span className="sr-only"> {modelId}</span>
        </button>
        <span className="text-xs text-gray-600 dark:text-gray-400">
          {t('admin.euAiAct.selfTest.cost', 'Uses about 400 tokens.')}
        </span>
      </div>
      <div role="status" aria-live="polite" className="mt-3">
        {busy === 'selfTest' && (
          <p className="text-sm text-gray-700 dark:text-gray-300">
            {t(
              'admin.euAiAct.selfTest.running',
              'Generating sample text and checking the detector. This can take up to a minute…'
            )}
          </p>
        )}
        {busy === 'test' && (
          <p className="text-sm text-gray-700 dark:text-gray-300">
            {t('admin.euAiAct.test.running', 'Testing the connection…')}
          </p>
        )}
        {outcome && (
          <div className="flex flex-wrap items-start gap-2">
            <CheckStatus level={outcome.level} />
            <p className="text-sm text-gray-900 dark:text-gray-100 flex-1 min-w-0">
              {outcome.text}
            </p>
          </div>
        )}
      </div>
    </li>
  );
}

/**
 * The per-model detection route with "Test connection" and "Run self-test". The
 * route follows the model URL; its only setting, an optional detector URL, is
 * edited in the model editor.
 */
export default function DetectorRows({ detectors, statusModels, onChanged }) {
  const { t } = useTranslation();
  if (!detectors.length) {
    return (
      <p className="text-sm text-gray-700 dark:text-gray-300">
        {t(
          'admin.euAiAct.detector.none',
          'No model is marked "vLLM watermark". Set Output marking on a vLLM model to use the watermark.'
        )}
      </p>
    );
  }
  return (
    <ul className="space-y-4">
      {detectors.map(detector => (
        <DetectorRow
          key={detector.modelId}
          detector={detector}
          modelStatus={statusModels?.find(model => model.modelId === detector.modelId)}
          onChanged={onChanged}
        />
      ))}
    </ul>
  );
}
