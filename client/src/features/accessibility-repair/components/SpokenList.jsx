// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { fetchReadingList } from '../../../api/endpoints/accessibilityRepairs';
import AnnouncedError from '../../../shared/components/AnnouncedError';
import { apiErrorMessage } from '../../../utils/apiErrorMessage';
import Loading from './Loading';
import { kindOf, wordsOf } from '../utils/speech';

/**
 * What a screen reader says on a page. After a change the old list stays until
 * the new one is there.
 *
 * @returns {{ list: Object[]|null, error: unknown }}
 */
export function useReadingList({ id, fileId, page, revision }) {
  const [read, setRead] = useState({});
  useEffect(() => {
    const abort = new AbortController();
    fetchReadingList(id, fileId, page, { signal: abort.signal })
      .then(list => !abort.signal.aborted && setRead({ list, page }))
      .catch(error => !abort.signal.aborted && setRead({ error, page }));
    return () => abort.abort();
  }, [id, fileId, page, revision]);
  return read.page === page ? { list: read.list || null, error: read.error } : { list: null };
}

function TableRows({ rows, name }) {
  const { t } = useTranslation();
  return (
    <div
      // Scrolled with the arrow keys when it has the focus.
      // eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- a scrollable region needs one
      tabIndex={0}
      role="group"
      aria-label={name}
      className="mt-1 overflow-x-auto rounded-xs focus:outline-hidden focus-visible:ring-2 focus-visible:ring-focus"
    >
      <table className="text-sm text-fg">
        <tbody>
          {rows.map((cells, row) => (
            // The rows of a file never change their place.
            <tr key={row}>
              {cells.map(({ role, text, scope, colSpan, rowSpan }, column) => {
                const Cell = role === 'TH' ? 'th' : 'td';
                return (
                  <Cell
                    key={column}
                    {...(role === 'TH' ? { scope: scope === 'Row' ? 'row' : 'col' } : {})}
                    colSpan={colSpan}
                    rowSpan={rowSpan}
                    className={`border border-line px-2 py-1 text-left align-top ${
                      role === 'TH' ? 'bg-subtle font-semibold' : ''
                    }`}
                  >
                    {text || (
                      <span className="text-fg-muted">
                        {t('accessibilityRepair.speech.emptyCell')}
                      </span>
                    )}
                  </Cell>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** The spoken text of a page, numbered like the frames on its picture. */
function SpokenList({ list, error, language, selected, onSelect }) {
  const { t } = useTranslation();
  if (error) {
    return <AnnouncedError message={apiErrorMessage(error, t, t('accessibilityRepair.failed'))} />;
  }
  if (!list) return <Loading />;
  if (!list.length) {
    return <p className="text-sm text-fg-muted">{t('accessibilityRepair.speech.empty')}</p>;
  }
  return (
    <ol className="space-y-1" data-testid="repair-spoken-list">
      {list.map((entry, index) => (
        // For the mouse only: the numbers say the same.
        <li
          key={index}
          data-spoken={index}
          onMouseEnter={() => onSelect(index)}
          onMouseLeave={() => onSelect(null)}
          className={`flex gap-3 rounded-control border px-3 py-2 ${
            selected === index
              ? 'border-focus bg-subtle forced-colors:border-2 forced-colors:border-[color:Highlight]'
              : 'border-transparent forced-colors:border-[color:Canvas]'
          }`}
          style={{ marginInlineStart: `${Math.min(entry.depth || 0, 6) * 0.75}rem` }}
        >
          <span aria-hidden="true" className="w-6 shrink-0 text-right text-sm text-fg-muted">
            {index + 1}
          </span>
          <div className="min-w-0">
            <p className="text-xs text-fg-muted">{kindOf(t, entry)}</p>
            {entry.rows ? (
              <TableRows rows={entry.rows} name={`${index + 1}: ${kindOf(t, entry)}`} />
            ) : (
              <p lang={entry.lang || language} className="break-words text-sm text-fg">
                {wordsOf(t, entry)}
              </p>
            )}
          </div>
        </li>
      ))}
    </ol>
  );
}

export default SpokenList;
