// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useEffect, useId, useMemo, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { ChevronLeftIcon, ChevronRightIcon, XMarkIcon } from '@heroicons/react/24/outline';
import Button from '../../../shared/components/Button';
import { citedSpans, formatDate, pageSegments } from '../logic';
import Spoken from './Spoken';

/**
 * The cited page with the cited lines marked. Beside the view in a wide container, under it in a
 * narrow one, so sentence and source are always visible together.
 */
function SourcePane({ focus, onSelect, onClose, docById, protectedPassages = [], language }) {
  const { t, i18n } = useTranslation();
  const titleId = useId();
  const bodyRef = useRef(null);
  const source = focus?.sources[focus.index];
  const doc = source && docById.get(source.docId);
  const page = doc?.pages.find(p => p.page === source.page) || doc?.pages[0];
  const classified = protectedPassages.filter(p => p.docId === doc?.id && p.page === page?.page);

  const segments = useMemo(
    () =>
      page
        ? pageSegments(
            page.text,
            source.browse ? [] : citedSpans(source, page.text),
            protectedPassages
              .filter(p => p.docId === doc.id && p.page === page.page)
              .flatMap(p => p.spans || [])
          )
        : [],
    [page, source, doc, protectedPassages]
  );
  const longest = Math.max(40, ...(page?.text || '').split('\n').map(l => l.trimEnd().length));
  const marked = segments.some(s => s.kind === 'cited');

  useEffect(() => {
    const body = bodyRef.current;
    if (!body) return;
    const mark = body.querySelector('mark');
    // Only the pane scrolls, never the page around it.
    body.scrollTop = mark
      ? body.scrollTop +
        mark.getBoundingClientRect().top -
        body.getBoundingClientRect().top -
        body.clientHeight / 4
      : 0;
  }, [segments]);

  const shell =
    'min-w-0 shrink-0 flex-col border-line bg-surface border-t @5xl:h-auto @5xl:w-[49%] @5xl:border-l @5xl:border-t-0';
  if (!page) {
    return (
      <aside
        aria-label={t('investigation.source.label', 'Source')}
        className={`hidden items-center justify-center p-8 @5xl:flex ${shell}`}
      >
        <p className="max-w-xs text-center text-sm text-fg-tertiary">
          {t('investigation.source.empty', 'Select a sentence. The page it comes from opens here.')}
        </p>
      </aside>
    );
  }

  const goToPage = step => {
    const next = doc.pages[doc.pages.indexOf(page) + step];
    const cited = focus.sources.findIndex(
      s => !s.browse && s.docId === doc.id && s.page === next.page
    );
    if (cited >= 0) onSelect({ ...focus, index: cited });
    else
      onSelect({
        ...focus,
        sources: [
          ...focus.sources.filter(s => !s.browse),
          { docId: doc.id, page: next.page, browse: true }
        ],
        index: focus.sources.filter(s => !s.browse).length
      });
  };
  const passages = focus.sources.filter(s => !s.browse).length;
  const at = doc.pages.indexOf(page);
  const heard = [doc.person, doc.role].filter(Boolean).join(', ');

  return (
    <aside aria-labelledby={titleId} className={`flex h-[48%] ${shell}`}>
      <div className="flex items-start gap-2 border-b border-line px-4 py-2 @5xl:py-3">
        <div className="min-w-0 flex-1">
          <h2 id={titleId} className="text-sm font-semibold text-fg-strong">
            {doc.title}
          </h2>
          <p className="text-xs text-fg-tertiary">
            {[doc.type, formatDate(doc.date, i18n.language), heard].filter(Boolean).join(' · ')}
          </p>
        </div>
        <Button
          variant="ghost"
          size="icon"
          className="-mr-2 -mt-1"
          onClick={onClose}
          aria-label={t('investigation.source.close', 'Close source')}
        >
          <XMarkIcon className="h-5 w-5" aria-hidden="true" />
        </Button>
      </div>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 border-b border-line px-3 py-1 text-xs text-fg-secondary">
        {doc.pagesKnown === false ? (
          <span className="py-1.5">{t('investigation.setup.noPages', 'without page numbers')}</span>
        ) : (
          <Pager
            label={t('investigation.source.pageOf', {
              page: page.page,
              total: doc.pages.length,
              defaultValue: 'Page {{page}} of {{total}}'
            })}
            previous={t('investigation.source.previousPage', 'Previous page')}
            next={t('investigation.source.nextPage', 'Next page')}
            onPrevious={at > 0 ? () => goToPage(-1) : null}
            onNext={at < doc.pages.length - 1 ? () => goToPage(1) : null}
          />
        )}
        {passages > 1 && (
          <Pager
            label={
              source.browse
                ? t('investigation.source.passages', {
                    count: passages,
                    defaultValue: '{{count}} passages'
                  })
                : t('investigation.source.passageOf', {
                    index: focus.index + 1,
                    total: passages,
                    defaultValue: 'Passage {{index}} of {{total}}'
                  })
            }
            previous={t('investigation.source.previousPassage', 'Previous passage')}
            next={t('investigation.source.nextPassage', 'Next passage')}
            onPrevious={
              focus.index > 0 ? () => onSelect({ ...focus, index: focus.index - 1 }) : null
            }
            onNext={
              focus.index < passages - 1
                ? () => onSelect({ ...focus, index: focus.index + 1 })
                : null
            }
          />
        )}
        {source.browse && passages === 1 && (
          <Button variant="ghost" size="sm" onClick={() => onSelect({ ...focus, index: 0 })}>
            {t('investigation.source.back', 'Back to the cited passage')}
          </Button>
        )}
      </div>
      <div
        ref={bodyRef}
        // eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- scrollable region must be keyboard reachable
        tabIndex={0}
        role="region"
        aria-label={t('investigation.source.pageText', 'Text of the page')}
        className="@container/page min-h-0 flex-1 overflow-auto px-4 py-4 focus:outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-focus"
      >
        {classified.length > 0 && (
          <p className="mb-3 border-l-2 border-line-control pl-3 text-xs text-fg-secondary">
            {t('investigation.classifiedLine', 'classified passage, not reproduced')},{' '}
            {t('investigation.pageShort', { page: page.page, defaultValue: 'p. {{page}}' })}
          </p>
        )}
        {!marked && !source.browse && source.quote && (
          <p className="mb-3 border-l-2 border-line-control pl-3 text-xs text-fg-secondary">
            {t('investigation.source.notMarked', 'The exact lines on this page are not known.')}
          </p>
        )}
        <p
          lang={language}
          // Tables stand in spaced columns: the longest line should fit, down to a readable size.
          style={{ fontSize: `clamp(10.5px, calc(100cqw / ${longest * 0.605}), 13px)` }}
          className="whitespace-pre-wrap break-words font-mono leading-relaxed text-fg"
        >
          {segments.map((segment, i) =>
            segment.kind === 'cited' ? (
              <mark key={i} className="rounded-xs bg-highlight box-decoration-clone py-0.5 text-fg">
                {segment.text}
              </mark>
            ) : segment.kind === 'masked' ? (
              <span key={i} className="bg-subtle px-1 italic text-fg-secondary-strong">
                [{t('investigation.classifiedLine', 'classified passage, not reproduced')}]
              </span>
            ) : (
              <span key={i}>{segment.text}</span>
            )
          )}
        </p>
      </div>
    </aside>
  );
}

function Pager({ label, previous, next, onPrevious, onNext }) {
  return (
    <div className="flex items-center">
      <Button
        variant="ghost"
        size="icon"
        className="h-8 w-8"
        aria-label={previous}
        aria-disabled={onPrevious ? undefined : 'true'}
        onClick={() => onPrevious?.()}
      >
        <ChevronLeftIcon className="h-4 w-4" aria-hidden="true" />
      </Button>
      <Spoken as="span" className="tabular-nums">
        {label}
      </Spoken>
      <Button
        variant="ghost"
        size="icon"
        className="h-8 w-8"
        aria-label={next}
        aria-disabled={onNext ? undefined : 'true'}
        onClick={() => onNext?.()}
      >
        <ChevronRightIcon className="h-4 w-4" aria-hidden="true" />
      </Button>
    </div>
  );
}

export default SourcePane;
