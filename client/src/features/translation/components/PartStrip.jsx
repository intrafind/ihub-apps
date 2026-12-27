// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useTranslation } from 'react-i18next';
import Badge from '../../../shared/components/Badge';
import Button from '../../../shared/components/Button';
import Icon from '../../../shared/components/Icon';
import { isPagePerPart, partKey } from '../utils/parts';
import PageCanvas from './PageCanvas';

const THUMB_WIDTH_PX = 112;

/**
 * The slides or chapters with the number of open places; on a narrow screen
 * two arrows.
 *
 * @param {Object} props
 * @param {string} props.format - Of the file.
 * @param {string[]} props.names - Of the parts, the first one first.
 * @param {number} props.part - The one that is shown, from 1.
 * @param {{ document: Object, ratio: number }} [props.pages] - Of the translation, for small pictures.
 */
function PartStrip({ format, names, part, openCounts, pages, onPart }) {
  const { t } = useTranslation();
  const total = names.length;
  const nameOf = number => {
    const open = openCounts.get(number) || 0;
    const name = names[number - 1];
    return open ? `${name}, ${t('documentTranslation.review.left', { count: open })}` : name;
  };
  const moveWithKeys = event => {
    const to = {
      ArrowDown: Math.min(total, part + 1),
      ArrowUp: Math.max(1, part - 1),
      Home: 1,
      End: total
    }[event.key];
    // With Alt the arrows go from place to place.
    if (!to || event.altKey) return;
    event.preventDefault();
    onPart(to);
    event.currentTarget.closest('ul').querySelector(`[data-part="${to}"]`)?.focus();
  };
  return (
    <>
      <nav
        aria-label={t(partKey(format, 'list'))}
        className={`hidden shrink-0 overflow-y-auto border-e border-line p-2 md:block ${
          isPagePerPart(format) ? 'w-40' : 'w-56'
        }`}
      >
        <ul>
          {names
            .map((_, index) => index + 1)
            .map(number => (
              <li key={number}>
                <button
                  type="button"
                  data-part={number}
                  // One stop for Tab; the arrow keys go on from there.
                  tabIndex={number === part ? 0 : -1}
                  aria-current={number === part ? 'true' : undefined}
                  aria-label={nameOf(number)}
                  onClick={() => onPart(number)}
                  onKeyDown={moveWithKeys}
                  className={`relative flex min-h-9 w-full items-center gap-2 rounded-control text-sm ${
                    pages ? 'px-1 py-1.5' : 'justify-between px-3 py-1.5'
                  } focus:outline-hidden focus-visible:ring-2 focus-visible:ring-focus ${
                    number === part
                      ? 'bg-subtle-strong font-semibold text-fg'
                      : 'text-fg-muted hover:bg-subtle'
                  }`}
                >
                  {pages ? (
                    <>
                      <span className="w-4 shrink-0 text-end text-xs">{number}</span>
                      <span
                        className={`shrink-0 ring-1 ${number === part ? 'ring-2 ring-primary' : 'ring-line-control'}`}
                      >
                        <PageCanvas
                          document={pages.document}
                          page={number}
                          width={THUMB_WIDTH_PX}
                          ratio={pages.ratio}
                        />
                      </span>
                    </>
                  ) : (
                    <span className="line-clamp-2 min-w-0 break-words text-start">
                      {names[number - 1]}
                    </span>
                  )}
                  {openCounts.has(number) && (
                    // The colour of a badge lets a dark page shine through, and so a picture too.
                    <span className={pages ? 'absolute end-2 top-2.5 rounded-full bg-surface' : ''}>
                      <Badge tone="warning" icon={<Icon name="exclamation-triangle" size="xs" />}>
                        {openCounts.get(number)}
                      </Badge>
                    </span>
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
          disabled={part === 1}
          aria-label={t(partKey(format, 'previous'))}
          onClick={() => onPart(part - 1)}
        >
          <Icon name="chevron-left" size="sm" />
        </Button>
        <span className="min-w-0 truncate text-sm font-medium text-fg">
          {t(partKey(format, 'of'), { name: names[part - 1], number: part, total })}
        </span>
        <Button
          variant="ghost"
          size="icon"
          disabled={part === total}
          aria-label={t(partKey(format, 'next'))}
          onClick={() => onPart(part + 1)}
        >
          <Icon name="chevron-right" size="sm" />
        </Button>
      </div>
    </>
  );
}

export default PartStrip;
