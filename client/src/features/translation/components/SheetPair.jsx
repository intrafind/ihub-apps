// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import Button from '../../../shared/components/Button';
import Icon from '../../../shared/components/Icon';
import LoadingSpinner from '../../../shared/components/LoadingSpinner';
import { partKey } from '../utils/parts';
import { columnPixels, pageOfText, rowsOf, ROWS_PER_PAGE } from '../utils/sheetRows';
import { isOpen, languageProps } from '../utils/texts';
import Choice from './Choice';

const SIDES = ['original', 'translation'];
const ROW_NAME_PX = 44;
/** Around a table. */
const EDGES_PX = 34;

/** A cell with a text; a click opens it in the list. */
function TextCell({ cell, side, isSelected, onPlace }) {
  const isMarked = side === 'translation' && isOpen(cell.text);
  return (
    <button
      type="button"
      // The list beside has every text, and is quicker with the keyboard.
      tabIndex={-1}
      data-text={cell.id}
      data-mark={isSelected ? 'selected' : isMarked ? 'open' : undefined}
      onClick={() => onPlace(cell.text)}
      title={cell[side]}
      className={`absolute inset-0 flex cursor-pointer items-start overflow-hidden px-2 py-1.5 text-start focus:outline-hidden ${
        cell.isResult ? 'italic' : ''
      } ${
        isSelected
          ? 'bg-subtle-strong ring-2 ring-inset ring-focus'
          : isMarked
            ? 'ring-2 ring-inset ring-warning'
            : 'hover:bg-subtle'
      }`}
    >
      {cell[side]}
    </button>
  );
}

function Row({ row, columns, side, selectedId, onPlace }) {
  const cells = [];
  let next = 0;
  const addEmpty = until => {
    for (; next < until; next += 1) {
      cells.push(<td key={columns[next].name} className="border-b border-e border-line" />);
    }
  };
  for (const cell of row.cells) {
    if (cell.index < next) continue;
    addEmpty(cell.index);
    cells.push(
      <td
        key={columns[cell.index].name}
        colSpan={cell.span}
        className={`relative overflow-hidden border-b border-e border-line px-2 py-1.5 align-top ${
          cell.isNumber ? 'text-end tabular-nums text-fg-muted' : ''
        } ${cell.isResult && !cell.isNumber ? 'italic text-fg-muted' : ''}`}
      >
        {cell.text?.id ? (
          <TextCell cell={cell} side={side} isSelected={cell.id === selectedId} onPlace={onPlace} />
        ) : (
          <div className="overflow-hidden" style={{ maxHeight: row.height - 12 }}>
            {cell[side]}
          </div>
        )}
      </td>
    );
    next = cell.index + cell.span;
  }
  addEmpty(columns.length);
  return (
    <tr style={{ height: row.height }}>
      <th
        scope="row"
        className="sticky start-0 z-10 border-b border-e border-line-control bg-subtle px-2 py-1.5 text-end align-top text-xs font-normal text-fg-muted"
      >
        {row.number}
      </th>
      {cells}
    </tr>
  );
}

