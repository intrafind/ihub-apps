// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import Icon from '../../../shared/components/Icon';
import { useAnnounce } from '../../../shared/announce/AnnouncerProvider';
import LoadingSpinner from '../../../shared/components/LoadingSpinner';
import { apiErrorMessage } from '../../../utils/apiErrorMessage';
import { getLocalizedContent } from '../../../utils/localizeContent';
import { BLACK_OUT_TEXT, REDACTION_KINDS } from '../../../../../shared/redaction/kinds.js';
import { changeRedactionFindings, fetchRedactionFindings, fetchRedactionUnits } from '../api';
import PdfPages from './PdfPages';

const isActive = finding => finding.state !== 'removed';

/** Kinds a person picks for text they mark themselves. */
// A picture is found in a Word file, never picked for text.
const PICKABLE_KINDS = REDACTION_KINDS.filter(kind => kind !== 'other' && kind !== 'picture');

/** The hint keys under each output choice, by the job's format. */
const OUTPUT_HINTS = { pdf: 'outputHintsPdf', docx: 'outputHintsDocx' };

const WORD_CHAR = /[\p{L}\p{N}_]/u;

/** Every whole-word place of `value` in the lines, case left aside. */
export function placesInUnits(units, value) {
  const wanted = value.trim();
  if (!wanted) return [];
  // A case-insensitive search on the line itself, so offsets always fit it.
  const pattern = new RegExp(wanted.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'giu');
  const places = [];
  for (const unit of units) {
    for (const match of unit.text.matchAll(pattern)) {
      const at = match.index;
      const end = at + match[0].length;
      const before = at > 0 ? unit.text[at - 1] : '';
      const after = end < unit.text.length ? unit.text[end] : '';
      const cutsWord =
        (before && WORD_CHAR.test(before) && WORD_CHAR.test(unit.text[at])) ||
        (after && WORD_CHAR.test(after) && WORD_CHAR.test(unit.text[end - 1]));
      if (!cutsWord) places.push({ unit: unit.id, start: at, end });
    }
  }
  return places;
}

const endInUnit = finding => finding.unitStart + (finding.end - finding.start);

/** Whether a finding and a place share text. */
const touches = (finding, place) =>
  finding.unit === place.unit && finding.unitStart < place.end && place.start < endInUnit(finding);

const samePlace = (a, b) => a.unit === b.unit && a.start === b.start && a.end === b.end;

/** The places no ticked finding covers yet. The name in an e-mail address goes with the address. */
function openPlaces(places, findings) {
  const active = findings.filter(isActive);
  return places.filter(place => !active.some(finding => touches(finding, place)));
}

/**
 * How often the marked text is in the document, and which of its places are
 * not redacted yet. The marked place itself always counts, also when it is
 * only part of a word.
 *
 * @returns {{total: number, listed: number, covered: boolean, open: Object[]}}
 *   `covered`: the marked place itself is redacted already
 */
export function matchesOfSelection(units, findings, selection) {
  const { unit, start, end, text } = selection;
  const here = { unit, start, end };
  const others = placesInUnits(units, text).filter(
    place => place.unit !== unit || place.end <= start || end <= place.start
  );
  const covered = findings.some(
    finding =>
      isActive(finding) &&
      finding.unit === unit &&
      finding.unitStart <= start &&
      end <= endInUnit(finding)
  );
  const open = [...(covered ? [] : [here]), ...openPlaces(others, findings)];
  const total = others.length + 1;
  return { total, listed: total - open.length, covered, open };
}

/**
 * Bring an element into view: inside its scrolling box first, so the rest of
 * the page moves only when the box itself is out of sight.
 */
function reveal(container, element) {
  if (!container || !element) return;
  const scrolls = container.scrollHeight > container.clientHeight;
  if (scrolls) {
    const box = container.getBoundingClientRect();
    const rect = element.getBoundingClientRect();
    container.scrollTop += rect.top - box.top - (container.clientHeight - rect.height) / 2;
  }
  element.scrollIntoView?.({ block: scrolls ? 'nearest' : 'center' });
}

