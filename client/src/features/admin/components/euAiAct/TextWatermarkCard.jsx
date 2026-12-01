// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { getAdminApiErrorMessage } from '../../../../api/adminApi';
import { fetchWatermarkDetectors } from '../../../../api/euAiActAdminApi';
import AdminLoadError from '../AdminLoadError';
import DetectorRows from './DetectorRows';
import EuAiActCard from './EuAiActCard';
import PausedNote from './PausedNote';
import { ProvenanceSettingsForm } from './ProvenanceSettingsCard';
import { useEuAiActEnabled } from './EuAiActStateNote';

const SECTION_TITLE = 'text-base font-semibold text-gray-900 dark:text-gray-100';

/**
 * Card "Text watermark": the detector of each model marked "vLLM watermark", with
 * its connection test and self-test, and the thresholds iHub decides with.
 *
 * iHub holds no watermark key: the vLLM server (iFinder's if-vllm image) marks the
 * output with its own key and detects it again. The detection route of a model
 * follows its URL and is decided by the server (`detectorApi`): the image's
 * endpoint next to the model URL, or the iFinder Model Gateway the model's chat
 * goes through. A route is edited in the model editor (its detector URL).
 *
 * @param {Object} props
 * @param {Object[]} [props.statusModels] - `models[]` of the EU AI Act status (last self-test)
 * @param {() => void} [props.onChanged] - Called after a test so the status checks refresh
 */
export default function TextWatermarkCard({ statusModels, onChanged }) {
  // The detector actions are outbound calls that pause while the features are off.
  const euAiActEnabled = useEuAiActEnabled();
  const { t } = useTranslation();
  const [detectors, setDetectors] = useState(null);
  const [error, setError] = useState(null);

  const load = useCallback(async () => {
    try {
      const detectorList = await fetchWatermarkDetectors();
      setDetectors(detectorList.items || []);
      setError(null);
    } catch (err) {
      setError(getAdminApiErrorMessage(err));
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  return (
    <EuAiActCard
      id="text-watermark"
      title={t('admin.euAiAct.textWatermark.title', 'Text watermark')}
      description={t(
        'admin.euAiAct.textWatermark.description',
        'The text watermark of vLLM models: the vLLM server holds the key and marks every answer. Here you check that the watermark is found again, and how strict the decision is.'
      )}
    >
      <div className="space-y-6">
        <div>
          <h3 className={`${SECTION_TITLE} mb-3`}>
            {t('admin.euAiAct.detector.title', 'Detectors and self-test')}
          </h3>
          {!euAiActEnabled && <PausedNote />}
          {/* A failed detector list must not take the thresholds form (and its edits) with it. */}
          {error && !detectors ? (
            <AdminLoadError
              framed={false}
              message={error}
              title={t('admin.euAiAct.textWatermark.loadError', 'Could not load the detectors')}
              action={{ label: t('common.retry', 'Retry'), onClick: load }}
            />
          ) : (
            detectors && (
              <DetectorRows
                detectors={detectors}
                statusModels={statusModels}
                onChanged={onChanged}
              />
            )
          )}
        </div>
        <div className="border-t border-gray-200 dark:border-gray-700 pt-4">
          <h3 className={`${SECTION_TITLE} mb-3`}>
            {t('admin.euAiAct.settings.detection', 'Detection thresholds')}
          </h3>
          <ProvenanceSettingsForm
            section="thresholds"
            hideLegend
            onSaved={onChanged}
            gatewayActive={Boolean(detectors?.some(detector => detector.detectorApi === 'gateway'))}
          />
        </div>
      </div>
    </EuAiActCard>
  );
}
