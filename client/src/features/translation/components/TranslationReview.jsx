// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { fetchTranslationTexts } from '../../../api/endpoints/documentTranslations';
import Button from '../../../shared/components/Button';
import { useAnnounce } from '../../../shared/announce/AnnouncerProvider';
import { usePlatformConfig } from '../../../shared/contexts/PlatformConfigContext';
import useMediaQuery from '../../../shared/hooks/useMediaQuery';
import Icon from '../../../shared/components/Icon';
import LoadingSpinner from '../../../shared/components/LoadingSpinner';
import { apiErrorMessage } from '../../../utils/apiErrorMessage';
import { isInPart, isTableFormat } from '../../../../../shared/documentTranslation/translation.js';
import { usePageViews } from '../hooks/usePageViews';
import { usePages } from '../hooks/usePages';
import { useSheet } from '../hooks/useSheet';
import { useTextChanges } from '../hooks/useTextChanges';
import { isPagePerPart, partKey, partNamesOf } from '../utils/parts';
import { isOpen, nextOpen, openByPart, previousOpen } from '../utils/texts';
import PagePair from './PagePair';
import PartStrip from './PartStrip';
import SheetPair from './SheetPair';
import TextEntry from './TextEntry';
import AnnouncedError from '../../../shared/components/AnnouncedError';

/** Room for the parts, two pictures and the texts beside each other. */
const WIDE_QUERY = '(min-width: 1280px)';

/** The texts of a translation, read again after every change of it. */
function useTexts({ id, updatedAt }) {
  const [texts, setTexts] = useState(null);
  const [error, setError] = useState(null);
  useEffect(() => {
    const abort = new AbortController();
    fetchTranslationTexts(id, { signal: abort.signal })
      .then(fresh => {
        if (abort.signal.aborted) return;
        setTexts(fresh);
        setError(null);
      })
      .catch(cause => {
        if (!abort.signal.aborted) setError(cause);
      });
    return () => abort.abort();
  }, [id, updatedAt]);
  return { texts, error };
}

/** The pages of both files, when this installation can make them; else null. */
function usePagePair({ id, format, revision }) {
  const { t } = useTranslation();
  const announce = useAnnounce();
  const { platformConfig } = usePlatformConfig();
  // A PDF is its own picture; the others need a service that makes one.
  const hasPages = format === 'pdf' || platformConfig?.pdfPreview?.enabled === true;
  const isEnabled = hasPages && !isTableFormat(format);
  const original = usePages({ id, side: 'original', revision: 0, isEnabled });
  const translation = usePages({
    id,
    side: 'translation',
    revision,
    isEnabled,
    onUpdated: () => announce(t('documentTranslation.pictures.updated'))
  });
  return isEnabled ? { original, translation } : null;
}

function FilterButton({ pressed, onClick, children }) {
  return (
    <button
      type="button"
      aria-pressed={pressed}
      onClick={onClick}
      className={`min-h-9 px-3 text-sm focus:outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-focus ${
        pressed ? 'bg-subtle-strong font-semibold text-fg' : 'text-fg-muted hover:bg-subtle'
      }`}
    >
      {children}
    </button>
  );
}

/**
 * The check of a translation: part by part, the places that need a look
 * first, each with its original and what was found.
 */
