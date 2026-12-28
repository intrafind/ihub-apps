// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { makeAdminApiCall } from '../../../api/adminApi';
import { apiErrorMessage } from '../../../utils/apiErrorMessage';
import { useAnnounce } from '../../../shared/announce/AnnouncerProvider';
import ConfirmDialog from '../../../shared/components/ConfirmDialog';
import { useConfirmAction } from '../hooks/useConfirmAction';
import { isPeriodWrong, PeriodFields, periodOf } from './ChatPeriodFields';
import PersonPicker from './PersonPicker';
import {
  DANGER_BUTTON_CLASS,
  INPUT_CLASS,
  LABEL_CLASS,
  PRIMARY_BUTTON_CLASS,
  SECONDARY_BUTTON_CLASS
} from './formStyles';

const ACCESSES = '/admin/governance/accesses';
const DAYS = [1, 7, 30];
const DEFAULT_DAYS = 7;
/** What the server asks for. */
const MIN_REASON = 5;
const MAX_REASON = 500;

const SECONDARY = 'text-sm text-admin-fg-secondary dark:text-admin-fg-secondary-dark';
const STRONG = 'text-sm font-medium text-admin-fg dark:text-admin-fg-dark';

/** One open access: whose chats, why, who opened it and until when. */
function AccessRow({ item, onEnd }) {
  const { t, i18n } = useTranslation();
  const time = value => new Date(value).toLocaleString(i18n.language);
  const { name } = item.person;
  const period = periodOf(item, t, i18n.language);
  return (
    <li className="py-4 flex flex-wrap items-start justify-between gap-3">
      <div className="min-w-0 flex-1 basis-64 space-y-1">
        <p className={`${STRONG} break-words`}>
          {t('admin.governance.access.ofPerson', { name })}
          {period && ` · ${period}`}
        </p>
        <p className={`${SECONDARY} break-words`}>
          {t('admin.governance.record.reason', { reason: item.reason })}
        </p>
        <p className="text-xs text-admin-fg-secondary dark:text-admin-fg-secondary-dark break-words">
          {t('admin.governance.access.openedBy', {
            name: item.openedBy.name,
            time: time(item.createdAt)
          })}
          {' · '}
          {t('admin.governance.access.expires', { time: time(item.expiresAt) })}
        </p>
        {!item.isOwn && (
          <p className={SECONDARY}>
            {t('admin.governance.access.notYours', { name: item.openedBy.name })}
          </p>
        )}
      </div>
      <div className="flex flex-wrap gap-2">
        {item.isOwn && (
          <Link
            to={`${ACCESSES}/${item.id}`}
            aria-label={t('admin.governance.access.showChatsOf', { name })}
            className={SECONDARY_BUTTON_CLASS}
          >
            {t('admin.governance.access.showChats')}
          </Link>
        )}
        <button
          type="button"
          onClick={() => onEnd(item)}
          aria-label={t('admin.governance.access.endOf', { name })}
          className={DANGER_BUTTON_CLASS}
        >
          {t('admin.governance.access.end')}
        </button>
      </div>
    </li>
  );
}

/**
 * Admin → Governance: a member opens an access to the chats of a person, with a reason, and
 * sees the open accesses of all members.
 *
 * @param {Object} props
 * @param {() => void} [props.onChanged] - The record has a new entry
 * @returns {JSX.Element}
 */
