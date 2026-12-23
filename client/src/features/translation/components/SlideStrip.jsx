// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useTranslation } from 'react-i18next';
import Badge from '../../../shared/components/Badge';
import Button from '../../../shared/components/Button';
import Icon from '../../../shared/components/Icon';

/** The slides with the number of open places; on a narrow screen two arrows. */
function SlideStrip({ slides, slide, openCounts, onSlide }) {
  const { t } = useTranslation();
  const nameOf = number => {
    const open = openCounts.get(number) || 0;
    const name = t('documentTranslation.review.slide', { number });
    return open ? `${name}, ${t('documentTranslation.review.left', { count: open })}` : name;
  };
  const moveWithKeys = event => {
    const to = {
      ArrowDown: Math.min(slides, slide + 1),
      ArrowUp: Math.max(1, slide - 1),
      Home: 1,
      End: slides
    }[event.key];
    // With Alt the arrows go from place to place.
    if (!to || event.altKey) return;
    event.preventDefault();
    onSlide(to);
    event.currentTarget.closest('ul').querySelector(`[data-slide="${to}"]`)?.focus();
  };
  return (
    <>
      <nav
        aria-label={t('documentTranslation.review.slides')}
        className="hidden w-40 shrink-0 overflow-y-auto border-e border-line p-2 md:block"
      >
        <ul>
          {Array.from({ length: slides }, (_, index) => index + 1).map(number => (
            <li key={number}>
              <button
                type="button"
                data-slide={number}
                // One stop for Tab; the arrow keys go on from there.
                tabIndex={number === slide ? 0 : -1}
                aria-current={number === slide ? 'true' : undefined}
                aria-label={nameOf(number)}
                onClick={() => onSlide(number)}
                onKeyDown={moveWithKeys}
                className={`flex min-h-9 w-full items-center justify-between gap-2 rounded-control px-3 text-sm focus:outline-hidden focus-visible:ring-2 focus-visible:ring-focus ${
                  number === slide
                    ? 'bg-subtle-strong font-semibold text-fg'
                    : 'text-fg-muted hover:bg-subtle'
                }`}
              >
                {t('documentTranslation.review.slide', { number })}
                {openCounts.has(number) && (
                  <Badge tone="warning" icon={<Icon name="exclamation-triangle" size="xs" />}>
                    {openCounts.get(number)}
                  </Badge>
                )}
              </button>
            </li>
          ))}
        </ul>
      </nav>
      <div className="flex items-center justify-between gap-2 border-b border-line px-4 py-2 md:hidden">
        <Button
          variant="ghost"
          size="icon"
          disabled={slide === 1}
          aria-label={t('documentTranslation.review.previousSlide')}
          onClick={() => onSlide(slide - 1)}
        >
          <Icon name="chevron-left" size="sm" />
        </Button>
        <span className="text-sm font-medium text-fg">
          {t('documentTranslation.review.slideOf', { number: slide, total: slides })}
        </span>
        <Button
          variant="ghost"
          size="icon"
          disabled={slide === slides}
          aria-label={t('documentTranslation.review.nextSlide')}
          onClick={() => onSlide(slide + 1)}
        >
          <Icon name="chevron-right" size="sm" />
        </Button>
      </div>
    </>
  );
}

export default SlideStrip;
