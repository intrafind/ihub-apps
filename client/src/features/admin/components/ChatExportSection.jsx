// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { makeAdminApiCall } from '../../../api/adminApi';
import { apiErrorMessage } from '../../../utils/apiErrorMessage';
import { buildApiUrl } from '../../../utils/runtimeBasePath';
import { useAnnounce } from '../../../shared/announce/AnnouncerProvider';
import ConfirmDialog from '../../../shared/components/ConfirmDialog';
import Icon from '../../../shared/components/Icon';
import SearchPicker, { flatSections } from '../../../shared/components/SearchPicker';
import SecretRevealDialog from '../../../shared/components/SecretRevealDialog';
import { formatFileSize } from '../../upload/utils/attachmentDescription';
import { useConfirmAction } from '../hooks/useConfirmAction';
import { CHAT_EXPORT_FAILURES, isActiveChatExport } from '../../../../../shared/chatExport.js';
import {
  DANGER_BUTTON_CLASS,
  INPUT_CLASS,
  LABEL_CLASS,
  PRIMARY_BUTTON_CLASS,
  RADIO_CLASS,
  SECONDARY_BUTTON_CLASS
} from './formStyles';

const EXPORTS = '/admin/governance/exports';
/** How often the page asks how far a running export is. */
const POLL_MS = 3000;

const SECONDARY = 'text-sm text-admin-fg-secondary dark:text-admin-fg-secondary-dark';
const STRONG = 'text-sm text-admin-fg dark:text-admin-fg-dark';

/** Whose chats an export holds, in words. */
const whoseOf = (item, t) =>
  item.scope === 'all'
    ? t('admin.governance.export.all')
    : t('admin.governance.export.ofPerson', { name: item.person?.name });

/** The period of an export, or nothing when it has none. */
function periodOf({ from, to }, t, language) {
  // The server means days in UTC: no time zone may move them.
  const day = value =>
    new Date(`${value}T00:00:00Z`).toLocaleDateString(language, { timeZone: 'UTC' });
  if (from && to)
    return t('admin.governance.export.period.range', { from: day(from), to: day(to) });
  if (from) return t('admin.governance.export.period.since', { from: day(from) });
  if (to) return t('admin.governance.export.period.until', { to: day(to) });
  return null;
}

