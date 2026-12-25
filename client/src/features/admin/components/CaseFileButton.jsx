// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { fetchAdminCaseFile } from '../../../api/adminApi';
import { useAnnounce } from '../../../shared/announce/AnnouncerProvider';
import { saveCaseFile } from '../../../utils/caseFile';
import { SECONDARY_BUTTON_CLASS } from './formStyles';

/**
 * Saves a run as a case file without texts (`docs/case-files.md`): Admin → Runs
 * and Admin → Feedback.
 *
 * @param {{runId: string}} props
 * @returns {JSX.Element}
 */
export default function CaseFileButton({ runId }) {
  const { t } = useTranslation();
  const announce = useAnnounce();
  const [state, setState] = useState('idle');

  const errorTexts = {
    missing: t('admin.caseFile.missing', 'iHub kept no record of this run.'),
    failed: t('caseFile.failed', 'The file could not be created. Please try again.')
  };
  const fail = kind => {
    setState(kind);
    announce(errorTexts[kind]);
  };

  const save = async () => {
    setState('busy');
    try {
      if (saveCaseFile(await fetchAdminCaseFile(runId))) setState('idle');
      else fail('failed');
    } catch (error) {
      fail(error?.code === 'EVIDENCE_NOT_RECORDED' ? 'missing' : 'failed');
    }
  };

  return (
    <div className="flex flex-wrap items-center gap-2">
      <button
        type="button"
        className={SECONDARY_BUTTON_CLASS}
        disabled={state === 'busy'}
        onClick={save}
        title={t(
          'admin.caseFile.hint',
          'A file for support with the steps, times and errors, without any text of the chat'
        )}
      >
        {t('admin.caseFile.save', 'Save case file')}
      </button>
      {errorTexts[state] && (
        <span className="text-sm text-red-700 dark:text-red-300">{errorTexts[state]}</span>
      )}
    </div>
  );
}
