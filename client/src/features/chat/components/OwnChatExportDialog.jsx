// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  deleteOwnChatExport,
  fetchOwnChatExports,
  OWN_CHAT_EXPORTS_PATH,
  startOwnChatExport
} from '../../../api';
import { apiErrorMessage } from '../../../utils/apiErrorMessage';
import { useAnnounce } from '../../../shared/announce/AnnouncerProvider';
import Modal from '../../../shared/components/Modal';
import ChatExportRow from '../../admin/components/ChatExportRow';
import { isPeriodWrong, PeriodFields } from '../../admin/components/ChatPeriodFields';
import { PRIMARY_BUTTON_CLASS, SECONDARY_BUTTON_CLASS } from '../../admin/components/formStyles';
import { useChatExports } from '../hooks/useChatExports';

const TEXT = 'text-sm text-gray-600 dark:text-gray-300';

/**
 * A person exports the chats of their own. The export runs on the server: the dialog follows it
 * and offers its files, also when it is opened again later.
 *
 * @param {Object} props
 * @param {() => void} props.onClose
 * @returns {JSX.Element}
 */
export default function OwnChatExportDialog({ onClose }) {
  const { t } = useTranslation();
  const announce = useAnnounce();
  const titleId = useId();
  const { items, running, loadError, load } = useChatExports(fetchOwnChatExports);
  const [period, setPeriod] = useState({ from: '', to: '' });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);

  /** Run a request, then look again. */
  const run = async (request, fallback) => {
    setError(null);
    setBusy(true);
    try {
      await request();
      await load();
    } catch (err) {
      const text = apiErrorMessage(err, t, t(fallback));
      setError(text);
      announce(text);
    } finally {
      setBusy(false);
    }
  };

  const start = event => {
    event.preventDefault();
    if (isPeriodWrong(period)) {
      const text = t('admin.governance.export.periodWrong');
      setError(text);
      announce(text);
      return;
    }
    const { from, to } = period;
    void run(
      () => startOwnChatExport({ ...(from ? { from } : {}), ...(to ? { to } : {}) }),
      'admin.governance.export.startError'
    );
  };

  return (
    <Modal isOpen onClose={onClose} labelledBy={titleId}>
      <div className="px-6 py-4 border-b border-gray-200 dark:border-gray-700">
        <h2 id={titleId} className="text-lg font-semibold text-gray-900 dark:text-gray-100">
          {t('chatHistory.export.title')}
        </h2>
        <p className={`mt-1 ${TEXT}`}>{t('chatHistory.export.description')}</p>
      </div>
      <div className="px-6 py-4 space-y-4 overflow-y-auto" data-testid="own-chat-export">
        {items && !running && (
          <form id={`${titleId}-form`} onSubmit={start} className="space-y-4" noValidate>
            <PeriodFields
              value={period}
              onChange={chosen => {
                setPeriod(chosen);
                setError(null);
              }}
            />
            <ul className={`list-disc pl-4 space-y-1 ${TEXT}`}>
              <li>{t('chatHistory.export.notes.content')}</li>
              <li>{t('chatHistory.export.notes.period')}</li>
              <li>{t('chatHistory.export.notes.safe')}</li>
              {items.length > 0 && <li>{t('chatHistory.export.notes.replaces')}</li>}
            </ul>
          </form>
        )}
        {error && <p className="text-sm text-danger">{error}</p>}
        {loadError && (
          <p className="text-sm text-danger">
            {loadError.text}{' '}
            <button type="button" onClick={() => void load()} className="underline font-medium">
              {t('common.retry')}
            </button>
          </p>
        )}
        {items?.length > 0 && (
          <ul
            aria-label={t('admin.governance.export.list')}
            className={running ? '' : 'border-t border-gray-200 dark:border-gray-700'}
          >
            {items.map(item => (
              <ChatExportRow
                key={item.id}
                item={item}
                path={OWN_CHAT_EXPORTS_PATH}
                onRemove={({ id }) =>
                  void run(() => deleteOwnChatExport(id), 'chatHistory.export.deleteError')
                }
              />
            ))}
          </ul>
        )}
      </div>
      <div className="px-6 py-4 border-t border-gray-200 dark:border-gray-700 flex flex-wrap justify-end gap-3">
        <button type="button" onClick={onClose} className={SECONDARY_BUTTON_CLASS}>
          {t('common.close')}
        </button>
        {items && !running && (
          <button
            type="submit"
            form={`${titleId}-form`}
            disabled={busy}
            className={PRIMARY_BUTTON_CLASS}
          >
            {t('admin.governance.export.start')}
          </button>
        )}
      </div>
    </Modal>
  );
}
