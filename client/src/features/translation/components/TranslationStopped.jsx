// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { apiErrorI18nKey } from '../../../../../shared/apiErrors.js';
import { startTranslation } from '../../../api/endpoints/documentTranslations';
import Button from '../../../shared/components/Button';
import Icon from '../../../shared/components/Icon';
import { apiErrorMessage } from '../../../utils/apiErrorMessage';
import DeleteLine from './DeleteLine';
import AnnouncedError from '../../../shared/components/AnnouncedError';

/** A translation that did not finish: why, what is kept, and how it goes on. */
function TranslationStopped({ record, onChange, onDelete }) {
  const { t } = useTranslation();
  const [state, setState] = useState({});
  const { done = 0, total = 0 } = record.progress || {};
  const isWanted = record.status === 'cancelled';
  const reason = record.error?.code;

  const goOn = async () => {
    setState({ busy: true });
    try {
      onChange(await startTranslation(record.id, record));
    } catch (error) {
      setState({ error: apiErrorMessage(error, t, t('documentTranslation.failed')) });
    }
  };

  return (
    <div className="mx-auto w-full max-w-3xl px-4 py-8" data-testid="translation-stopped">
      <h2 className="flex items-center gap-2 text-xl font-semibold text-fg">
        <Icon
          name={isWanted ? 'stop' : 'x-circle'}
          size="lg"
          className={isWanted ? 'text-fg-muted' : 'text-danger'}
        />
        {t(`documentTranslation.stopped.${record.status}`)}
      </h2>
      {!isWanted && reason && (
        <p className="mt-3 text-fg">
          {t(apiErrorI18nKey(reason), { defaultValue: t('documentTranslation.failed') })}
        </p>
      )}
      <p className="mt-3 text-fg-muted">
        {done > 0
          ? t('documentTranslation.stopped.kept', { done, total })
          : t('documentTranslation.stopped.nothing')}
      </p>
      {state.error && <AnnouncedError className="mt-3 text-sm text-danger" message={state.error} />}
      <Button className="mt-6" loading={state.busy} onClick={goOn}>
        {t('documentTranslation.stopped.continue')}
      </Button>
      {!isWanted && (
        <p className="mt-6 text-sm text-fg-muted">
          {t('documentTranslation.stopped.reference', { id: record.id })}
        </p>
      )}
      <DeleteLine record={record} onDelete={onDelete} />
    </div>
  );
}

export default TranslationStopped;
