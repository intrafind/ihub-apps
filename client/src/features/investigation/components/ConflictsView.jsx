// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useEffect, useId, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { INVESTIGATION_REVIEW_LIMITS } from '../../../../../shared/investigationReview.js';
import { formatDate } from '../logic';
import { EmptyText, FIELD_CLASS, FOCUS_RING, LengthNote } from './parts';
import Spoken from './Spoken';

const STATES = ['open', 'explained', 'notAConflict'];

/** Passages that say different things about the same matter, next to each other, none preferred. */
function ConflictsView({
  conflicts,
  review,
  act,
  docById,
  focus,
  showSources,
  target,
  readOnly,
  caseInfo
}) {
  const { t } = useTranslation();
  const listRef = useRef(null);
  useEffect(() => {
    if (!target?.id) return;
    const card = [...(listRef.current?.children || [])].find(c => c.dataset.id === target.id);
    const scroller = card?.closest('[role="tabpanel"]');
    if (!scroller) return;
    scroller.scrollTop +=
      card.getBoundingClientRect().top - scroller.getBoundingClientRect().top - 12;
    card.querySelector('h2')?.focus({ preventScroll: true });
  }, [target]);

  if (!conflicts.length)
    return (
      <EmptyText>
        {t('investigation.conflicts.empty', 'No conflicting statements were found in the file.')}
      </EmptyText>
    );
  const decided = conflicts.filter(c => review.conflicts[c.id]?.state).length;
  return (
    <div className="px-4 py-4">
      <Spoken className="text-sm text-fg-tertiary">
        {t('investigation.conflicts.progress', {
          done: decided,
          total: conflicts.length,
          defaultValue: '{{done}} of {{total}} decided'
        })}
      </Spoken>
      <ol ref={listRef} className="divide-y divide-line">
        {conflicts.map(conflict => (
          <Conflict
            key={conflict.id}
            language={caseInfo.language}
            {...{ conflict, act, docById, focus, showSources, readOnly }}
            decision={review.conflicts[conflict.id]}
          />
        ))}
      </ol>
    </div>
  );
}

function Conflict({ language, conflict, decision, act, docById, focus, showSources, readOnly }) {
  const { t, i18n } = useTranslation();
  const id = useId();
  const sources = conflict.sides.map(s => s.source);
  const isExplained = decision?.state === 'explained';
  const hiddenNote = !isExplained && decision?.note?.trim();
  return (
    <li data-id={conflict.id} className="py-5">
      <div className="flex flex-wrap items-baseline gap-x-3">
        <h2
          id={id}
          tabIndex={-1}
          className="text-base font-semibold text-fg-strong focus:outline-hidden"
        >
          {conflict.topic}
        </h2>
        <span className="text-xs text-fg-tertiary">
          {t(`investigation.differences.${conflict.kind}`, conflict.kind)}
          {conflict.corrected &&
            ' · ' + t('investigation.conflicts.corrected', 'the file holds a correction')}
        </span>
      </div>
      <ul className="mt-3 grid gap-3 @lg/view:grid-cols-2">
        {conflict.sides.map((side, i) => {
          const doc = docById.get(side.source.docId);
          const active = focus?.key === conflict.id && focus.index === i;
          return (
            // The language stands on the parent: browsers pick the quotation marks from there.
            <li key={i} lang={language}>
              <button
                type="button"
                aria-current={active ? 'true' : undefined}
                onClick={() => showSources(conflict.id, sources, i)}
                className={`flex h-full w-full select-text flex-col rounded-lg border p-3 text-left ${FOCUS_RING} ${
                  active
                    ? 'border-primary-fg bg-primary-subtle'
                    : 'border-line bg-surface hover:border-line-control'
                }`}
              >
                <span className="text-sm font-medium text-fg">
                  {doc?.person || doc?.title || side.source.docId}
                </span>
                <span className="text-xs text-fg-tertiary">
                  {[doc?.person ? doc.role : doc?.type, formatDate(doc?.date, i18n.language)]
                    .filter(Boolean)
                    .join(' · ')}
                </span>
                <q className="my-2.5 flex-1 text-sm leading-6 text-fg">{side.source.quote}</q>
                <span className="text-xs text-fg-tertiary">
                  {[
                    doc?.person && doc.title,
                    doc?.pagesKnown !== false &&
                      t('investigation.source.page', {
                        page: side.source.page,
                        defaultValue: 'page {{page}}'
                      })
                  ]
                    .filter(Boolean)
                    .join(', ')}
                </span>
              </button>
            </li>
          );
        })}
      </ul>
      <div className="mt-3 flex flex-wrap items-start gap-3">
        <div
          role="group"
          aria-labelledby={id}
          className="inline-flex flex-wrap overflow-hidden rounded-control border border-line-control"
        >
          {STATES.map(state => {
            const on = decision?.state === state;
            return (
              <button
                key={state}
                type="button"
                aria-pressed={on}
                disabled={readOnly}
                onClick={() => act({ type: 'conflict', id: conflict.id, state: on ? null : state })}
                className={`min-h-8 px-3 text-sm focus:outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-focus disabled:cursor-not-allowed ${
                  on
                    ? 'bg-primary text-on-primary focus-visible:ring-on-primary'
                    : 'bg-control text-fg-secondary-strong hover:bg-control-hover-strong'
                }`}
              >
                {t(`investigation.conflicts.${state}`, state)}
              </button>
            );
          })}
        </div>
        {isExplained && (
          <textarea
            rows={2}
            maxLength={INVESTIGATION_REVIEW_LIMITS.note}
            readOnly={readOnly}
            value={decision.note || ''}
            onChange={e =>
              act({ type: 'conflict', id: conflict.id, state: 'explained', note: e.target.value })
            }
            aria-label={t('investigation.conflicts.note', 'Your explanation')}
            placeholder={t('investigation.conflicts.note', 'Your explanation')}
            className={`${FIELD_CLASS} min-w-56 flex-1`}
          />
        )}
      </div>
      {isExplained && <LengthNote text={decision.note} max={INVESTIGATION_REVIEW_LIMITS.note} />}
      <Spoken className="mt-2 text-sm text-fg-tertiary empty:hidden">
        {hiddenNote &&
          t(
            'investigation.conflicts.noteKept',
            'Your explanation is kept. It is in the report only while you mark the conflict as explained.'
          )}
      </Spoken>
      {hiddenNote && (
        <p className="mt-1 text-sm break-words whitespace-pre-line text-fg">{hiddenNote}</p>
      )}
    </li>
  );
}

export default ConflictsView;
