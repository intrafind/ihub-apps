// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { makeAdminApiCall } from '../../../api/adminApi';
import { apiErrorMessage } from '../../../utils/apiErrorMessage';
import { useAnnounce } from '../../../shared/announce/AnnouncerProvider';
import ConfirmDialog from '../../../shared/components/ConfirmDialog';
import SecretRevealDialog from '../../../shared/components/SecretRevealDialog';
import { useChatExports } from '../../chat/hooks/useChatExports';
import { useConfirmAction } from '../hooks/useConfirmAction';
import { isActiveChatExport } from '../../../../../shared/chatExport.js';
import ChatExportRow, { whoseOf } from './ChatExportRow';
import { isPeriodWrong, PeriodFields } from './ChatPeriodFields';
import PersonPicker from './PersonPicker';
import { LABEL_CLASS, PRIMARY_BUTTON_CLASS, RADIO_CLASS } from './formStyles';

const EXPORTS = '/admin/governance/exports';
const listExports = async () => (await makeAdminApiCall(EXPORTS)).data?.items || [];

const SECONDARY = 'text-sm text-admin-fg-secondary dark:text-admin-fg-secondary-dark';
const STRONG = 'text-sm text-admin-fg dark:text-admin-fg-dark';

/**
 * Admin → Governance: a member exports the chats of everybody or of one person. The export
 * runs on the server; the page follows it and offers its files. The password is shown once.
 *
 * @param {Object} props
 * @param {() => void} [props.onChanged] - An export was started, ended or removed: the record
 *   has a new entry.
 * @returns {JSX.Element}
 */