function ReviewPanel({ record, texts, onChange }) {
  const { t } = useTranslation();
  const changes = useTextChanges(record, onChange);
  const pages = usePagePair(record);
  const isWide = useMediaQuery(WIDE_QUERY);
  const openCounts = useMemo(() => openByPart(texts), [texts]);
  const [part, setPart] = useState(() => (texts.find(isOpen) || texts[0]).part);
  const [showsAll, setShowsAll] = useState(() => !texts.some(isOpen));
  // Where the focus goes, and what is framed in the pictures.
  const [targetId, setTargetId] = useState(null);
  const [selectedId, setSelectedId] = useState(() =>
    // A sheet is larger than the screen: start where something is to do.
    isTableFormat(record.format) ? (texts.find(isOpen)?.id ?? null) : null
  );
  // What was dealt with on this part stays in the list, so nothing jumps away.
  const [handled, setHandled] = useState(() => new Set());
  const repeatsOf = useMemo(() => {
    const counts = new Map();
    for (const { source } of texts) counts.set(source, (counts.get(source) || 0) + 1);
    return counts;
  }, [texts]);

  const hasTables = isTableFormat(record.format);
  const sheet = useSheet({ id: record.id, part, isEnabled: hasTables });
  const isPictured = Boolean(pages) || hasTables;
  const inPart = texts.filter(text => isInPart(text, part));
  const shown = inPart.filter(
    text => showsAll || isOpen(text) || handled.has(text.id) || text.id in changes.drafts
  );

  const openPart = number => {
    setPart(number);
    setTargetId(null);
    setHandled(new Set());
  };
  const names = useMemo(() => partNamesOf(record, texts, t), [record, texts, t]);
  const pageViews = usePageViews({
    record,
    pages,
    texts,
    part,
    names,
    selectedId,
    onTurn: openPart
  });
  const select = text => {
    setSelectedId(text.id);
    pageViews.showText(text);
  };
  const goToPart = number => {
    openPart(number);
    pageViews.showText(texts.find(text => text.part === number));
  };
  const goToPlace = place => {
    if (!place) return;
    if (!isInPart(place, part)) goToPart(place.part);
    setTargetId(place.id);
    select(place);
  };
  const goToText = text => {
    if (!isOpen(text)) setShowsAll(true);
    goToPlace(text);
  };
  // Without a place yet, the first one of this part or a later one.
  const startId = targetId ?? texts.findLast(text => text.part < part)?.id;
  const goToNext = () => goToPlace(nextOpen(texts, startId));
  const moveWithKeys = event => {
    if (!event.altKey || !['ArrowDown', 'ArrowUp'].includes(event.key)) return;
    event.preventDefault();
    if (event.key === 'ArrowDown') goToNext();
    else goToPlace(previousOpen(texts, targetId ?? inPart[0]?.id));
  };
  useEffect(() => {
    document.addEventListener('keydown', moveWithKeys);
    return () => document.removeEventListener('keydown', moveWithKeys);
  });
  const handle = id => {
    setHandled(all => new Set(all).add(id));
    setTargetId(id);
    setSelectedId(id);
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col md:flex-row">
      <PartStrip
        format={record.format}
        names={names}
        part={part}
        openCounts={openCounts}
        // Only a slide is one page that can stand for it.
        pages={isPagePerPart(record.format) ? pages?.translation : null}
        onPart={goToPart}
      />
      <div className="flex min-h-0 min-w-0 flex-1 flex-col xl:flex-row">
        {pages && (
          <PagePair
            format={record.format}
            pages={pages}
            views={pageViews.views}
            pager={pageViews.pager}
            onPlace={goToText}
            isNarrow={!isWide}
          />
        )}
        {hasTables && (
          <SheetPair
            format={record.format}
            record={record}
            source={sheet}
            texts={texts}
            selectedId={selectedId}
            onPlace={goToText}
            isNarrow={!isWide}
          />
        )}
        <div
          className={
            isPictured
              ? 'min-h-0 min-w-0 flex-1 overflow-y-auto border-t border-line xl:w-80 xl:flex-none xl:border-s xl:border-t-0 2xl:w-96'
              : 'min-w-0 flex-1 overflow-y-auto'
          }
        >
          <div className="flex flex-wrap items-center gap-3 border-b border-line px-4 py-2">
            <div
              role="group"
              aria-label={t('documentTranslation.review.show')}
              className="flex shrink-0 divide-x divide-line-control overflow-hidden rounded-control border border-line-control"
            >
              <FilterButton pressed={!showsAll} onClick={() => setShowsAll(false)}>
                {t('documentTranslation.review.toCheck', { count: openCounts.get(part) || 0 })}
              </FilterButton>
              <FilterButton pressed={showsAll} onClick={() => setShowsAll(true)}>
                {t('documentTranslation.review.allTexts', { count: inPart.length })}
              </FilterButton>
            </div>
            <Button variant="secondary" disabled={openCounts.size === 0} onClick={goToNext}>
              {t('documentTranslation.review.next')}
            </Button>
          </div>
          <div className="mx-auto max-w-4xl px-4 py-4">
            {!isPictured && (
              <p className="mb-4 flex items-start gap-2 text-sm text-fg-muted">
                <Icon name="information-circle" size="sm" className="mt-0.5 shrink-0" />
                {t(partKey(record.format, 'noPictures'))}
              </p>
            )}
            <h2 className="sr-only">{names[part - 1]}</h2>
            {shown.length === 0 ? (
              <p className="py-6 text-center text-fg-muted">
                {t(partKey(record.format, inPart.length ? 'done' : 'empty'))}
              </p>
            ) : (
              <ul className="space-y-3">
                {shown.map(text => (
                  <TextEntry
                    key={text.id}
                    text={text}
                    record={record}
                    sheetName={text.part === part ? undefined : names[text.part - 1]}
                    draft={changes.drafts[text.id]}
                    state={changes.states[text.id]}
                    repeats={repeatsOf.get(text.source) - 1}
                    canUndo={changes.canUndo(text.id)}
                    onSelect={() => select(text)}
                    isSelected={isPictured && selectedId === text.id}
                    isTarget={targetId === text.id && !changes.drafts[text.id]}
                    onEdit={() => changes.edit(text)}
                    onDraft={draft => changes.setDraft(text.id, draft)}
                    onSave={() => {
                      handle(text.id);
                      changes.save(text);
                    }}
                    onCancel={() => {
                      handle(text.id);
                      changes.cancel(text.id);
                    }}
                    onUndo={() => {
                      handle(text.id);
                      changes.undo(text);
                    }}
                    onChecked={checked => {
                      handle(text.id);
                      changes.setChecked(text, checked);
                    }}
                  />
                ))}
              </ul>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

function TranslationReview({ record, onChange }) {
  const { t } = useTranslation();
  const { texts, error } = useTexts(record);
  if (texts?.length) return <ReviewPanel record={record} texts={texts} onChange={onChange} />;
  return (
    <div className="p-8 text-center">
      {error ? (
        <AnnouncedError
          className="text-fg"
          message={apiErrorMessage(error, t, t('documentTranslation.failed'))}
        />
      ) : (
        <LoadingSpinner />
      )}
    </div>
  );
}

export default TranslationReview;
