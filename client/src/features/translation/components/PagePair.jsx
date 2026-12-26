// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import Button from '../../../shared/components/Button';
import Icon from '../../../shared/components/Icon';
import LoadingSpinner from '../../../shared/components/LoadingSpinner';
import { partKey } from '../utils/parts';
import PageCanvas from './PageCanvas';

const ZOOM_STEPS = [0.5, 0.75, 1, 1.5, 2, 3];
const FIT = 1;
const SIDES = ['original', 'translation'];
/** Around and between the pictures: the padding of the area, and the name above each picture. */
const SPACE = { edge: 16, gap: 16, caption: 28 };
const SMALLEST_WIDTH = 160;

/**
 * The marks do not follow light and dark mode: the picture below them does not
 * either. The white line keeps them visible on any slide.
 */
const MARK = {
  selected: { border: '2px solid #1d6fa5', boxShadow: '0 0 0 1.5px #fff, inset 0 0 0 1.5px #fff' },
  open: { border: '2px solid #c2410c', boxShadow: '0 0 0 1.5px #fff, inset 0 0 0 1.5px #fff' },
  other: { border: '2px solid transparent' }
};

const MARK_GAP_PX = 3;

const percent = part => `${part * 100}%`;

/** The size of an element's inside, kept up to date. */
function useInnerSize() {
  const ref = useRef(null);
  const [size, setSize] = useState({ width: 0, height: 0 });
  useEffect(() => {
    const observer = new ResizeObserver(([{ contentRect }]) =>
      setSize({ width: Math.floor(contentRect.width), height: Math.floor(contentRect.height) })
    );
    observer.observe(ref.current);
    return () => observer.disconnect();
  }, []);
  return [ref, size];
}

/** The widest picture with which everything is in view. */
function fittingWidth(size, ratio, arrangement) {
  const columns = arrangement === 'sideBySide' ? 2 : 1;
  const rows = arrangement === 'stacked' ? 2 : 1;
  const across = (size.width - SPACE.gap * (columns - 1)) / columns;
  const down = (size.height - SPACE.gap * (rows - 1)) / rows - SPACE.caption;
  return Math.max(SMALLEST_WIDTH, Math.floor(Math.min(across, down / ratio)));
}

/** Frames around the texts of a page. For the mouse only: the list beside does the same. */
function Marks({ places, side, onPlace }) {
  return places.map(({ key, box, text, isOpen, isSelected }) => {
    const look = isSelected ? 'selected' : isOpen && side === 'translation' ? 'open' : 'other';
    return (
      <button
        key={key}
        type="button"
        tabIndex={-1}
        aria-hidden="true"
        data-mark={look}
        onClick={() => onPlace(text)}
        className="absolute cursor-pointer rounded-xs"
        style={{
          ...MARK[look],
          // Around the text, not over it: a line of a page is only a few pixels high.
          left: `calc(${percent(box[0])} - ${MARK_GAP_PX}px)`,
          top: `calc(${percent(box[1])} - ${MARK_GAP_PX}px)`,
          width: `calc(${percent(box[2])} + ${2 * MARK_GAP_PX}px)`,
          height: `calc(${percent(box[3])} + ${2 * MARK_GAP_PX}px)`
        }}
      />
    );
  });
}

function UpdateLine({ hasFailed, onRetry }) {
  const { t } = useTranslation();
  return (
    <div
      className="absolute inset-x-0 bottom-0 flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2 text-sm"
      style={{ backgroundColor: 'rgb(17 24 39 / 0.9)', color: '#fff' }}
    >
      {t(`documentTranslation.pictures.${hasFailed ? 'updateFailed' : 'old'}`)}
      {hasFailed && (
        <button type="button" onClick={onRetry} className="underline">
          {t('documentTranslation.pictures.update')}
        </button>
      )}
    </div>
  );
}

function Picture({ side, pages, view, width, onPlace }) {
  const { t } = useTranslation();
  const name = t(`documentTranslation.review.${side}`);
  return (
    <figure className="shrink-0" style={{ width }}>
      <figcaption
        className="truncate text-sm font-medium text-fg"
        style={{ height: SPACE.caption, lineHeight: `${SPACE.caption}px` }}
      >
        {name}
      </figcaption>
      <div className="relative overflow-hidden ring-1 ring-line-control">
        <PageCanvas
          document={pages.document}
          page={view.page}
          width={width}
          ratio={view.ratio}
          label={`${view.name}, ${name}`}
        />
        {pages.document ? (
          <Marks places={view.places} side={side} onPlace={onPlace} />
        ) : (
          <div className="absolute inset-0 flex items-center justify-center">
            {pages.hasFailed ? (
              <Button size="sm" variant="secondary" onClick={pages.retry}>
                {t('documentTranslation.pictures.update')}
              </Button>
            ) : (
              <LoadingSpinner />
            )}
          </div>
        )}
        {pages.isOld && <UpdateLine hasFailed={pages.hasFailed} onRetry={pages.retry} />}
      </div>
    </figure>
  );
}

