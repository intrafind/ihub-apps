// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import AnnouncedError from '../../../shared/components/AnnouncedError';
import Button from '../../../shared/components/Button';
import Icon from '../../../shared/components/Icon';

/**
 * A button that fetches a file.
 *
 * @param {Object} props
 * @param {() => Promise<void>} props.onDownload
 * @param {string} [props.name] - Of the file, for a button in a table of many.
 */
function DownloadButton({ onDownload, name, variant = 'secondary', size, children }) {
  const { t } = useTranslation();
  const [state, setState] = useState('idle');
  const run = async () => {
    setState('loading');
    try {
      await onDownload();
      setState('idle');
    } catch {
      setState('failed');
    }
  };
  return (
    <>
      <Button
        variant={variant}
        size={size}
        loading={state === 'loading'}
        onClick={run}
        aria-label={name && t('accessibilityRepair.table.downloadNamed', { name })}
      >
        {state !== 'loading' && <Icon name="download" size="sm" />}
        {children}
      </Button>
      {state === 'failed' && <AnnouncedError message={t('accessibilityRepair.downloadFailed')} />}
    </>
  );
}

export default DownloadButton;
