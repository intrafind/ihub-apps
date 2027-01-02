// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useEffect, useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { FILE_STATUSES, isRepaired } from '../../../../../shared/pdfAccessibility/repair.js';
import {
  downloadRepairedFile,
  fetchRepairFiles
} from '../../../api/endpoints/accessibilityRepairs';
import AnnouncedError from '../../../shared/components/AnnouncedError';
import Button from '../../../shared/components/Button';
import useMediaQuery from '../../../shared/hooks/useMediaQuery';
import { apiErrorMessage } from '../../../utils/apiErrorMessage';
import DownloadButton from './DownloadButton';
import Loading from './Loading';
import { CheckResult, FileStatus } from './FileStatus';

const FILES_AT_ONCE = 50;

/** The files of a repair, read again when one of them changed its state. */
function useFiles({ id, counts, status: repairStatus }, status, count) {
  const [read, setRead] = useState({});
  // The counts can be ahead of the files for a moment; at the end of the repair both are complete.
  const changed = JSON.stringify([repairStatus, counts]);
  useEffect(() => {
    const abort = new AbortController();
    fetchRepairFiles(id, { status, count, signal: abort.signal })
      .then(page => !abort.signal.aborted && setRead({ ...page, status }))
      .catch(error => !abort.signal.aborted && setRead({ error, status }));
    return () => abort.abort();
  }, [id, status, count, changed]);
  return read.status === status ? read : {};
}

function FileName({ path }) {
  const name = path.split('/').at(-1);
  const folder = path.slice(0, -name.length);
  return (
    <>
      {folder && <span className="block text-xs text-fg-muted wrap-anywhere">{folder}</span>}
      <span
        data-file-name
        tabIndex={-1}
        className="rounded-xs wrap-anywhere focus:outline-hidden focus-visible:ring-2 focus-visible:ring-focus"
      >
        {name}
      </span>
    </>
  );
}

function FileState({ status, reason }) {
  const { t } = useTranslation();
  return (
    <>
      <FileStatus status={status} />
      {reason && (
        <p className="mt-1 text-sm text-fg-muted">
          {t(`accessibilityRepair.fileReasons.${reason}`, {
            defaultValue: t('accessibilityRepair.fileReasons.other')
          })}
        </p>
      )}
    </>
  );
}

function FilePages({ pages, pagesToCheck }) {
  const { t } = useTranslation();
  return (
    <>
      {pages > 0 && t('accessibilityRepair.pages', { count: pages })}
      {pagesToCheck > 0 && (
        <span className="block font-medium">
          {t('accessibilityRepair.result.pagesToCheck', { count: pagesToCheck })}
        </span>
      )}
    </>
  );
}

function FileActions({ repairId, file: { id, path, status }, onOpen }) {
  const { t } = useTranslation();
  const name = path.split('/').at(-1);
  return (
    <div className="flex gap-2 whitespace-nowrap">
      <Button
        size="sm"
        variant={status === 'needsPerson' ? 'primary' : 'secondary'}
        onClick={() => onOpen({ repair: repairId, file: id })}
        aria-label={t('accessibilityRepair.table.open', { name })}
      >
        {t('accessibilityRepair.table.look')}
      </Button>
      <DownloadButton size="sm" name={name} onDownload={() => downloadRepairedFile(repairId, id)}>
        {t('accessibilityRepair.download')}
      </DownloadButton>
    </div>
  );
}

function FileRow({ file, ...rest }) {
  const isReady = isRepaired(file.status);
  return (
    <tr className="border-t border-line align-top" data-testid="repair-file">
      <th scope="row" className="min-w-56 px-4 py-3 text-left font-medium text-fg">
        <FileName path={file.path} />
      </th>
      <td className="px-4 py-3">
        <FileState {...file} />
      </td>
      <td className="px-4 py-3 text-sm text-fg">
        <FilePages {...file} />
      </td>
      <td className="px-4 py-3">{isReady && <CheckResult check={file.check} />}</td>
      <td className="px-4 py-3">{isReady && <FileActions file={file} {...rest} />}</td>
    </tr>
  );
}

/** The same on a phone, where a table would hide its buttons. */
function FileCard({ file, ...rest }) {
  const isReady = isRepaired(file.status);
  return (
    <li className="space-y-2 px-4 py-3 text-sm text-fg" data-testid="repair-file">
      <p className="font-medium">
        <FileName path={file.path} />
      </p>
      <FileState {...file} />
      <p>
        <FilePages {...file} />
      </p>
      {isReady && <CheckResult check={file.check} />}
      {isReady && <FileActions file={file} {...rest} />}
    </li>
  );
}

