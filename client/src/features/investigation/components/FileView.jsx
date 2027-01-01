// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useTranslation } from 'react-i18next';
import { formatDate } from '../logic';
import { FOCUS_RING, SourceMarker } from './parts';

/** The documents of the case by date. A click opens the document in the source pane. */
function FileView({ docs, docById, result, focus, showSources }) {
  const { t, i18n } = useTranslation();
  const rows = [...docs].sort(
    (a, b) => (a.date || '9999').localeCompare(b.date || '9999') || a.id.localeCompare(b.id)
  );
  const none = (
    <span className="text-fg-tertiary">{t('investigation.notDocumented', 'not documented')}</span>
  );
  const head = 'px-3 py-2 text-left text-xs font-medium text-fg-tertiary';
  const cell = 'px-3 py-2.5 align-top';
  const open = doc =>
    showSources('doc:' + doc.id, [{ docId: doc.id, page: doc.pages[0]?.page ?? 1, browse: true }]);
  const classified = result?.protectedPassages || [];

  return (
    <div className="px-1 py-3 @3xl/view:px-3">
      <table className="w-full text-sm">
        <caption className="sr-only">
          {t('investigation.file.caption', 'Documents of the case, by date')}
        </caption>
        <thead className="border-b border-line">
          <tr>
            <th scope="col" className={head}>
              {t('investigation.file.date', 'Date')}
            </th>
            <th scope="col" className={head}>
              {t('investigation.file.document', 'Document')}
            </th>
            <th scope="col" className={`${head} hidden @lg/view:table-cell`}>
              {t('investigation.file.person', 'Person heard and role')}
            </th>
            <th scope="col" className={`${head} text-right`}>
              {t('investigation.file.pages', 'Pages')}
            </th>
          </tr>
        </thead>
        <tbody>
          {rows.map(doc => {
            const active = focus?.sources[focus.index]?.docId === doc.id;
            const heard = doc.person && (
              <>
                {doc.person}
                {doc.role && <span className="block text-xs text-fg-tertiary">{doc.role}</span>}
              </>
            );
            return (
              // The button in the row carries the action for keyboard and screen readers.
              <tr
                key={doc.id}
                onClick={() => open(doc)}
                className={`cursor-pointer border-b border-line-subtle ${active ? 'bg-primary-subtle' : 'hover:bg-sunken-hover'}`}
              >
                <td className={`${cell} whitespace-nowrap tabular-nums`}>
                  {doc.date ? formatDate(doc.date, i18n.language) : none}
                </td>
                <td className={cell}>
                  <button
                    type="button"
                    aria-current={active ? 'true' : undefined}
                    onClick={event => {
                      event.stopPropagation();
                      open(doc);
                    }}
                    className={`rounded-xs text-left font-medium text-fg ${FOCUS_RING}`}
                  >
                    {doc.title}
                  </button>
                  {doc.type && <span className="block text-xs text-fg-tertiary">{doc.type}</span>}
                  {heard && <div className="mt-1 @lg/view:hidden">{heard}</div>}
                </td>
                <td className={`${cell} hidden @lg/view:table-cell`}>
                  {heard || <span className="text-fg-tertiary">–</span>}
                </td>
                <td className={`${cell} text-right tabular-nums`}>{doc.pages.length}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
      {classified.length > 0 && (
        <ul className="mt-4 space-y-1 px-3 text-sm text-fg-secondary">
          {classified.map((passage, i) => (
            <li key={i} className="flex flex-wrap items-center gap-2">
              {t('investigation.classifiedLine', 'classified passage, not reproduced')}
              <SourceMarker
                source={passage}
                docById={docById}
                onClick={() => showSources('classified:' + i, [{ ...passage, browse: true }])}
              />
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

export default FileView;
