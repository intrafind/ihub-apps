// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useId, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ChevronRightIcon } from '@heroicons/react/24/outline';
import Button from '../../../shared/components/Button';
import { filterEvents, formatDate, groupByDay } from '../logic';
import { EmptyText, FIELD_CLASS, FOCUS_RING, SourceMarker, SourceMarkers } from './parts';
import Spoken from './Spoken';

const KINDS = ['event', 'measure', 'finding', 'statement', 'task', 'document'];
const LINK = `rounded-xs text-left text-link underline underline-offset-2 ${FOCUS_RING}`;

/** Dated events by day. Several accounts of one event stay one event and can be opened. */
function TimelineView({ result, conflicts, docById, focus, showSources, goTo }) {
  const { t, i18n } = useTranslation();
  const [filter, setFilter] = useState({ kind: '', person: '', query: '' });
  const [open, setOpen] = useState({});
  const listId = useId();
  const events = useMemo(() => result?.events || [], [result]);
  const people = useMemo(
    () =>
      (result?.entities || [])
        .filter(e => e.type === 'person')
        .map(e => e.value)
        .sort((a, b) => a.localeCompare(b)),
    [result]
  );
  const shown = useMemo(() => filterEvents(events, filter), [events, filter]);
  const days = useMemo(() => groupByDay(shown, conflicts), [shown, conflicts]);
  const set = key => event => setFilter(f => ({ ...f, [key]: event.target.value }));
  const kinds = KINDS.filter(k => events.some(e => e.kind === k));
  const kindLabel = kind => t(`investigation.kinds.${kind}`, kind);
  const missing = t('investigation.notDocumented', 'not documented');
  const filtered = filter.kind || filter.person || filter.query;

  return (
    <div>
      <div className="flex flex-wrap items-center gap-2 border-b border-line-subtle px-4 py-2.5">
        <input
          type="search"
          value={filter.query}
          onChange={set('query')}
          aria-label={t('investigation.timeline.search', 'Search the timeline')}
          placeholder={t('investigation.timeline.search', 'Search the timeline')}
          className={`${FIELD_CLASS} min-w-40 flex-1`}
        />
        <select
          value={filter.kind}
          onChange={set('kind')}
          aria-label={t('investigation.timeline.kind', 'Kind')}
          className={FIELD_CLASS}
        >
          <option value="">{t('investigation.timeline.allKinds', 'All kinds')}</option>
          {kinds.map(kind => (
            <option key={kind} value={kind}>
              {kindLabel(kind)}
            </option>
          ))}
        </select>
        <select
          value={filter.person}
          onChange={set('person')}
          aria-label={t('investigation.timeline.person', 'Person')}
          className={`${FIELD_CLASS} max-w-48`}
        >
          <option value="">{t('investigation.timeline.allPeople', 'All people')}</option>
          {people.map(person => (
            <option key={person} value={person}>
              {person}
            </option>
          ))}
        </select>
        <Spoken className="text-xs tabular-nums text-fg-tertiary">
          {t('investigation.timeline.count', {
            shown: shown.length,
            total: events.length,
            defaultValue: '{{shown}} of {{total}} events'
          })}
        </Spoken>
      </div>
      {!shown.length && (
        <EmptyText>
          {filtered ? (
            <>
              {t('investigation.timeline.noMatch', 'No event matches the filter.')}{' '}
              <Button
                variant="ghost"
                size="sm"
                onClick={() => setFilter({ kind: '', person: '', query: '' })}
              >
                {t('investigation.timeline.clear', 'Clear filter')}
              </Button>
            </>
          ) : (
            t('investigation.timeline.empty', 'The file holds no dated events.')
          )}
        </EmptyText>
      )}
      {days.map(day => (
        <section key={day.date} aria-labelledby={`${listId}-${day.date}`} className="px-4 pt-4">
          <div className="flex flex-wrap items-baseline gap-x-3 border-b border-line pb-1.5">
            <h2 id={`${listId}-${day.date}`} className="text-sm font-semibold text-fg-strong">
              {formatDate(day.date, i18n.language, { weekday: true })}
            </h2>
            {day.date.length < 10 && (
              <span className="text-xs text-fg-tertiary">
                {t('investigation.timeline.dayMissing', 'day not documented')}
              </span>
            )}
            {day.timeConflicts.length > 0 && (
              <button
                type="button"
                className={`${LINK} text-xs`}
                onClick={() => goTo('conflicts', day.timeConflicts[0].id)}
              >
                {t('investigation.timeline.timesDiffer', 'different times in the file')}
              </button>
            )}
          </div>
          <ol className="divide-y divide-line-subtle">
            {day.events.map(event => {
              const active = focus?.key === event.id || focus?.key === event.id + ':accounts';
              const expanded = Boolean(open[event.id]);
              const other = event.conflicts.filter(
                c => c.kind !== 'time' || day.timeConflicts.length > 1
              );
              return (
                <li
                  key={event.id}
                  className={`-mx-2 grid grid-cols-[4.75rem_minmax(0,1fr)] gap-x-3 rounded-control px-2 py-2.5 ${active ? 'bg-primary-subtle' : ''}`}
                >
                  <span
                    className={`text-sm leading-6 ${event.time ? 'tabular-nums' : 'text-fg-tertiary'}`}
                  >
                    <span className="sr-only">{t('investigation.timeline.time', 'Time')}: </span>
                    {event.time || <span className="block text-xs leading-4 pt-1">{missing}</span>}
                  </span>
                  <div className="min-w-0">
                    <button
                      type="button"
                      aria-current={active ? 'true' : undefined}
                      onClick={() => showSources(event.id, event.sources)}
                      className={`w-full select-text rounded-xs text-left text-sm leading-6 text-fg hover:text-primary-fg ${FOCUS_RING}`}
                    >
                      {event.text}
                    </button>
                    <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-fg-tertiary">
                      <span>
                        {t('investigation.timeline.place', 'Place')}:{' '}
                        <span className={event.place ? 'text-fg-secondary' : ''}>
                          {event.place || missing}
                        </span>
                      </span>
                      <span>{kindLabel(event.kind)}</span>
                      {event.endDate && (
                        <span>
                          {t('investigation.timeline.until', {
                            date: formatDate(event.endDate, i18n.language),
                            defaultValue: 'until {{date}}'
                          })}
                        </span>
                      )}
                      {event.sources.length > 1 ? (
                        <button
                          type="button"
                          aria-expanded={expanded}
                          onClick={() => setOpen(o => ({ ...o, [event.id]: !o[event.id] }))}
                          className={`inline-flex min-h-6 items-center gap-1 rounded-xs text-fg-secondary hover:text-fg ${FOCUS_RING}`}
                        >
                          <ChevronRightIcon
                            aria-hidden="true"
                            className={`h-3 w-3 ${expanded ? 'rotate-90' : ''}`}
                          />
                          {t('investigation.sourceCount', {
                            count: event.sources.length,
                            defaultValue: '{{count}} sources'
                          })}
                        </button>
                      ) : (
                        <SourceMarkers
                          {...{ docById, focus, showSources }}
                          sources={event.sources}
                          focusKey={event.id}
                        />
                      )}
                      {other.length > 0 && (
                        <button
                          type="button"
                          className={LINK}
                          onClick={() => goTo('conflicts', other[0].id)}
                        >
                          {t(
                            'investigation.timeline.statementsDiffer',
                            'different statements in the file'
                          )}
                        </button>
                      )}
                    </div>
                    {expanded && (
                      <ul className="mt-2 space-y-2 border-l-2 border-line pl-3">
                        {[
                          { text: event.text, source: event.sources[0] },
                          ...(event.accounts || [])
                        ].map((account, i) => (
                          <li key={i} className="text-sm text-fg-secondary">
                            <p>{account.text}</p>
                            <SourceMarker
                              source={account.source}
                              docById={docById}
                              active={active && focus.index === i}
                              onClick={() => showSources(event.id, event.sources, i)}
                            />
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                </li>
              );
            })}
          </ol>
        </section>
      ))}
      <div className="h-8" />
    </div>
  );
}

export default TimelineView;