/** The files of a repair with their states, and a choice to see one state only. */
function FileTable({ record, onOpen }) {
  const { t } = useTranslation();
  const filterId = useId();
  const isNarrow = useMediaQuery('(max-width: 767px)');
  const [status, setStatus] = useState('');
  const [count, setCount] = useState(FILES_AT_ONCE);
  const { files, hasMore, error } = useFiles(record, status, count);
  const states = FILE_STATUSES.filter(name => record.counts[name] > 0 || name === status);
  const rootRef = useRef(null);
  /** The first of the files a person asked for; the button may be gone with the last ones. */
  const firstNewRef = useRef(null);
  const shown = files?.length;
  useEffect(() => {
    if (firstNewRef.current === null || !(shown > firstNewRef.current)) return;
    rootRef.current.querySelectorAll('[data-file-name]')[firstNewRef.current]?.focus();
    firstNewRef.current = null;
  }, [shown]);
  const columns = ['name', 'status', 'pages', 'check'];

  return (
    <div ref={rootRef} className="mt-10">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <h2 id={`${filterId}-title`} className="text-base font-semibold text-fg">
          {t('accessibilityRepair.table.title')}
        </h2>
        {(states.length > 1 || status) && (
          <div className="flex items-center gap-2">
            <label htmlFor={filterId} className="text-sm text-fg">
              {t('accessibilityRepair.table.filter')}
            </label>
            <select
              id={filterId}
              value={status}
              onChange={event => {
                firstNewRef.current = null;
                setStatus(event.target.value);
                setCount(FILES_AT_ONCE);
              }}
              className="min-h-9 rounded-control border border-line-control bg-surface px-3 text-sm text-fg focus:outline-hidden focus-visible:ring-2 focus-visible:ring-focus"
            >
              <option value="">
                {t('accessibilityRepair.table.all')} ({record.counts.files})
              </option>
              {states.map(name => (
                <option key={name} value={name}>
                  {t(`accessibilityRepair.fileStatus.${name}`)} ({record.counts[name]})
                </option>
              ))}
            </select>
          </div>
        )}
      </div>
      {error && (
        <AnnouncedError
          className="mt-3 text-sm text-danger"
          message={apiErrorMessage(error, t, t('accessibilityRepair.failed'))}
        />
      )}
      {!files && !error && <Loading />}
      {files?.length === 0 && (
        <p className="mt-3 text-sm text-fg-muted">{t('accessibilityRepair.table.none')}</p>
      )}
      {files?.length > 0 && isNarrow && (
        <ul className="mt-3 divide-y divide-line rounded-control border border-line">
          {files.map(file => (
            <FileCard key={file.id} repairId={record.id} file={file} onOpen={onOpen} />
          ))}
        </ul>
      )}
      {files?.length > 0 && !isNarrow && (
        <div
          // Scrolled with the arrow keys when it has the focus.
          // eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- a scrollable region needs one
          tabIndex={0}
          role="region"
          aria-labelledby={`${filterId}-title`}
          className="mt-3 overflow-x-auto rounded-control border border-line focus:outline-hidden focus-visible:ring-2 focus-visible:ring-focus"
        >
          <table className="w-full min-w-3xl text-sm">
            <thead className="bg-subtle text-left text-fg-muted">
              <tr>
                {columns.map(name => (
                  <th key={name} scope="col" className="px-4 py-2 font-medium">
                    {t(`accessibilityRepair.table.${name}`)}
                  </th>
                ))}
                <th scope="col" className="px-4 py-2 font-medium">
                  <span className="sr-only">{t('accessibilityRepair.table.actions')}</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {files.map(file => (
                <FileRow key={file.id} repairId={record.id} file={file} onOpen={onOpen} />
              ))}
            </tbody>
          </table>
        </div>
      )}
      {hasMore && (
        <Button
          variant="secondary"
          className="mt-3"
          onClick={() => {
            firstNewRef.current = shown;
            setCount(count + FILES_AT_ONCE);
          }}
        >
          {t('accessibilityRepair.table.more')}
        </Button>
      )}
    </div>
  );
}

export default FileTable;
