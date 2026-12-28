// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useTranslation } from 'react-i18next';
import { buildApiUrl } from '../../../utils/runtimeBasePath';
import Icon from '../../../shared/components/Icon';
import { formatFileSize } from '../../upload/utils/attachmentDescription';
import { CHAT_EXPORT_FAILURES, isActiveChatExport } from '../../../../../shared/chatExport.js';
import { periodOf } from './ChatPeriodFields';
import { DANGER_BUTTON_CLASS, SECONDARY_BUTTON_CLASS } from './formStyles';

const SECONDARY = 'text-sm text-admin-fg-secondary dark:text-admin-fg-secondary-dark';
const STRONG = 'text-sm text-admin-fg dark:text-admin-fg-dark';

/** Whose chats an export holds, in words. */
export function whoseOf({ scope, person }, t) {
  if (scope === 'own') return t('chatHistory.export.yourChats');
  if (scope === 'all') return t('admin.governance.export.all');
  return t('admin.governance.export.ofPerson', { name: person?.name });
}

/** Why an export failed, in words. A person who exports their own chats sees no server log. */
function failureOf({ scope, error }, t) {
  const code = CHAT_EXPORT_FAILURES.includes(error?.code) ? error.code : 'EXPORT_FAILED';
  return t(`${scope === 'own' ? 'chatHistory' : 'admin.governance'}.export.failures.${code}`);
}

/**
 * One export: whose chats, who started it, how far it is, and its files.
 *
 * @param {Object} props
 * @param {Object} props.item - The export
 * @param {string} props.path - The API path of the exports, for the downloads
 * @param {(item: Object) => void} props.onRemove
 * @returns {JSX.Element}
 */
export default function ChatExportRow({ item, path, onRemove }) {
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
            {item.scope === 'own'
              ? t('chatHistory.export.started', { time: time(item.createdAt) })
              : t('admin.governance.export.startedBy', {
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

      {item.status === 'failed' && <p className="text-sm text-danger">{failureOf(item, t)}</p>}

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
            {item.counts?.leftOutChats > 0 &&
              `${t('chatHistory.export.leftOut', { chats: count(item.counts.leftOutChats) })} `}
            {t('admin.governance.export.expires', { time: time(item.expiresAt) })}
          </p>
          {item.isOwn ? (
            <ul className="flex flex-wrap gap-2">
              {item.files.map(({ bytes }, index) => (
                <li key={index}>
                  {/* A link, not a request: the browser writes the file to the disk as it comes. */}
                  <a
                    href={buildApiUrl(`${path}/${item.id}/files/${index + 1}`)}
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