/** One side as a table: rows and columns have the names they have in Excel. */
function SheetTable({ side, sheet, rows, language, selectedId, onPlace, areaRef, onScroll }) {
  const { t } = useTranslation();
  const name = t(`documentTranslation.review.${side}`);
  const widths = sheet.columns.map(columnPixels);
  return (
    <figure className="flex min-h-0 min-w-0 flex-1 basis-0 flex-col">
      <figcaption className="px-4 pb-1 pt-3 text-sm font-medium text-fg">{name}</figcaption>
      <div
        ref={areaRef}
        onScroll={onScroll}
        // Scrolled with the arrow keys when it has the focus.
        // eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- a scrollable region needs one
        tabIndex={0}
        role="region"
        aria-label={`${sheet.name}, ${name}`}
        className="mx-4 mb-4 min-h-0 overflow-auto border border-line-control bg-surface focus:outline-hidden focus-visible:ring-2 focus-visible:ring-focus"
      >
        <table
          className="table-fixed border-separate border-spacing-0 text-sm leading-5 text-fg"
          style={{ width: ROW_NAME_PX + widths.reduce((sum, width) => sum + width, 0) }}
          {...languageProps(language)}
          // Column A stays on the left, as in the file.
          dir="ltr"
        >
          <colgroup>
            <col style={{ width: ROW_NAME_PX }} />
            {sheet.columns.map(({ name: column }, index) => (
              <col key={column} style={{ width: widths[index] }} />
            ))}
          </colgroup>
          <thead>
            <tr>
              <td className="sticky start-0 top-0 z-20 border-b border-e border-line-control bg-subtle" />
              {sheet.columns.map(({ name: column }) => (
                <th
                  key={column}
                  scope="col"
                  className="sticky top-0 z-10 border-b border-e border-line-control bg-subtle px-2 py-1 text-center text-xs font-normal text-fg-muted"
                >
                  {column}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map(row => (
              <Row
                key={row.number}
                row={row}
                columns={sheet.columns}
                side={side}
                selectedId={selectedId}
                onPlace={onPlace}
              />
            ))}
          </tbody>
        </table>
      </div>
    </figure>
  );
}

function RowPager({ sheet, page, total, onPage }) {
  const { t } = useTranslation();
  const from = (page - 1) * ROWS_PER_PAGE;
  const to = Math.min(sheet.rows.length, from + ROWS_PER_PAGE);
  return (
    <div className="flex items-center">
      <Button
        variant="ghost"
        size="icon"
        disabled={page <= 1}
        aria-label={t('documentTranslation.sheet.previousRows')}
        onClick={() => onPage(page - 1)}
      >
        <Icon name="chevron-left" size="sm" />
      </Button>
      <span className="whitespace-nowrap text-sm text-fg">
        {t('documentTranslation.sheet.rows', {
          from: sheet.rows[from].number,
          to: sheet.rows[to - 1].number
        })}
      </span>
      <Button
        variant="ghost"
        size="icon"
        disabled={page >= total}
        aria-label={t('documentTranslation.sheet.nextRows')}
        onClick={() => onPage(page + 1)}
      >
        <Icon name="chevron-right" size="sm" />
      </Button>
    </div>
  );
}

const tablePixels = sheet =>
  (sheet?.columns || []).reduce((sum, column) => sum + columnPixels(column), ROW_NAME_PX);

/** The width of an element, kept up to date. */
function useInnerWidth() {
  const ref = useRef(null);
  const [width, setWidth] = useState(0);
  useEffect(() => {
    const observer = new ResizeObserver(([{ contentRect }]) => setWidth(contentRect.width));
    observer.observe(ref.current);
    return () => observer.disconnect();
  }, []);
  return [ref, width];
}

/** Bring a cell into view without moving the page around the table. */
function scrollToCell(area, id) {
  const cell = area?.querySelector(`[data-text="${id}"]`)?.closest('td');
  if (!cell) return;
  const { top, left, bottom, right } = cell.getBoundingClientRect();
  const view = area.getBoundingClientRect();
  if (top < view.top + 32 || bottom > view.bottom) {
    area.scrollTop += top - view.top - view.height / 3;
  }
  if (left < view.left + ROW_NAME_PX || right > view.right) {
    area.scrollLeft += left - view.left - ROW_NAME_PX - 8;
  }
}

/**
 * A sheet of the original and of the translation as tables that scroll
 * together. Without charts and layout: for these there is Excel.
 *
 * @param {Object} props
 * @param {string} props.format
 * @param {Object} props.record - The translation: its languages.
 * @param {{ sheet: Object|null, hasFailed: boolean, retry: Function }} props.source - From `useSheet`.
 * @param {Object[]} props.texts
 * @param {number|null} props.selectedId
 * @param {(text: Object) => void} props.onPlace - The text of a cell was clicked.
 * @param {boolean} props.isNarrow - Room for one table only.
 */
function SheetPair({ format, record, source, texts, selectedId, onPlace, isNarrow }) {
  const { t } = useTranslation();
  const [single, setSingle] = useState('translation');
  const [chosen, setChosen] = useState(null);
  const [areaRef, room] = useInnerWidth();
  // A page that was turned stays until another text is chosen.
  const [turned, setTurned] = useState({ page: 1, by: null });
  const areasRef = useRef({});
  const { sheet, hasFailed, retry } = source;
  const byId = useMemo(() => new Map(texts.map(text => [text.id, text])), [texts]);
  const total = sheet ? Math.max(1, Math.ceil(sheet.rows.length / ROWS_PER_PAGE)) : 1;
  const ofText = sheet && turned.by !== selectedId ? pageOfText(sheet, selectedId) : null;
  const page = Math.min(ofText ?? turned.page, total);
  const rows = useMemo(() => (sheet ? rowsOf(sheet, byId, page) : []), [sheet, byId, page]);
  // Beside each other when every column is in view then; else the sheet gets the whole width.
  const isWideSheet = tablePixels(sheet) + EDGES_PX > room / 2;
  const arrangement = isNarrow ? 'single' : chosen || (isWideSheet ? 'stacked' : 'sideBySide');
  const shown = arrangement === 'single' ? [single] : SIDES;

  useEffect(() => {
    if (selectedId === null) return;
    for (const area of Object.values(areasRef.current)) scrollToCell(area, selectedId);
  }, [selectedId, sheet, page, single, arrangement]);

  const scrollOther = side => event => {
    const { scrollTop, scrollLeft } = event.currentTarget;
    const other = areasRef.current[side === 'original' ? 'translation' : 'original'];
    if (!other) return;
    // Setting the same position again raises no event, so the two do not push each other.
    if (other.scrollTop !== scrollTop) other.scrollTop = scrollTop;
    if (other.scrollLeft !== scrollLeft) other.scrollLeft = scrollLeft;
  };

  return (
    <section
      aria-label={t(partKey(format, 'pictures'))}
      className="flex min-h-0 min-w-0 flex-1 flex-col bg-subtle"
    >
      <div className="flex flex-wrap items-center gap-2 border-b border-line bg-surface px-4 py-2">
        {!isNarrow && (
          <Choice
            label={t('documentTranslation.pictures.arrangement')}
            value={arrangement}
            onChange={setChosen}
            options={['stacked', 'sideBySide', 'single'].map(value => ({
              value,
              label: t(`documentTranslation.pictures.${value}`)
            }))}
          />
        )}
        {arrangement === 'single' && (
          <Choice
            label={t('documentTranslation.sheet.side')}
            value={single}
            onChange={setSingle}
            options={SIDES.map(value => ({
              value,
              label: t(`documentTranslation.review.${value}`)
            }))}
          />
        )}
        {total > 1 && (
          <RowPager
            sheet={sheet}
            page={page}
            total={total}
            onPage={number => setTurned({ page: number, by: selectedId })}
          />
        )}
      </div>
      <div
        ref={areaRef}
        className={`flex min-h-0 flex-1 ${arrangement === 'stacked' ? 'flex-col' : 'flex-row'}`}
      >
        {!sheet && (
          <div className="flex flex-1 items-center justify-center p-8">
            {hasFailed ? (
              <div className="text-center text-sm text-fg">
                <p>{t('documentTranslation.sheet.failed')}</p>
                <Button size="sm" variant="secondary" className="mt-3" onClick={retry}>
                  {t('documentTranslation.sheet.retry')}
                </Button>
              </div>
            ) : (
              <LoadingSpinner />
            )}
          </div>
        )}
        {sheet && sheet.rows.length === 0 && (
          <p className="flex-1 p-8 text-center text-fg-muted">
            {t('documentTranslation.sheet.noCells')}
          </p>
        )}
        {sheet?.rows.length > 0 &&
          shown.map(side => (
            <SheetTable
              key={side}
              side={side}
              sheet={sheet}
              rows={rows}
              language={side === 'original' ? record.sourceLanguage : record.targetLanguage}
              selectedId={selectedId}
              onPlace={onPlace}
              areaRef={element => {
                areasRef.current[side] = element;
              }}
              onScroll={scrollOther(side)}
            />
          ))}
      </div>
      <p
        className={`border-t border-line bg-surface px-4 py-2 text-xs text-fg-muted ${
          sheet?.isCut ? '' : 'hidden xl:block'
        }`}
      >
        {sheet?.isCut && `${t('documentTranslation.sheet.cut')} `}
        {t(partKey(format, 'otherProgram'))}
      </p>
    </section>
  );
}

export default SheetPair;