function ChatExportSection({ onChanged }) {
  const { t } = useTranslation();
  const announce = useAnnounce();
  const baseId = useId();
  const { requestConfirm, dialogProps } = useConfirmAction();
  const headingRef = useRef(null);
  const { items, loadError, load } = useChatExports(listExports, onChanged);
  const [scope, setScope] = useState('all');
  const [person, setPerson] = useState(null);
  const [period, setPeriod] = useState({ from: '', to: '' });
  const [busy, setBusy] = useState(false);
  const [startError, setStartError] = useState(null);
  const [revealed, setRevealed] = useState(null);
  const start = async () => {
    const response = await makeAdminApiCall(EXPORTS, {
      method: 'POST',
      body: {
        ...(scope === 'person' ? { userId: person.id } : {}),
        ...(period.from ? { from: period.from } : {}),
        ...(period.to ? { to: period.to } : {})
      }
    });
    const { password, ...item } = response.data;
    setRevealed({ password, whose: whoseOf(item, t) });
    onChanged?.();
    await load();
  };

  const refuse = text => {
    setStartError(text);
    announce(text);
  };

  const submit = async event => {
    event.preventDefault();
    setStartError(null);
    if (scope === 'person' && !person) {
      refuse(t('admin.governance.export.choosePerson'));
      return;
    }
    if (isPeriodWrong(period)) {
      refuse(t('admin.governance.export.periodWrong'));
      return;
    }
    if (scope === 'all') {
      requestConfirm({
        title: t('admin.governance.export.confirm.title'),
        message: t('admin.governance.export.confirm.message'),
        confirmLabel: t('admin.governance.export.start'),
        action: start
      });
      return;
    }
    setBusy(true);
    try {
      await start();
    } catch (err) {
      refuse(apiErrorMessage(err, t, t('admin.governance.export.startError')));
    } finally {
      setBusy(false);
    }
  };

  const remove = item => {
    const active = isActiveChatExport(item.status);
    requestConfirm({
      title: t(
        active ? 'admin.governance.export.confirmStop' : 'admin.governance.export.confirmDelete'
      ),
      message: t('admin.governance.export.confirmRemoveMessage'),
      confirmLabel: t(active ? 'admin.governance.export.stop' : 'admin.governance.export.delete'),
      danger: true,
      focusAfterSuccess: headingRef,
      action: async () => {
        await makeAdminApiCall(`${EXPORTS}/${item.id}`, { method: 'DELETE' });
        onChanged?.();
        await load();
      }
    });
  };

  const ownRuns = Boolean(items?.some(item => item.isOwn && isActiveChatExport(item.status)));

  return (
    <section
      className="bg-surface-raised shadow-xs rounded-lg border border-line"
      aria-labelledby={`${baseId}-title`}
      data-testid="chat-export"
    >
      <div className="px-6 py-4 border-b border-line">
        <h2
          id={`${baseId}-title`}
          ref={headingRef}
          tabIndex={-1}
          className="text-lg font-medium text-admin-fg dark:text-admin-fg-dark focus:outline-hidden"
        >
          {t('admin.governance.export.title')}
        </h2>
        <p className={`mt-1 ${SECONDARY}`}>{t('admin.governance.export.description')}</p>
      </div>

      <div className="px-6 py-4 space-y-6">
        <form onSubmit={submit} className="space-y-4" noValidate>
          <fieldset>
            <legend className={LABEL_CLASS}>{t('admin.governance.export.whose')}</legend>
            <div className="flex flex-wrap gap-x-6 gap-y-2">
              {['all', 'person'].map(value => (
                <label key={value} className={`inline-flex items-center gap-2 ${STRONG}`}>
                  <input
                    type="radio"
                    name={`${baseId}-scope`}
                    value={value}
                    checked={scope === value}
                    onChange={() => {
                      setScope(value);
                      setStartError(null);
                    }}
                    className={RADIO_CLASS}
                  />
                  {t(`admin.governance.export.scopes.${value}`)}
                </label>
              ))}
            </div>
          </fieldset>

          {scope === 'person' && (
            <PersonPicker
              value={person}
              onChange={chosen => {
                setPerson(chosen);
                setStartError(null);
              }}
            />
          )}

          <PeriodFields
            value={period}
            onChange={chosen => {
              setPeriod(chosen);
              setStartError(null);
            }}
          />

          <ul className={`list-disc pl-4 space-y-1 ${SECONDARY}`}>
            <li>{t('admin.governance.export.notes.content')}</li>
            <li>{t('admin.governance.export.notes.password')}</li>
            <li>{t('admin.governance.export.notes.record')}</li>
          </ul>

          {startError && (
            <p className="text-sm text-danger" data-testid="chat-export-error">
              {startError}
            </p>
          )}
          <button type="submit" disabled={busy || ownRuns} className={PRIMARY_BUTTON_CLASS}>
            {t('admin.governance.export.start')}
          </button>
          {ownRuns && <p className={SECONDARY}>{t('admin.governance.export.oneAtATime')}</p>}
        </form>

        {loadError && (
          <p className="text-sm text-danger">
            {loadError.text}{' '}
            <button type="button" onClick={() => void load()} className="underline font-medium">
              {t('common.retry')}
            </button>
          </p>
        )}

        {items?.length > 0 && (
          <div>
            <h3 id={`${baseId}-list`} className={`${STRONG} font-medium`}>
              {t('admin.governance.export.list')}
            </h3>
            <ul
              aria-labelledby={`${baseId}-list`}
              className="divide-y divide-admin-divider dark:divide-admin-divider-dark"
              data-testid="chat-export-list"
            >
              {items.map(item => (
                <ChatExportRow key={item.id} item={item} path={EXPORTS} onRemove={remove} />
              ))}
            </ul>
          </div>
        )}
      </div>

      <ConfirmDialog {...dialogProps} />
      <SecretRevealDialog
        isOpen={Boolean(revealed)}
        title={t('admin.governance.export.password.title')}
        fieldLabel={t('admin.governance.export.password.label')}
        description={t('admin.governance.export.password.description', { whose: revealed?.whose })}
        secret={revealed?.password || ''}
        onDone={() => setRevealed(null)}
      />
    </section>
  );
}

export default ChatExportSection;
