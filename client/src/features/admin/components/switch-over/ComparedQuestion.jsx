// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import Badge from '../../../../shared/components/Badge';
import { renderMarkdown } from '../../../../config/marked.config';
import { CALLOUT_CLASS, SECONDARY_BUTTON_CLASS } from '../formStyles';

const VERDICT_TONES = { better: 'success', same: 'neutral', worse: 'danger' };

/** An answer as the chat shows it; `renderMarkdown` sanitizes the HTML. */
function Answer({ title, note, text }) {
  const html = useMemo(() => renderMarkdown(text), [text]);
  return (
    <div className="min-w-0 rounded-md border border-line bg-surface-muted p-3">
      <h4 className="text-sm font-semibold text-fg-strong">
        {title}
        {note && <span className="font-normal text-fg-muted"> · {note}</span>}
      </h4>
      <div
        className="prose prose-sm mt-1 max-w-none text-fg wrap-anywhere dark:prose-invert"
        dangerouslySetInnerHTML={{ __html: html }}
      />
    </div>
  );
}

/** Which answer has which side, also for a question that was rated and is open already. */
function sidesOf(question) {
  if (question.blind) return question.answers;
  const { newSide, newAnswer, oldAnswer } = question;
  return newSide === 'A' ? { A: newAnswer, B: oldAnswer } : { A: oldAnswer, B: newAnswer };
}

function Verdict({ label, verdict, none }) {
  const { t } = useTranslation();
  return (
    <span className="inline-flex flex-wrap items-center gap-1.5">
      {label}
      <Badge tone={VERDICT_TONES[verdict]}>
        {verdict ? t(`admin.switchOver.verdict.${verdict}`) : none}
      </Badge>
    </span>
  );
}

/** Both answers with their origin, and what was said about them. */
function OpenAnswers({ question, productName, judged }) {
  const { t } = useTranslation();
  const { newSide, judge, sources } = question;
  const side = isNew =>
    newSide &&
    t('admin.switchOver.compare.side', {
      side: isNew ? newSide : newSide === 'A' ? 'B' : 'A'
    });
  return (
    <>
      <div className="grid gap-3 md:grid-cols-2">
        {question.oldAnswer !== null && (
          <Answer
            title={t('admin.switchOver.compare.oldAnswer', { product: productName })}
            note={side(false)}
            text={question.oldAnswer}
          />
        )}
        {question.newAnswer !== null && (
          <Answer
            title={t('admin.switchOver.compare.newAnswer')}
            note={side(true)}
            text={question.newAnswer}
          />
        )}
      </div>
      {question.incomplete && (
        <p className="text-sm text-fg-muted">
          {t(`admin.switchOver.compare.incomplete.${question.incomplete}`)}
        </p>
      )}
      {question.model && (
        <p className="text-sm text-fg-muted wrap-anywhere">
          {t('admin.switchOver.compare.answeredBy', { model: question.model })}
        </p>
      )}
      {question.counted && (
        <div className="space-y-1 text-sm text-fg">
          <p>
            <Verdict
              label={t('admin.switchOver.compare.person')}
              verdict={question.rating}
              none={t('admin.switchOver.compare.notRated')}
            />
          </p>
          {judged && judge && (
            <p>
              <Verdict
                label={t('admin.switchOver.compare.model')}
                verdict={judge.verdict === 'failed' ? null : judge.verdict}
                none={t('admin.switchOver.compare.noVerdict')}
              />
              {judge.reason && <span className="text-fg-muted"> {judge.reason}</span>}
            </p>
          )}
        </div>
      )}
      {sources.length > 0 && (
        <p className="text-sm text-fg-muted wrap-anywhere">
          {t('admin.switchOver.compare.sources', {
            names: [...new Set(sources.map(({ title, url }) => title || url))].join(', ')
          })}
        </p>
      )}
    </>
  );
}

