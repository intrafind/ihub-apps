// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { downloadTranslation } from '../../../api/endpoints/documentTranslations';
import Button from '../../../shared/components/Button';
import Icon from '../../../shared/components/Icon';
import AnnouncedError from '../../../shared/components/AnnouncedError';

/** Downloads the translated file. The server writes the last changes into it first. */
function DownloadButton({ record, variant = 'primary' }) {
  const { t } = useTranslation();
  const [state, setState] = useState('idle');

  const download = async () => {
    setState('loading');
    try {
      await downloadTranslation(record);
      setState('idle');
    } catch {
      setState('failed');
    }
  };

  return (
    <>
      <Button variant={variant} loading={state === 'loading'} onClick={download}>
        {state !== 'loading' && <Icon name="download" size="sm" />}
        {t('documentTranslation.download')}
      </Button>
      {state === 'failed' && <AnnouncedError message={t('documentTranslation.downloadFailed')} />}
    </>
  );
}

export default DownloadButton;
