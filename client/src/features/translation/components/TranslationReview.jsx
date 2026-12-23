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
import { usePages } from '../hooks/usePages';
import { useTextChanges } from '../hooks/useTextChanges';
import { placesOf } from '../utils/places';
import { isOpen, nextOpen, openBySlide, previousOpen } from '../utils/texts';
import PagePair from './PagePair';
import SlideStrip from './SlideStrip';
import TextEntry from './TextEntry';
import AnnouncedError from '../../../shared/components/AnnouncedError';

/** Room for the slides, two pictures and the texts beside each other. */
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
function usePagePair({ id, revision }) {
  const { t } = useTranslation();
  const announce = useAnnounce();
  const { platformConfig } = usePlatformConfig();
  const isEnabled = platformConfig?.pdfPreview?.enabled === true;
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
 * The check of a translation: slide by slide, the places that need a look
 * first, each with its original and what was found.
 */
function ReviewPanel({ record, texts, onChange }) {
  const { t } = useTranslation();
  const changes = useTextChanges(record, onChange);
  const pages = usePagePair(record);
  const isWide = useMediaQuery(WIDE_QUERY);
  const openCounts = useMemo(() => openBySlide(texts), [texts]);
  const [slide, setSlide] = useState(() => (texts.find(isOpen) || texts[0]).slide);
  const [showsAll, setShowsAll] = useState(() => !texts.some(isOpen));
  // Where the focus goes, and what is framed in the pictures.
  const [targetId, setTargetId] = useState(null);
  const [selectedId, setSelectedId] = useState(null);
  // What was dealt with on this slide stays in the list, so nothing jumps away.
  const [handled, setHandled] = useState(() => new Set());
  const repeatsOf = useMemo(() => {
    const counts = new Map();
    for (const { source } of texts) counts.set(source, (counts.get(source) || 0) + 1);
    return counts;
  }, [texts]);

  const onSlide = texts.filter(text => text.slide === slide);
  const shown = onSlide.filter(
    text => showsAll || isOpen(text) || handled.has(text.id) || text.id in changes.drafts
  );

  const goToSlide = number => {
    setSlide(number);
    setTargetId(null);
    setHandled(new Set());
  };
  const goToPlace = place => {
    if (!place) return;
    if (place.slide !== slide) goToSlide(place.slide);
    setTargetId(place.id);
    setSelectedId(place.id);
  };
  const goToText = text => {
    if (!isOpen(text)) setShowsAll(true);
    goToPlace(text);
  };
  // Without a place yet, the first one of this slide or a later one.
  const startId = targetId ?? texts.findLast(text => text.slide < slide)?.id;
  const goToNext = () => goToPlace(nextOpen(texts, startId));
  const moveWithKeys = event => {
    if (!event.altKey || !['ArrowDown', 'ArrowUp'].includes(event.key)) return;
    event.preventDefault();
    if (event.key === 'ArrowDown') goToNext();
    else goToPlace(previousOpen(texts, targetId ?? onSlide[0]?.id));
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
      <SlideStrip
        slides={record.slides}
        slide={slide}
        openCounts={openCounts}
        pages={pages?.translation}
        onSlide={goToSlide}
      />
      <div className="flex min-h-0 min-w-0 flex-1 flex-col xl:flex-row">
        {pages && (
          <PagePair
            pages={pages}
            slide={slide}
            places={placesOf(onSlide, selectedId)}
            onPlace={goToText}
            isNarrow={!isWide}
          />
        )}
        <div
          className={
            pages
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
                {t('documentTranslation.review.toCheck', { count: openCounts.get(slide) || 0 })}
              </FilterButton>
              <FilterButton pressed={showsAll} onClick={() => setShowsAll(true)}>
                {t('documentTranslation.review.allTexts', { count: onSlide.length })}
              </FilterButton>
            </div>
            <Button variant="secondary" disabled={openCounts.size === 0} onClick={goToNext}>
              {t('documentTranslation.review.next')}
            </Button>
          </div>
          <div className="mx-auto max-w-4xl px-4 py-4">
            {!pages && (
              <p className="mb-4 flex items-start gap-2 text-sm text-fg-muted">
                <Icon name="information-circle" size="sm" className="mt-0.5 shrink-0" />
                {t('documentTranslation.review.noPictures')}
              </p>
            )}
            <h2 className="sr-only">{t('documentTranslation.review.slide', { number: slide })}</h2>
            {shown.length === 0 ? (
              <p className="py-6 text-center text-fg-muted">
                {t(
                  onSlide.length
                    ? 'documentTranslation.review.slideDone'
                    : 'documentTranslation.review.slideEmpty'
                )}
              </p>
            ) : (
              <ul className="space-y-3">
                {shown.map(text => (
                  <TextEntry
                    key={text.id}
                    text={text}
                    record={record}
                    draft={changes.drafts[text.id]}
                    state={changes.states[text.id]}
                    repeats={repeatsOf.get(text.source) - 1}
                    canUndo={changes.canUndo(text.id)}
                    onSelect={() => setSelectedId(text.id)}
                    isSelected={Boolean(pages) && selectedId === text.id}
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