/** One export: whose chats, who started it, how far it is, and its files. */
function ExportRow({ item, onRemove }) {
  const { t, i18n } = useTranslation();
  const active = isActiveChatExport(item.status);
  const time = value => new Date(value).toLocaleString(i18n.language);
  const count = value => Number(value || 0).toLocaleString(i18n.language);
  const { done = 0, total = 0 } = item.progress || {};
  const whose = whoseOf(item, t);
  const period = periodOf(item, t, i18n.language);

  return (
    <li className="py-4 space-y-2" data-testid={`chat-export-${item.id}`}>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <p className={`${STRONG} font-medium break-words`}>
            {whose}
            {period && ` · ${period}`}
          </p>
          <p className="text-xs text-admin-fg-secondary dark:text-admin-fg-secondary-dark break-words">
            {t('admin.governance.export.startedBy', {
              name: item.startedBy.name,
              time: time(item.createdAt)
            })}
          </p>
        </div>
        <button
          type="button"
          onClick={() => onRemove(item)}
          aria-label={t(
            active ? 'admin.governance.export.stopOf' : 'admin.governance.export.deleteOf',
            { whose }
          )}
          className={DANGER_BUTTON_CLASS}
        >
          {t(active ? 'admin.governance.export.stop' : 'admin.governance.export.delete')}
        </button>
      </div>

      {active && (
        <>
          <p className={SECONDARY}>
            {item.status === 'queued' || !total
              ? t('admin.governance.export.waiting')
              : t('admin.governance.export.progress', { done: count(done), total: count(total) })}
          </p>
          {total > 0 && (
            <progress
              className="block w-full h-2 accent-admin-accent dark:accent-admin-accent-fg-dark"
              value={done}
              max={total}
              aria-label={t('admin.governance.export.progressOf', { whose })}
            />
          )}
        </>
      )}

      {item.status === 'failed' && (
        <p className="text-sm text-danger">
          {t(
            `admin.governance.export.failures.${
              CHAT_EXPORT_FAILURES.includes(item.error?.code) ? item.error.code : 'EXPORT_FAILED'
            }`
          )}
        </p>
      )}

      {item.status === 'done' && (
        <>
          <p className={SECONDARY}>
            {t('admin.governance.export.counts', {
              chats: count(item.counts?.chats),
              messages: count(item.counts?.messages),
              files: count(item.counts?.files)
            })}{' '}
            {item.counts?.missingFiles > 0 &&
              `${t('admin.governance.export.missingFiles', {
                files: count(item.counts.missingFiles)
              })} `}
            {t('admin.governance.export.expires', { time: time(item.expiresAt) })}
          </p>
          {item.isOwn ? (
            <ul className="flex flex-wrap gap-2">
              {item.files.map(({ bytes }, index) => (
                <li key={index}>
                  {/* A link, not a request: the browser writes the file to the disk as it comes. */}
                  <a
                    href={buildApiUrl(`${EXPORTS}/${item.id}/files/${index + 1}`)}
                    download
                    className={SECONDARY_BUTTON_CLASS}
                  >
                    <Icon name="download" size="sm" />
                    {t('admin.governance.export.file', {
                      number: index + 1,
                      total: item.files.length,
                      size: formatFileSize(bytes)
                    })}
                  </a>
                </li>
              ))}
            </ul>
          ) : (
            <p className={SECONDARY}>
              {t('admin.governance.export.notYours', { name: item.startedBy.name })}
            </p>
          )}
        </>
      )}
    </li>
  );
}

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
  const { t, i18n } = useTranslation();
  const announce = useAnnounce();
  const baseId = useId();
  const { requestConfirm, dialogProps } = useConfirmAction();
  const headingRef = useRef(null);
  const [people, setPeople] = useState([]);
  const [items, setItems] = useState(null);
  const [scope, setScope] = useState('all');
  const [personId, setPersonId] = useState(null);
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [busy, setBusy] = useState(false);
  const [loadError, setLoadError] = useState(null);
  const [startError, setStartError] = useState(null);
  const [revealed, setRevealed] = useState(null);
  // The status each export had at the last look: tells which ones have ended since.
  const statusRef = useRef(new Map());
  const latestRef = useRef(0);

  const load = useCallback(async () => {
    const request = ++latestRef.current;
    try {
      const response = await makeAdminApiCall(EXPORTS);
      if (request !== latestRef.current) return;
      const next = response.data?.items || [];
      const ended = next.filter(
        item =>
          isActiveChatExport(statusRef.current.get(item.id)) && !isActiveChatExport(item.status)
      );
      statusRef.current = new Map(next.map(item => [item.id, item.status]));
      setItems(next);
      setLoadError(null);
      for (const item of ended) {
        announce(
          t(
            item.status === 'done'
              ? 'admin.governance.export.announceDone'
              : 'admin.governance.export.announceFailed'
          )
        );
      }
      if (ended.length > 0) onChanged?.();
    } catch (err) {
      if (request !== latestRef.current) return;
      // An object, so that a second failure with the same text is a change too and the page
      // looks again.
      setLoadError({ text: apiErrorMessage(err, t, t('admin.governance.export.loadError')) });
    }
  }, [t, announce, onChanged]);

  useEffect(() => {
    void load();
  }, [load]);

  // The time of the next look counts from the end of this one, so slow answers never pile up.
  const running = Boolean(items?.some(item => isActiveChatExport(item.status)));
  useEffect(() => {
    if (!running) return undefined;
    const timer = setTimeout(() => void load(), POLL_MS);
    return () => clearTimeout(timer);
  }, [running, items, loadError, load]);

  // Members and everybody else: together, all users.
  useEffect(() => {
    let current = true;
    Promise.all(
      ['members', 'candidates'].map(list => makeAdminApiCall(`/admin/governance/${list}`))
    )
      .then(answers => {
        if (current) setPeople(answers.flatMap(({ data }) => data?.items || []));
      })
      .catch(() => {
        // The picker then says that there is nobody to choose; the other choice still works.
      });
    return () => {
      current = false;
    };
  }, []);

  const options = useMemo(
    () =>
      people
        .map(({ id, name, username, email }) => ({
          id,
          label: name || username || id,
          detail: [username, email].filter(Boolean).join(' · ')
        }))
        .sort((a, b) => a.label.localeCompare(b.label, i18n.language)),
    [people, i18n.language]
  );
  const sectionsOf = useMemo(() => flatSections(options), [options]);
  const person = options.find(({ id }) => id === personId) || null;

  const start = async () => {
    const response = await makeAdminApiCall(EXPORTS, {
      method: 'POST',
      body: {
        ...(scope === 'person' ? { userId: personId } : {}),
        ...(from ? { from } : {}),
        ...(to ? { to } : {})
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
    if (from && to && from > to) {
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
            <SearchPicker
              sectionsOf={sectionsOf}
              selectedIds={personId ? [personId] : []}
              onPick={id => {
                setPersonId(id);
                setStartError(null);
              }}
              label={t('admin.governance.export.person')}
              texts={{ search: t('admin.groups.members.searchPlaceholder') }}
              icon="user"
              panelClassName="left-0 w-80 max-w-full"
              renderTrigger={({ triggerProps }) => (
                <button type="button" {...triggerProps} className={SECONDARY_BUTTON_CLASS}>
                  <Icon name="user" size="sm" />
                  {person ? person.label : t('admin.governance.export.person')}
                  <Icon name="chevron-down" size="sm" />
                </button>
              )}
            />
          )}

          <div className="grid gap-4 sm:grid-cols-2 sm:max-w-md">
            {[
              ['from', from, setFrom],
              ['to', to, setTo]
            ].map(([name, value, set]) => (
              <div key={name}>
                <label htmlFor={`${baseId}-${name}`} className={LABEL_CLASS}>
                  {t(`admin.governance.export.${name}`)}
                </label>
                <input
                  id={`${baseId}-${name}`}
                  type="date"
                  value={value}
                  onChange={event => {
                    set(event.target.value);
                    setStartError(null);
                  }}
                  className={INPUT_CLASS}
                />
              </div>
            ))}
          </div>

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
                <ExportRow key={item.id} item={item} onRemove={remove} />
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
