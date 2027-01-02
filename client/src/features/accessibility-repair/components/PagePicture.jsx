// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import Button from '../../../shared/components/Button';
import PageCanvas from '../../translation/components/PageCanvas';
import { useKeptFocus } from '../hooks/useKeptFocus';
import { usePageGeometry } from '../hooks/usePageGeometry';
import Loading from './Loading';

/** The same in light and dark mode, like the page below; the white line keeps it visible. */
const FRAME = {
  plain: { border: '1.5px solid #1d6fa5', boxShadow: '0 0 0 1px #fff' },
  selected: { border: '3px solid #c2410c', boxShadow: '0 0 0 1.5px #fff' }
};
const LARGEST_WIDTH = 900;

/** The width of an element, kept up to date. */
function useWidth() {
  const ref = useRef(null);
  const [width, setWidth] = useState(0);
  useEffect(() => {
    const observer = new ResizeObserver(([{ contentRect }]) =>
      setWidth(Math.min(LARGEST_WIDTH, Math.floor(contentRect.width)))
    );
    observer.observe(ref.current);
    return () => observer.disconnect();
  }, []);
  return [ref, width];
}

/** Numbers in the order of reading. For the eye only: the list beside says the same. */
function ReadingMarks({ list, geometry, selected, onSelect }) {
  return list.map(({ box }, index) =>
    box ? (
      <button
        key={index}
        type="button"
        tabIndex={-1}
        aria-hidden="true"
        data-mark={index}
        // Not for a screen reader, so a click must not put the focus here.
        onMouseDown={event => event.preventDefault()}
        onClick={() => onSelect(index)}
        className="absolute cursor-pointer"
        style={{
          ...FRAME[selected === index ? 'selected' : 'plain'],
          // The page below keeps its colours too.
          forcedColorAdjust: 'none',
          ...geometry.placeOf(box)
        }}
      >
        <span
          className="absolute left-0 top-0 min-w-4 px-0.5 text-center text-xs font-semibold leading-4"
          style={{
            backgroundColor: selected === index ? '#c2410c' : '#1d6fa5',
            color: '#fff',
            // Beside the first letter, not over it.
            transform: 'translate(-100%, 0)'
          }}
        >
          {index + 1}
        </span>
      </button>
    ) : null
  );
}

/**
 * A page of the original or of the copy.
 *
 * @param {Object} props
 * @param {Object} props.pages - From `usePages`.
 * @param {number} props.page
 * @param {string} props.title - Above the picture.
 * @param {string} props.label - What a screen reader says for the picture.
 * @param {Object[]} [props.list] - Draw this reading list on the page.
 */
function PagePicture({ pages, page, title, label, list, selected, onSelect }) {
  const { t } = useTranslation();
  const [ref, width] = useWidth();
  const geometry = usePageGeometry(pages.document, page);
  const ratio = geometry?.ratio || pages.ratio;
  const { headingRef, area } = useKeptFocus(pages.hasFailed ? 'failed' : 'page');
  return (
    <figure ref={ref} {...area} className="min-w-0 flex-1">
      <figcaption
        ref={headingRef}
        tabIndex={-1}
        className="mb-1 text-sm font-medium text-fg focus:outline-hidden"
      >
        {title}
      </figcaption>
      <div
        className="relative ring-1 ring-line-control forced-colors:border"
        style={{ width: width || undefined, height: width ? width * ratio : undefined }}
      >
        <PageCanvas
          document={pages.document}
          page={page}
          width={width}
          ratio={ratio}
          label={label}
        />
        {!pages.document && (
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 text-sm">
            {pages.hasFailed ? (
              <>
                {/* On the white of a page, also in dark mode. */}
                <p style={{ color: '#111827' }}>{t('accessibilityRepair.file.pictureFailed')}</p>
                <Button size="sm" variant="secondary" onClick={pages.retry}>
                  {t('common.tryAgain')}
                </Button>
              </>
            ) : (
              <Loading isOnPaper />
            )}
          </div>
        )}
        {geometry && list && (
          <ReadingMarks list={list} geometry={geometry} selected={selected} onSelect={onSelect} />
        )}
        {pages.isOld && (
          <p
            className="absolute inset-x-0 bottom-0 px-3 py-2 text-sm"
            style={{ backgroundColor: 'rgb(17 24 39 / 0.9)', color: '#fff' }}
          >
            {t(`accessibilityRepair.file.${pages.hasFailed ? 'pictureFailed' : 'writing'}`)}
          </p>
        )}
      </div>
    </figure>
  );
}

export default PagePicture;