/**
 * One question of a comparison. Until the sides of the whole comparison are
 * shown, an answered question has only an A and a B, a rated one too: seeing
 * who wrote one answer would teach the rater to recognise the next.
 *
 * @param {Object} props
 * @param {Object} props.question
 * @param {number} props.total - Questions of the comparison
 * @param {boolean} props.isOpen - The sides of the comparison are shown
 * @param {boolean} props.ended - No more answers will come
 * @param {boolean} props.judged - A model compared the answers too
 * @param {string} props.productName - The other product
 * @param {boolean} props.busy - A rating is being sent
 * @param {(better: 'A'|'B'|'same') => void} props.onRate
 * @param {(element: HTMLElement|null) => void} [props.headingRef]
 */
export default function ComparedQuestion({
  question,
  total,
  isOpen,
  ended,
  judged,
  productName,
  busy,
  onRate,
  headingRef
}) {
  const { t } = useTranslation();
  const headingId = `switch-over-question-${question.n}`;
  const twoAnswers = question.blind || Boolean(question.newSide);
  const hidden = twoAnswers && !isOpen;
  const sides = hidden ? sidesOf(question) : null;
  return (
    <li
      className="space-y-3 rounded-lg border border-line bg-surface p-4"
      data-testid={`switch-over-question-${question.n}`}
    >
      <div>
        <h3
          id={headingId}
          ref={headingRef}
          tabIndex={-1}
          className="text-sm font-medium text-fg-muted focus:outline-hidden"
        >
          {t('admin.switchOver.compare.question', { n: question.n, total })}
        </h3>
        <p className="text-base font-medium whitespace-pre-wrap text-fg-strong wrap-anywhere">
          {question.question}
        </p>
        {Object.entries(question.variables || {}).map(([name, value]) => (
          <p key={name} className="text-sm text-fg-muted wrap-anywhere">
            {name}: {value}
          </p>
        ))}
      </div>

      {question.state === 'waiting' && (
        <p className="text-sm text-fg-muted">
          {t(ended ? 'admin.switchOver.compare.notAsked' : 'admin.switchOver.compare.waiting')}
        </p>
      )}
      {question.state === 'failed' && (
        <div className={CALLOUT_CLASS.warning}>
          {t('admin.switchOver.compare.failed', { reason: question.error?.message || '' })}
        </div>
      )}
      {question.state === 'answered' && hidden && (
        <>
          <div className="grid gap-3 md:grid-cols-2">
            {['A', 'B'].map(side => (
              <Answer
                key={side}
                title={t('admin.switchOver.compare.answer', { side })}
                text={sides[side]}
              />
            ))}
          </div>
          {!question.counted ? (
            <p className="text-sm text-fg-muted">{t('admin.switchOver.compare.incompleteBlind')}</p>
          ) : question.blind ? (
            <div
              role="group"
              aria-label={t('admin.switchOver.compare.whichBetterFor', { n: question.n })}
              className="flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:items-center"
            >
              <span className="text-sm font-medium text-fg" aria-hidden="true">
                {t('admin.switchOver.compare.whichBetter')}
              </span>
              {['A', 'same', 'B'].map(better => (
                <button
                  key={better}
                  type="button"
                  className={SECONDARY_BUTTON_CLASS}
                  disabled={busy}
                  onClick={() => onRate(better)}
                >
                  {t(`admin.switchOver.compare.better.${better}`)}
                </button>
              ))}
            </div>
          ) : (
            <p className="text-sm text-fg-muted">{t('admin.switchOver.compare.ratedHidden')}</p>
          )}
        </>
      )}
      {question.state === 'answered' && !hidden && (
        <OpenAnswers question={question} productName={productName} judged={judged} />
      )}
      {question.state !== 'answered' && question.oldAnswer && (
        <Answer
          title={t('admin.switchOver.compare.oldAnswer', { product: productName })}
          text={question.oldAnswer}
        />
      )}
    </li>
  );
}