/** Where a finding is, for the list: its page in a PDF, its line in a text. */
function placeOf(finding, t) {
  const page = finding.boxes?.[0]?.page;
  if (page) return t('redaction.pageN', { n: page });
  if (finding.unit) return t('redaction.lineN', { n: Number(String(finding.unit).slice(1)) });
  return '';
}

/** The findings of each line, sorted by where they start in it. */
function findingsByUnit(findings) {
  const byUnit = new Map();
  for (const finding of findings) {
    if (!finding.unit) continue;
    if (!byUnit.has(finding.unit)) byUnit.set(finding.unit, []);
    byUnit.get(finding.unit).push(finding);
  }
  for (const [unit, list] of byUnit) {
    // Text that is redacted shows as redacted, also where an unticked finding overlaps it.
    const active = list.filter(isActive);
    const shown = list.filter(
      finding =>
        isActive(finding) ||
        !active.some(other =>
          touches(other, { unit, start: finding.unitStart, end: endInUnit(finding) })
        )
    );
    byUnit.set(
      unit,
      shown.sort((a, b) => a.unitStart - b.unitStart)
    );
  }
  return byUnit;
}

/** A line cut into plain and found pieces, for highlighting. */
function piecesOf(unit, sorted = []) {
  const pieces = [];
  let at = 0;
  for (const finding of sorted) {
    const start = Math.max(finding.unitStart, at);
    const end = Math.min(finding.unitStart + (finding.end - finding.start), unit.text.length);
    if (end <= start) continue;
    if (start > at) pieces.push({ from: at, text: unit.text.slice(at, start) });
    pieces.push({ from: start, text: unit.text.slice(start, end), finding });
    at = end;
  }
  if (at < unit.text.length) pieces.push({ from: at, text: unit.text.slice(at) });
  return pieces;
}

/** The line and the offset in it of a point of a DOM selection, or null. */
function pointOf(node, offset) {
  const element = node?.nodeType === 3 ? node.parentElement : node;
  const piece = element?.closest?.('[data-from]');
  const line = element?.closest?.('[data-unit]');
  if (!piece || !line) return null;
  return { unit: line.dataset.unit, offset: Number(piece.dataset.from) + offset };
}

/**
 * The review step: the document with what was found marked, a list to untick
 * findings, and two ways to add text (select it, or type it).
 */