function Choice({ options, value, label, onChange }) {
  return (
    <div
      role="group"
      aria-label={label}
      className="flex shrink-0 divide-x divide-line-control overflow-hidden rounded-control border border-line-control"
    >
      {options.map(option => (
        <button
          key={option.value}
          type="button"
          aria-pressed={option.value === value}
          onClick={() => onChange(option.value)}
          className={`min-h-9 px-3 text-sm focus:outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-focus ${
            option.value === value
              ? 'bg-subtle-strong font-semibold text-fg'
              : 'text-fg-muted hover:bg-subtle'
          }`}
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}

function Pager({ page, total, onPage }) {
  const { t } = useTranslation();
  return (
    <div className="flex items-center">
      <Button
        variant="ghost"
        size="icon"
        disabled={page <= 1}
        aria-label={t('documentTranslation.pictures.previousPage')}
        onClick={() => onPage(page - 1)}
      >
        <Icon name="chevron-left" size="sm" />
      </Button>
      <span className="whitespace-nowrap text-sm text-fg">
        {t('documentTranslation.pictures.pageOf', { number: page, total })}
      </span>
      <Button
        variant="ghost"
        size="icon"
        disabled={page >= total}
        aria-label={t('documentTranslation.pictures.nextPage')}
        onClick={() => onPage(page + 1)}
      >
        <Icon name="chevron-right" size="sm" />
      </Button>
    </div>
  );
}

/**
 * A page of the original and the page of the translation with the same text,
 * with frames around the texts that need a look.
 *
 * @param {Object} props
 * @param {{ original: Object, translation: Object }} props.pages - From `usePages`.
 * @param {{ original: Object, translation: Object }} props.views - What each side shows:
 *   `{ page, name, ratio, places }`, with places from `placesOf`.
 * @param {string} props.format - Of the file.
 * @param {{ total: number, onPage: (page: number) => void }} [props.pager] - To turn the pages
 *   of the translation, where the parts of the file are not its pages.
 * @param {(text: Object) => void} props.onPlace - A text was clicked in a picture.
 * @param {boolean} props.isNarrow - Room for one picture only.
 */
function PagePair({ format, pages, views, pager, onPlace, isNarrow }) {
  const { t } = useTranslation();
  const [chosen, setChosen] = useState(pager ? 'sideBySide' : 'stacked');
  const [single, setSingle] = useState('translation');
  const [zoom, setZoom] = useState(FIT);
  const [areaRef, size] = useInnerSize();
  const arrangement = isNarrow ? 'single' : chosen;
  const shown = arrangement === 'single' ? [single] : SIDES;
  const width = fittingWidth(size, views.translation.ratio, arrangement) * zoom;
  const selectedKey = views.translation.places.find(place => place.isSelected)?.key;
  useEffect(() => {
    if (zoom <= FIT || !selectedKey) return;
    const marks = areaRef.current?.querySelectorAll('[data-mark="selected"]') || [];
    [...marks].at(-1)?.scrollIntoView({ block: 'center', inline: 'center' });
  }, [zoom, selectedKey, areaRef]);
  const step = by => setZoom(ZOOM_STEPS[ZOOM_STEPS.indexOf(zoom) + by]);

  return (
    <section
      aria-label={t(partKey(format, 'pictures'))}
      className="flex min-h-0 min-w-0 flex-1 flex-col bg-subtle"
    >
      <div className="flex flex-wrap items-center gap-2 border-b border-line bg-surface px-4 py-2">
        {!isNarrow && (
          <Choice
            label={t('documentTranslation.pictures.arrangement')}
            value={chosen}
            onChange={setChosen}
            options={(pager ? ['sideBySide', 'single'] : ['stacked', 'sideBySide', 'single']).map(
              value => ({
                value,
                label: t(`documentTranslation.pictures.${value}`)
              })
            )}
          />
        )}
        {arrangement === 'single' && (
          <Choice
            label={t('documentTranslation.pictures.side')}
            value={single}
            onChange={setSingle}
            options={SIDES.map(value => ({
              value,
              label: t(`documentTranslation.review.${value}`)
            }))}
          />
        )}
        {pager && <Pager page={views.translation.page} {...pager} />}
        <div className="flex items-center">
          <Button
            variant="ghost"
            size="icon"
            disabled={zoom === ZOOM_STEPS[0]}
            aria-label={t('documentTranslation.pictures.zoomOut')}
            onClick={() => step(-1)}
          >
            <Icon name="minus-circle" size="sm" />
          </Button>
          <button
            type="button"
            onClick={() => setZoom(FIT)}
            className="min-h-9 min-w-14 rounded-control px-1 text-sm text-fg hover:bg-subtle focus:outline-hidden focus-visible:ring-2 focus-visible:ring-focus"
          >
            {zoom === FIT
              ? t('documentTranslation.pictures.fit')
              : percent(zoom).replace('%', ' %')}
          </button>
          <Button
            variant="ghost"
            size="icon"
            disabled={zoom === ZOOM_STEPS.at(-1)}
            aria-label={t('documentTranslation.pictures.zoomIn')}
            onClick={() => step(1)}
          >
            <Icon name="plus" size="sm" />
          </Button>
        </div>
      </div>
      <div
        ref={areaRef}
        // Scrolled with the arrow keys when it has the focus.
        // eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- a scrollable region needs one
        tabIndex={0}
        role="region"
        aria-label={t(partKey(format, 'pictures'))}
        className="min-h-0 flex-1 overflow-auto focus:outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-focus"
        style={{ padding: SPACE.edge }}
      >
        {size.width > 0 && (
          <div
            className={`mx-auto flex w-max ${arrangement === 'sideBySide' ? 'flex-row' : 'flex-col'}`}
            style={{ gap: SPACE.gap }}
          >
            {shown.map(side => (
              <Picture
                key={side}
                side={side}
                pages={pages[side]}
                view={views[side]}
                width={width}
                onPlace={onPlace}
              />
            ))}
          </div>
        )}
      </div>
      <p className="hidden border-t border-line bg-surface px-4 py-2 text-xs text-fg-muted xl:block">
        {t(partKey(format, 'otherProgram'))}
      </p>
    </section>
  );
}

export default PagePair;