function ChatAccessSection({ onChanged }) {
  const { t } = useTranslation();
  const announce = useAnnounce();
  const navigate = useNavigate();
  const baseId = useId();
  const headingRef = useRef(null);
  const { requestConfirm, dialogProps } = useConfirmAction();
  const [items, setItems] = useState(null);
  const [loadError, setLoadError] = useState(null);
  const [person, setPerson] = useState(null);
  const [reason, setReason] = useState('');
  const [period, setPeriod] = useState({ from: '', to: '' });
  const [days, setDays] = useState(DEFAULT_DAYS);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);

  const load = useCallback(async () => {
    try {
      const response = await makeAdminApiCall(ACCESSES);
      setItems(response.data?.items || []);
      setLoadError(null);
    } catch (err) {
      setLoadError(apiErrorMessage(err, t, t('admin.governance.access.loadError')));
    }
  }, [t]);

  useEffect(() => {
    void load();
  }, [load]);

  /** A change of the form: what the last try said is no longer about it. */
  const change = set => value => {
    set(value);
    setError(null);
  };

  const refuse = text => {
    setError(text);
    announce(text);
  };

  const submit = async event => {
    event.preventDefault();
    setError(null);
    if (!person) return refuse(t('admin.governance.export.choosePerson'));
    if (reason.trim().length < MIN_REASON) {
      return refuse(t('admin.governance.access.reasonShort'));
    }
    if (isPeriodWrong(period)) return refuse(t('admin.governance.export.periodWrong'));
    setBusy(true);
    try {
      const { data } = await makeAdminApiCall(ACCESSES, {
        method: 'POST',
        body: {
          userId: person.id,
          reason: reason.trim(),
          days,
          ...(period.from ? { from: period.from } : {}),
          ...(period.to ? { to: period.to } : {})
        }
      });
      navigate(`${ACCESSES}/${data.id}`);
    } catch (err) {
      refuse(apiErrorMessage(err, t, t('admin.governance.access.openError')));
      setBusy(false);
    }
    return undefined;
  };

  const end = item =>
    requestConfirm({
      title: t('admin.governance.access.confirmEnd'),
      message: t('admin.governance.access.confirmEndMessage'),
      confirmLabel: t('admin.governance.access.end'),
      danger: true,
      focusAfterSuccess: headingRef,
      action: async () => {
        await makeAdminApiCall(`${ACCESSES}/${item.id}`, { method: 'DELETE' });
        onChanged?.();
        await load();
      }
    });

  return (
    <section
      className="bg-surface-raised shadow-xs rounded-lg border border-line"
      aria-labelledby={`${baseId}-title`}
      data-testid="chat-access"
    >
      <div className="px-6 py-4 border-b border-line">
        <h2
          id={`${baseId}-title`}
          ref={headingRef}
          tabIndex={-1}
          className="text-lg font-medium text-admin-fg dark:text-admin-fg-dark focus:outline-hidden"
        >
          {t('admin.governance.access.title')}
        </h2>
        <p className={`mt-1 ${SECONDARY}`}>{t('admin.governance.access.description')}</p>
      </div>

      <div className="px-6 py-4 space-y-6">
        <form onSubmit={submit} className="space-y-4" noValidate>
          <PersonPicker value={person} onChange={change(setPerson)} />
          <div>
            <label htmlFor={`${baseId}-reason`} className={LABEL_CLASS}>
              {t('admin.governance.access.reason')}
            </label>
            <textarea
              id={`${baseId}-reason`}
              rows={2}
              required
              maxLength={MAX_REASON}
              value={reason}
              onChange={event => change(setReason)(event.target.value)}
              aria-describedby={`${baseId}-reason-hint`}
              className={INPUT_CLASS}
            />
            <p id={`${baseId}-reason-hint`} className={`mt-1 ${SECONDARY}`}>
              {t('admin.governance.access.reasonHint')}
            </p>
          </div>
          <PeriodFields value={period} onChange={change(setPeriod)} />
          <div className="sm:max-w-52">
            <label htmlFor={`${baseId}-days`} className={LABEL_CLASS}>
              {t('admin.governance.access.days')}
            </label>
            <select
              id={`${baseId}-days`}
              value={days}
              onChange={event => change(setDays)(Number(event.target.value))}
              className={INPUT_CLASS}
            >
              {DAYS.map(count => (
                <option key={count} value={count}>
                  {t(`admin.governance.access.dayOptions.${count}`)}
                </option>
              ))}
            </select>
          </div>

          <ul className={`list-disc pl-4 space-y-1 ${SECONDARY}`}>
            <li>{t('admin.governance.access.notes.content')}</li>
            <li>{t('admin.governance.access.notes.record')}</li>
          </ul>

          {error && (
            <p className="text-sm text-danger" data-testid="chat-access-error">
              {error}
            </p>
          )}
          <button type="submit" disabled={busy} className={PRIMARY_BUTTON_CLASS}>
            {t('admin.governance.access.open')}
          </button>
        </form>

        {loadError && (
          <p className="text-sm text-danger">
            {loadError}{' '}
            <button type="button" onClick={() => void load()} className="underline font-medium">
              {t('common.retry')}
            </button>
          </p>
        )}

        {items?.length > 0 && (
          <div>
            <h3 id={`${baseId}-list`} className={STRONG}>
              {t('admin.governance.access.list')}
            </h3>
            <ul
              aria-labelledby={`${baseId}-list`}
              className="divide-y divide-admin-divider dark:divide-admin-divider-dark"
              data-testid="chat-access-list"
            >
              {items.map(item => (
                <AccessRow key={item.id} item={item} onEnd={end} />
              ))}
            </ul>
          </div>
        )}
      </div>
      <ConfirmDialog {...dialogProps} />
    </section>
  );
}

export default ChatAccessSection;