export default function RedactionReview({ job, busy, onApply, onCancel }) {
  const { t, i18n } = useTranslation();
  const [units, setUnits] = useState(null);
  const [findings, setFindings] = useState([]);
  const [error, setError] = useState(null);
  const [saving, setSaving] = useState(false);
  const [selection, setSelection] = useState(null);
  const [selectionKind, setSelectionKind] = useState('name');
  const [typed, setTyped] = useState('');
  const [typedKind, setTypedKind] = useState('name');
  const [output, setOutput] = useState(job.outputs?.[0] || 'blackOut');
  const [deleteOriginal, setDeleteOriginal] = useState(true);
  const [focused, setFocused] = useState(null);
  // The finding the person chose, and the side to bring it into view on.
  const [selected, setSelected] = useState(null);
  const documentRef = useRef(null);
  const pagesRef = useRef(null);
  const listRef = useRef(null);
  const announce = useAnnounce();
  const isPdf = job.format === 'pdf';

  // Errors are shown in a box and said through the page's one live region.
  useEffect(() => {
    if (error) announce(error);
  }, [error, announce]);

  useEffect(() => {
    let stopped = false;
    Promise.all([fetchRedactionUnits(job.id), fetchRedactionFindings(job.id)])
      .then(([nextUnits, nextFindings]) => {
        if (stopped) return;
        setUnits(nextUnits);
        setFindings(nextFindings);
      })
      .catch(err => !stopped && setError(apiErrorMessage(err, t, t('redaction.loadFailed'))));
    return () => {
      stopped = true;
    };
  }, [job.id, t]);

  const change = useCallback(
    async changes => {
      setSaving(true);
      setError(null);
      try {
        const changed = await changeRedactionFindings(job.id, changes);
        setFindings(current => {
          const byId = new Map(current.map(finding => [finding.id, finding]));
          for (const finding of changed) byId.set(finding.id, finding);
          return [...byId.values()].sort((a, b) => a.start - b.start || a.end - b.end);
        });
        return changed;
      } catch (err) {
        setError(apiErrorMessage(err, t, t('redaction.changeFailed')));
        return [];
      } finally {
        setSaving(false);
      }
    },
    [job.id, t]
  );

  // After a render, because a finding that was just added is not in the page before.
  useEffect(() => {
    if (!selected) return;
    const { finding, show, focus } = selected;
    const byId = `[data-finding="${finding.id}"]`;
    if (show === 'list') {
      const row = listRef.current?.querySelector(byId);
      reveal(listRef.current, row);
      if (focus) row?.querySelector('input')?.focus({ preventScroll: true });
      return;
    }
    const container = documentRef.current || pagesRef.current;
    // A picture, or a finding inside a longer one, has no mark of its own: show its line.
    reveal(
      container,
      container?.querySelector(byId) || container?.querySelector(`[data-unit="${finding.unit}"]`)
    );
  }, [selected]);

  const showInList = finding => setSelected({ finding, show: 'list', focus: true });
  const showInDocument = finding => setSelected({ finding, show: 'document' });
  const highlighted = id => focused === id || selected?.finding.id === id;

  const active = useMemo(() => findings.filter(isActive), [findings]);
  const byUnit = useMemo(() => findingsByUnit(findings), [findings]);
  const unitsById = useMemo(() => new Map((units || []).map(unit => [unit.id, unit])), [units]);
  const matches = useMemo(
    () => (selection?.unit ? matchesOfSelection(units || [], findings, selection) : null),
    [units, findings, selection]
  );
  const lineNumberOf = unitId => Number(String(unitId).slice(1));

  const onMouseUp = () => {
    const current = window.getSelection?.();
    if (!current || current.isCollapsed || !documentRef.current) return setSelection(null);
    const start = pointOf(current.anchorNode, current.anchorOffset);
    const end = pointOf(current.focusNode, current.focusOffset);
    if (!start || !end || start.unit !== end.unit) {
      setSelection(start && end ? { tooLong: true } : null);
      return;
    }
    const from = Math.min(start.offset, end.offset);
    const to = Math.max(start.offset, end.offset);
    const unit = unitsById.get(start.unit);
    const marked = unit?.text.slice(from, to) || '';
    const text = marked.trim();
    if (!text) return setSelection(null);
    // A double click also marks the space after the word on some systems.
    const first = from + marked.indexOf(text);
    setSelected(null);
    setSelection({ unit: start.unit, start: first, end: first + text.length, text });
  };

  /** A click on a mark shows its entry in the list; marking text inside it does not. */
  const onDocumentClick = event => {
    const id = event.target.closest?.('mark[data-finding]')?.dataset.finding;
    const current = window.getSelection?.();
    if (!id || (current && !current.isCollapsed)) return;
    showInList(findings.find(finding => finding.id === id));
  };

  /** Redact these places. One the person unticked before is ticked again, not added twice. */
  const redactPlaces = async (places, kind) => {
    const all = [];
    // The server takes 200 places per change: a word found more often goes in turns.
    for (let from = 0; from < places.length; from += 200) {
      const restore = [];
      const addText = [];
      for (const place of places.slice(from, from + 200)) {
        const unticked = findings.find(
          finding =>
            !isActive(finding) &&
            finding.unit === place.unit &&
            finding.unitStart === place.start &&
            endInUnit(finding) === place.end
        );
        if (unticked) restore.push(unticked.id);
        else addText.push({ ...place, kind });
      }
      const changed = await change({
        ...(restore.length ? { restore } : {}),
        ...(addText.length ? { addText } : {})
      });
      if (!changed.length) break;
      all.push(...changed);
    }
    return all;
  };

  const redactSelection = async places => {
    const changed = await redactPlaces(places, selectionKind);
    if (!changed.length) return;
    const here = changed.find(finding =>
      samePlace(selection, {
        unit: finding.unit,
        start: finding.unitStart,
        end: endInUnit(finding)
      })
    );
    setSelected({ finding: here || changed[0], show: 'list' });
    setSelection(null);
    window.getSelection?.()?.removeAllRanges();
  };

  const addTyped = async event => {
    event.preventDefault();
    const places = openPlaces(placesInUnits(units || [], typed), findings);
    if (!places.length) {
      setError(t('redaction.typedNotFound', { text: typed.trim() }));
      return;
    }
    const added = await redactPlaces(places, typedKind);
    if (added.length) setTyped('');
  };

  const toggle = finding =>
    change(isActive(finding) ? { remove: [finding.id] } : { restore: [finding.id] });

  const drawArea = (page, box) => change({ addArea: [{ page, box }] });

  const everyOccurrence = async finding => {
    const added = await change({ everyOccurrence: [finding.id] });
    if (!added.length) setError(t('redaction.noMoreOccurrences', { text: finding.text }));
  };

  if (!units && !error) return <LoadingSpinner message={t('common.loading')} />;

  const unavailable = (job.engines || []).filter(
    entry => entry.state === 'unavailable' || entry.state === 'failed'
  );
  // The models that read the file, named (Q6).
  const withModel = (job.engines || []).filter(
    entry => entry.state === 'used' && entry.engine === 'llm' && entry.model
  );

  return (
    <div data-testid="redaction-review">
      {unavailable.length > 0 && (
        <div
          className="mb-4 rounded-md bg-warning-subtle text-warning px-4 py-3 flex items-start gap-2"
          data-testid="redaction-engine-notice"
        >
          <Icon name="exclamation-triangle" className="h-5 w-5 shrink-0" aria-hidden="true" />
          <span>
            {unavailable
              .map(entry =>
                t(`redaction.engineState.${entry.state}`, {
                  engine: t(`redaction.engines.${entry.engine}`)
                })
              )
              .join(' ')}
          </span>
        </div>
      )}

      {withModel.length > 0 && (
        <p
          className="mb-4 text-sm text-fg-muted flex items-start gap-2"
          data-testid="redaction-engine-models"
        >
          <Icon name="sparkles" className="h-5 w-5 shrink-0" aria-hidden="true" />
          <span>
            {withModel
              .map(entry =>
                t('redaction.engineUsed', {
                  engine: t(`redaction.engines.${entry.engine}`),
                  model: getLocalizedContent(entry.model, i18n.language)
                })
              )
              .join(' ')}
          </span>
        </p>
      )}

      {(job.warnings || []).map(warning => (
        <div
          key={warning.code}
          className="mb-4 rounded-md bg-warning-subtle text-warning px-4 py-3 flex items-start gap-2"
          data-testid={`redaction-warning-${warning.code}`}
        >
          <Icon name="exclamation-triangle" className="h-5 w-5 shrink-0" aria-hidden="true" />
          <span>
            {t(`redaction.warnings.${warning.code}`, {
              count: warning.pages?.length ?? 0,
              pages: (warning.pages || []).join(', ')
            })}
          </span>
        </div>
      ))}

      {error && (
        <div
          data-testid="redaction-review-error"
          className="mb-4 rounded-md bg-danger-subtle text-danger-strong px-4 py-3 flex items-start gap-2"
        >
          <Icon name="exclamation-circle" className="h-5 w-5 shrink-0" aria-hidden="true" />
          <span>{error}</span>
        </div>
      )}

      <p className="mb-3 text-fg-secondary">
        {t('redaction.reviewSummary', { count: active.length, name: job.fileName })}
        {job.truncated > 0 && ` ${t('redaction.truncated', { count: job.truncated })}`}
      </p>

      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_22rem]">
        <section aria-labelledby="redaction-document-title" className="min-w-0">
          <h2 id="redaction-document-title" className="sr-only">
            {t('redaction.documentTitle')}
          </h2>
          {isPdf && (
            <>
              <p className="mb-2 text-sm text-fg-muted">{t('redaction.drawHint')}</p>
              <div
                ref={pagesRef}
                className="rounded-lg border border-line bg-surface-muted lg:overflow-auto lg:max-h-[75vh] p-3"
              >
                <PdfPages
                  job={job}
                  findings={findings}
                  isActive={isActive}
                  isHighlighted={highlighted}
                  saving={saving}
                  onSelect={showInList}
                  onDrawArea={drawArea}
                />
              </div>
            </>
          )}
          {!isPdf && (
            // Selecting with the mouse is an extra: the form below is the keyboard way to add text.
            // Clicking a mark is one too: the list next to it holds every finding.
            // eslint-disable-next-line jsx-a11y/no-static-element-interactions
            <div
              ref={documentRef}
              onMouseUp={onMouseUp}
              onClick={onDocumentClick}
              onKeyUp={event => event.shiftKey && onMouseUp()}
              className="rounded-lg border border-line bg-surface font-mono text-sm text-fg overflow-auto max-h-[65vh] py-2"
              data-testid="redaction-document"
            >
              {(units || []).map(unit => (
                <div
                  key={unit.id}
                  data-unit={unit.id}
                  className={`flex ${selected?.finding.unit === unit.id ? 'bg-surface-muted' : ''}`}
                >
                  <span
                    className="select-none w-12 shrink-0 pr-3 text-right text-fg-subtle"
                    aria-hidden="true"
                  >
                    {lineNumberOf(unit.id)}
                  </span>
                  <span className="whitespace-pre-wrap break-words min-w-0 pr-3">
                    {piecesOf(unit, byUnit.get(unit.id)).map(piece =>
                      piece.finding ? (
                        <mark
                          key={`${piece.from}-${piece.finding.id}`}
                          data-from={piece.from}
                          data-finding={piece.finding.id}
                          title={t(`redaction.kinds.${piece.finding.kind}`)}
                          className={`cursor-pointer rounded-sm ${
                            isActive(piece.finding)
                              ? 'bg-highlight text-fg-strong'
                              : 'bg-transparent text-fg-muted line-through'
                          } ${highlighted(piece.finding.id) ? 'ring-2 ring-focus' : ''}`}
                        >
                          {piece.text}
                        </mark>
                      ) : (
                        <span key={piece.from} data-from={piece.from}>
                          {piece.text || '\u200b'}
                        </span>
                      )
                    )}
                    {unit.text.length === 0 && <span data-from={0}>{'\u200b'}</span>}
                  </span>
                </div>
              ))}
            </div>
          )}

          {!isPdf && selection && (
            <div
              className="mt-3 rounded-md border border-line bg-surface-muted px-3 py-2 flex flex-wrap items-center gap-2"
              data-testid="redaction-selection"
            >
              {selection.tooLong ? (
                <span className="text-sm text-fg-secondary">{t('redaction.selectionOneLine')}</span>
              ) : (
                <>
                  <span
                    className="basis-full text-sm text-fg-secondary"
                    data-testid="redaction-selection-matches"
                  >
                    {t('redaction.selectionFound', { count: matches.total, text: selection.text })}
                    {matches.listed > 0 &&
                      ` ${t('redaction.selectionListed', { count: matches.listed })}`}
                  </span>
                  {matches.open.length > 0 && (
                    <>
                      <label className="sr-only" htmlFor="redaction-selection-kind">
                        {t('redaction.kindLabel')}
                      </label>
                      <KindSelect
                        id="redaction-selection-kind"
                        value={selectionKind}
                        onChange={setSelectionKind}
                      />
                      {!matches.covered && matches.total > 1 && (
                        <button
                          type="button"
                          disabled={saving}
                          onClick={() => redactSelection(matches.open.slice(0, 1))}
                          className="px-3 py-1.5 rounded-control border border-line-control bg-surface hover:bg-button-secondary-hover text-fg text-sm disabled:opacity-50"
                        >
                          {t('redaction.redactOnlyThis')}
                        </button>
                      )}
                      {(matches.total === 1 || matches.covered || matches.open.length > 1) && (
                        <button
                          type="button"
                          disabled={saving}
                          onClick={() => redactSelection(matches.open)}
                          className="px-3 py-1.5 rounded-control bg-primary hover:bg-primary-hover text-on-primary text-sm disabled:opacity-50"
                        >
                          {matches.total === 1
                            ? t('redaction.redactSelection')
                            : t('redaction.redactAllPlaces', { count: matches.total })}
                        </button>
                      )}
                    </>
                  )}
                </>
              )}
              <button
                type="button"
                onClick={() => setSelection(null)}
                className="ml-auto text-sm text-fg-muted hover:text-fg"
              >
                {t('common.cancel')}
              </button>
            </div>
          )}

          <form
            onSubmit={addTyped}
            className="mt-3 flex flex-wrap items-end gap-2"
            data-testid="redaction-add-typed"
          >
            <div className="flex-1 min-w-[12rem]">
              <label
                htmlFor="redaction-typed"
                className="block text-sm font-medium text-fg-secondary mb-1"
              >
                {t('redaction.typedLabel')}
              </label>
              <input
                id="redaction-typed"
                value={typed}
                maxLength={200}
                onChange={event => setTyped(event.target.value)}
                placeholder={t('redaction.typedPlaceholder')}
                className="w-full h-10 rounded-control border border-line-control bg-control px-3 text-fg"
              />
            </div>
            <div>
              <label
                htmlFor="redaction-typed-kind"
                className="block text-sm font-medium text-fg-secondary mb-1"
              >
                {t('redaction.kindLabel')}
              </label>
              <KindSelect id="redaction-typed-kind" value={typedKind} onChange={setTypedKind} />
            </div>
            <button
              type="submit"
              disabled={saving || !typed.trim()}
              className="h-10 px-4 rounded-control border border-button-secondary-border bg-button-secondary hover:bg-button-secondary-hover text-button-secondary-fg disabled:opacity-50"
            >
              {t('redaction.redactEverywhere')}
            </button>
          </form>
        </section>

        <aside aria-labelledby="redaction-findings-title" className="min-w-0">
          <h2 id="redaction-findings-title" className="text-lg font-semibold text-fg-strong mb-2">
            {t('redaction.findingsTitle')}
          </h2>
          {findings.length === 0 ? (
            <p className="text-sm text-fg-muted">{t('redaction.nothingFound')}</p>
          ) : (
            <ul
              ref={listRef}
              className="rounded-lg border border-line bg-surface divide-y divide-line max-h-[55vh] overflow-auto"
              data-testid="redaction-findings"
            >
              {findings.map(finding => (
                <li
                  key={finding.id}
                  data-finding={finding.id}
                  className={`px-3 py-2 flex items-start gap-2 ${
                    selected?.finding.id === finding.id ? 'bg-primary-subtle' : ''
                  }`}
                  onMouseEnter={() => setFocused(finding.id)}
                  onMouseLeave={() => setFocused(null)}
                >
                  <input
                    type="checkbox"
                    aria-labelledby={`redaction-finding-${finding.id}`}
                    checked={isActive(finding)}
                    disabled={saving}
                    onChange={() => toggle(finding)}
                    onFocus={() => setFocused(finding.id)}
                    onBlur={() => setFocused(null)}
                    className="mt-1"
                  />
                  <button
                    type="button"
                    id={`redaction-finding-${finding.id}`}
                    title={t('redaction.showInDocument')}
                    aria-current={selected?.finding.id === finding.id ? 'true' : undefined}
                    onClick={() => showInDocument(finding)}
                    className="min-w-0 flex-1 text-left"
                  >
                    <span
                      className={`block truncate ${isActive(finding) ? 'text-fg' : 'text-fg-muted line-through'}`}
                    >
                      {finding.area
                        ? t('redaction.area')
                        : finding.text || t(`redaction.kinds.${finding.kind}`)}
                    </span>
                    <span className="block text-xs text-fg-muted">
                      {t(`redaction.kinds.${finding.kind}`)}
                      {finding.label ? ` · ${finding.label}` : ''}
                      {placeOf(finding, t) ? ` · ${placeOf(finding, t)}` : ''}
                      {finding.added ? ` · ${t('redaction.addedByYou')}` : ''}
                    </span>
                  </button>
                  {isActive(finding) && !finding.area && !finding.picture && (
                    <button
                      type="button"
                      disabled={saving}
                      onClick={() => everyOccurrence(finding)}
                      className="text-xs text-link hover:underline shrink-0 mt-1"
                      aria-label={t('redaction.everyOccurrenceOf', { text: finding.text })}
                    >
                      {t('redaction.everyOccurrence')}
                    </button>
                  )}
                </li>
              ))}
            </ul>
          )}

          <fieldset className="mt-4 rounded-lg border border-line bg-surface p-3">
            <legend className="px-1 text-sm font-medium text-fg-secondary">
              {t('redaction.outputTitle')}
            </legend>
            {(job.outputs || ['blackOut']).map(choice => (
              <label key={choice} className="flex items-start gap-2 py-1">
                <input
                  type="radio"
                  name="redaction-output"
                  aria-label={t(`redaction.outputs.${choice}`)}
                  value={choice}
                  checked={output === choice}
                  onChange={() => setOutput(choice)}
                  className="mt-1"
                />
                <span>
                  <span className="block text-fg">{t(`redaction.outputs.${choice}`)}</span>
                  <span className="block text-xs text-fg-muted">
                    {t(`redaction.${OUTPUT_HINTS[job.format] || 'outputHints'}.${choice}`, {
                      mark: BLACK_OUT_TEXT
                    })}
                  </span>
                </span>
              </label>
            ))}
            <label className="flex items-start gap-2 pt-2 mt-2 border-t border-line">
              <input
                type="checkbox"
                checked={deleteOriginal}
                onChange={event => setDeleteOriginal(event.target.checked)}
                className="mt-1"
              />
              <span className="text-sm text-fg-secondary">{t('redaction.deleteOriginal')}</span>
            </label>
          </fieldset>

          <div className="mt-4 flex flex-wrap gap-2">
            <button
              type="button"
              disabled={busy || saving}
              onClick={() => onApply({ output, deleteOriginal })}
              className="px-4 py-2 rounded-control bg-primary hover:bg-primary-hover text-on-primary font-medium disabled:opacity-50"
              data-testid="redaction-apply"
            >
              {t('redaction.apply', { count: active.length })}
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={onCancel}
              className="px-4 py-2 rounded-control border border-button-secondary-border bg-button-secondary hover:bg-button-secondary-hover text-button-secondary-fg"
            >
              {t('redaction.discard')}
            </button>
          </div>
        </aside>
      </div>
    </div>
  );
}

function KindSelect({ id, value, onChange }) {
  const { t } = useTranslation();
  return (
    <select
      id={id}
      value={value}
      onChange={event => onChange(event.target.value)}
      className="h-10 rounded-control border border-line-control bg-control px-2 text-sm text-fg"
    >
      {PICKABLE_KINDS.map(kind => (
        <option key={kind} value={kind}>
          {t(`redaction.kinds.${kind}`)}
        </option>
      ))}
    </select>
  );
}
