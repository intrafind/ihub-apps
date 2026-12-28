// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import Icon from '../../../shared/components/Icon';
import ConfirmDialog from '../../../shared/components/ConfirmDialog';
import { useAnnounce } from '../../../shared/announce/AnnouncerProvider';
import { isShown, mayTakeFocus } from '../../../shared/utils/focusPolicy';
import { fetchRun, leaveRunAsIs, runCallAgain } from '../../../api';
import { apiErrorMessage } from '../../../utils/apiErrorMessage';
import { formatApprovalArgs } from './ApprovalCard';
import { announceRunStarted } from '../runStartedEvent';

/**
 * A time the server sent, in the reader's locale: the time, with the date when
 * it was not today. Empty for a value that is not a time.
 *
 * @param {string|null|undefined} at - ISO time
 * @returns {string}
 */
export function formatAttentionTime(at) {
  const date = new Date(at || '');
  if (!Number.isFinite(date.getTime())) return '';
  const time = { hour: '2-digit', minute: '2-digit' };
  return date.toDateString() === new Date().toDateString()
    ? date.toLocaleTimeString([], time)
    : date.toLocaleString([], { ...time, year: 'numeric', month: '2-digit', day: '2-digit' });
}

/** The text of a server-worded field: its key, its parameters, its English fallback. */
function serverText(t, field, extra = {}) {
  if (!field?.labelKey) return field?.text || '';
  return t(field.labelKey, { ...(field.params || {}), ...extra, defaultValue: field.text || '' });
}

/**
 * A choice refused because nothing waits for it any more (it was made, or a
 * message was written instead): the card reads the run again, so it shows what
 * happened instead of offering a choice that is gone.
 *
 * @param {unknown} err - The rejected request
 * @param {() => Promise<void>} onChanged - Reads the run again
 */
async function rereadWhenDecided(err, onChanged) {
  const code = err?.code || err?.originalError?.response?.data?.code;
  if (code !== 'RUN_AGAIN_NOT_AVAILABLE') return;
  try {
    await onChanged();
  } catch {
    // The card keeps what it showed; the error says why.
  }
}

const SECONDARY =
  'inline-flex items-center rounded-md border border-gray-400 dark:border-gray-500 bg-surface px-3 py-1.5 text-sm font-medium text-fg-item hover:bg-surface-muted focus:outline-hidden focus-visible:ring-2 focus-visible:ring-blue-500 focus-visible:ring-offset-2 disabled:opacity-50 dark:focus-visible:ring-offset-gray-800'; // palette-ok: border gray-400/500 and blue-500 focus ring have no token; ring offset matches the card's fixed gray-800 dark fill
const PRIMARY =
  'inline-flex items-center rounded-md bg-blue-700 px-3 py-1.5 text-sm font-medium text-white hover:bg-blue-800 focus:outline-hidden focus-visible:ring-2 focus-visible:ring-blue-500 focus-visible:ring-offset-2 disabled:opacity-50 dark:focus-visible:ring-offset-gray-800'; // palette-ok: blue-700/800 action and blue-500 ring are not the primary token; ring offset matches the card's fixed gray-800 dark fill

/**
 * One card: what was in flight, why nothing was repeated, what the person can
 * do, and the actions the server offers them.
 */
function AttentionCard({ runId, card, onChanged, onRunAgain, headingLevel, takeFocus }) {
  const { t } = useTranslation();
  const titleId = useId();
  const reasonId = useId();
  const announce = useAnnounce();
  const regionRef = useRef(null);
  const firstActionRef = useRef(null);
  const focusedRef = useRef(false);
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const [started, setStarted] = useState(false);
  const [shownCard, setShownCard] = useState(card);

  // A run started again that the new run refused (a tool gone, a file
  // changed) is undone on the server: once the card is read again and waits
  // for a choice, it offers the choice again.
  if (shownCard !== card) {
    setShownCard(card);
    if (!card.resolution) setStarted(false);
  }

  const actions = started ? [] : Array.isArray(card.actions) ? card.actions : [];
  const inFlight = card.inFlight || {};
  const action = inFlight.toolTitle || card.toolId || '';
  const at = formatAttentionTime(inFlight.at);
  const reason = serverText(t, card);
  const expected = serverText(t, card.expectedAction);
  const Heading = headingLevel === 4 ? 'h4' : 'h3';

  // A live card (the newest answer, or the newest run on a task's page) takes
  // the focus, on "Leave as is", when it first offers a choice and the person
  // is not typing; otherwise it says that it is there. A card further up in a
  // transcript that was only loaded neither moves the focus nor scrolls.
  useEffect(() => {
    if (!takeFocus || focusedRef.current || actions.length === 0 || !regionRef.current) return;
    if (!isShown(regionRef.current)) return;
    focusedRef.current = true;
    if (firstActionRef.current && mayTakeFocus()) {
      firstActionRef.current.focus({ preventScroll: false });
    } else {
      announce(`${t('needsAttention.title', 'Needs attention')}: ${reason}`);
    }
  }, [actions.length, announce, reason, t, takeFocus]);

  const leave = useCallback(async () => {
    setBusy(true);
    setError(null);
    try {
      await leaveRunAsIs(runId);
      await onChanged();
    } catch (err) {
      const message = apiErrorMessage(err?.originalError || err, t, err?.message);
      setError(message);
      announce(message);
      await rereadWhenDecided(err, onChanged);
    } finally {
      setBusy(false);
    }
  }, [announce, onChanged, runId, t]);

  // A workflow run goes on from the step; a chat answers again (`continuesRun`, from the server).
  const continues = card.continuesRun === true;
  const startedText = continues
    ? t(
        'needsAttention.continueRun.started',
        'Asked the run to continue from this step. Its progress is on the run page.'
      )
    : t('needsAttention.started', 'Running it again. The new answer follows in this chat.');

  const runAgain = useCallback(async () => {
    setBusy(true);
    setError(null);
    try {
      const result = await runCallAgain(runId, card.callId);
      setConfirming(false);
      setStarted(true);
      announce(startedText);
      // The chat page follows the new run like one it finds running.
      announceRunStarted(result);
      onRunAgain?.(result);
      await onChanged();
    } catch (err) {
      setError(apiErrorMessage(err?.originalError || err, t, err?.message));
      await rereadWhenDecided(err, onChanged);
    } finally {
      setBusy(false);
    }
  }, [announce, card.callId, onChanged, onRunAgain, runId, startedText, t]);

  const onAction = id => {
    if (id === 'leaveAsIs') {
      leave().catch(err => console.warn('Leave as is failed:', err?.message));
    } else if (id === 'runAgain') {
      setError(null);
      setConfirming(true);
    }
  };

  const resolution = card.resolution;
  const resolvedAt = formatAttentionTime(resolution?.at);
  let resolutionText = null;
  if (resolution?.kind === 'left') {
    resolutionText = resolvedAt
      ? t('needsAttention.resolution.left', 'Left as is at {{time}}. Nothing was repeated.', {
          time: resolvedAt
        })
      : t('needsAttention.resolution.leftNoTime', 'Left as is. Nothing was repeated.');
  } else if (resolution?.kind === 'rerun' && continues) {
    resolutionText = resolvedAt
      ? t('needsAttention.continueRun.resolution', 'Continued from this step at {{time}}.', {
          time: resolvedAt
        })
      : t('needsAttention.continueRun.resolutionNoTime', 'Continued from this step.');
  } else if (resolution?.kind === 'rerun') {
    resolutionText = resolvedAt
      ? t(
          'needsAttention.resolution.rerun',
          'Ran again at {{time}}. The new answer follows below.',
          {
            time: resolvedAt
          }
        )
      : t('needsAttention.resolution.rerunNoTime', 'Ran again. The new answer follows below.');
  } else if (resolution?.kind === 'continued') {
    resolutionText = resolvedAt
      ? t(
          'needsAttention.resolution.continued',
          'A message was written instead at {{time}}. Nothing was repeated.',
          { time: resolvedAt }
        )
      : t(
          'needsAttention.resolution.continuedNoTime',
          'A message was written instead. Nothing was repeated.'
        );
  }

  const confirmMessage = continues
    ? t(
        'needsAttention.continueRun.message',
        'The run goes on from "{{action}}": this step runs once more, and the steps before it stay as they are. It started at {{time}} and may have taken effect already, so it may happen twice.',
        { action, time: at }
      )
    : inFlight.target
      ? t(
          'needsAttention.confirm.messageTarget',
          'It started at {{time}} in {{target}} and may have taken effect already. Running it again can do it twice.',
          { time: at, target: inFlight.target }
        )
      : t(
          'needsAttention.confirm.message',
          'It started at {{time}} and may have taken effect already. Running it again can do it twice.',
          { time: at }
        );

  return (
    <section
      ref={regionRef}
      aria-labelledby={titleId}
      aria-describedby={reasonId}
      data-testid="needs-attention-card"
      className={
        'mt-2 w-full max-w-2xl rounded-lg border border-amber-300 dark:border-amber-700 bg-amber-50 dark:bg-gray-800 p-4 text-sm text-gray-900 dark:text-gray-100' /* palette-ok: warning card amber-50/gray-800 with amber-300/700 border matches no token (warning-subtle is amber-900/20 in dark); its text keeps the fixed pair */
      }
    >
      <Heading id={titleId} className="flex items-center gap-2 font-semibold">
        <Icon
          name="exclamation-triangle"
          size="sm"
          className={
            'text-amber-700 dark:text-amber-300' /* palette-ok: amber-700/300 icon; text-warning is amber-400 in dark */
          }
          aria-hidden="true"
        />
        {t('needsAttention.title', 'Needs attention')}
      </Heading>
      <p id={reasonId} className="mt-2" data-testid="needs-attention-reason">
        {reason}
      </p>
      <dl className="mt-3 grid grid-cols-[max-content_1fr] gap-x-3 gap-y-1">
        <dt
          className={
            'font-medium text-gray-700 dark:text-gray-300' /* palette-ok: on the card's fixed amber-50/gray-800 fill */
          }
        >
          {t('needsAttention.inFlight.action', 'Action')}
        </dt>
        <dd data-testid="needs-attention-action">{action}</dd>
        {inFlight.target && (
          <>
            <dt
              className={
                'font-medium text-gray-700 dark:text-gray-300' /* palette-ok: on the card's fixed amber-50/gray-800 fill */
              }
            >
              {t('needsAttention.inFlight.target', 'Where')}
            </dt>
            <dd data-testid="needs-attention-target">{inFlight.target}</dd>
          </>
        )}
        {at && (
          <>
            <dt
              className={
                'font-medium text-gray-700 dark:text-gray-300' /* palette-ok: on the card's fixed amber-50/gray-800 fill */
              }
            >
              {t('needsAttention.inFlight.startedAt', 'Started')}
            </dt>
            <dd>
              <time dateTime={inFlight.at}>{at}</time>
            </dd>
          </>
        )}
      </dl>
      {inFlight.args !== undefined && (
        <details className="mt-2">
          <summary
            className={
              'cursor-pointer text-xs font-semibold text-gray-700 dark:text-gray-300' /* palette-ok: on the card's fixed amber-50/gray-800 fill */
            }
          >
            {t('needsAttention.inFlight.details', 'Called with')}
          </summary>
          <pre className="mt-1 max-h-64 overflow-auto whitespace-pre-wrap break-words rounded-md border border-line bg-bg p-2 font-mono text-xs text-fg-emphasis">
            {formatApprovalArgs(inFlight.args)}
          </pre>
        </details>
      )}
      {!resolutionText && (
        <p className="mt-3 font-medium" data-testid="needs-attention-expected">
          {expected}
        </p>
      )}
      {resolutionText && (
        <p
          className={
            'mt-3 text-gray-700 dark:text-gray-300' /* palette-ok: on the card's fixed amber-50/gray-800 fill */
          }
          data-testid="needs-attention-resolution"
        >
          {resolutionText}
        </p>
      )}
      {started && (
        <p className="mt-3" data-testid="needs-attention-started">
          {startedText}
        </p>
      )}
      {error && !confirming && (
        <p
          className={
            'mt-3 text-red-700 dark:text-red-300' /* palette-ok: red-700/300 on the card's fixed amber-50/gray-800 fill; text-danger is red-600/400 */
          }
          data-testid="needs-attention-error"
        >
          {error}
        </p>
      )}
      {actions.length > 0 && (
        <div className="mt-4 flex flex-wrap gap-2">
          {actions.map((entry, index) => (
            <button
              key={entry.id}
              ref={index === 0 ? firstActionRef : undefined}
              type="button"
              disabled={busy}
              onClick={() => onAction(entry.id)}
              className={entry.style === 'primary' ? PRIMARY : SECONDARY}
              data-testid={`needs-attention-${entry.id}`}
            >
              {t(entry.labelKey, entry.text || entry.id)}
            </button>
          ))}
        </div>
      )}
      <ConfirmDialog
        isOpen={confirming}
        title={
          continues
            ? t('needsAttention.continueRun.title', 'Continue the run from "{{action}}"?', {
                action
              })
            : t('needsAttention.confirm.title', 'Run "{{action}}" again?', { action })
        }
        message={confirmMessage}
        consequences={[
          t(
            'needsAttention.confirm.approval',
            'If the action needs your approval, you are asked again.'
          )
        ]}
        confirmLabel={
          continues
            ? t('needsAttention.continueRun.confirm', 'Continue the run')
            : t('needsAttention.confirm.confirm', 'Run again')
        }
        denyLabel={t('needsAttention.confirm.deny', 'Cancel')}
        busy={busy}
        error={confirming ? error : null}
        onConfirm={() => {
          runAgain().catch(err => console.warn('Run again failed:', err?.message));
        }}
        onDeny={() => {
          if (!busy) setConfirming(false);
        }}
      />
    </section>
  );
}

/**
 * NeedsAttentionCard — what a run that ended as "needs attention" asks of the
 * person (#3777, #3782): today a call that may have changed something was in
 * flight when the server stopped, and its outcome is unknown. Nothing was
 * repeated.
 *
 * Everything shown is worded by the server and read from the run
 * (`GET /api/runs/{runId}`, `attention[]`): the reason, the action that was in
 * flight, its target and time, what the person can do, and the actions it
 * offers, in its order. The card infers nothing from a tool id or a state.
 * "Leave as is" comes first and takes the focus when a live card
 * (`takeFocus`) first offers a choice and the person is not typing; a card
 * further up in a transcript never takes it. "Run again…" always asks in a
 * confirmation that names the action, its target and its time. Only the run's
 * owner is offered actions; anyone else sees the card without them.
 *
 * Used under a stopped answer in the chat and on a scheduled run's detail.
 *
 * @param {Object} props
 * @param {string} props.runId - The run that stopped
 * @param {(result: {runId: string, chatId: string}) => void} [props.onRunAgain] - Called once the
 *   new run started
 * @param {3|4} [props.headingLevel=3]
 * @param {string|number} [props.revision] - Changes when what the card shows may
 *   have changed elsewhere (the chat went on, a run settled): the card reads the
 *   run again
 * @param {boolean} [props.takeFocus=false] - The card is live (the newest answer of the
 *   chat, the newest run on a task's page): it may take the focus
 * @returns {JSX.Element|null}
 */
function NeedsAttentionCard({
  runId,
  onRunAgain,
  headingLevel = 3,
  takeFocus = false,
  revision = null
}) {
  const { t } = useTranslation();
  const [cards, setCards] = useState(null);
  const [failed, setFailed] = useState(false);

  const load = useCallback(async () => {
    if (!runId) return;
    try {
      const run = await fetchRun(runId);
      setCards(Array.isArray(run?.attention) ? run.attention : []);
      setFailed(false);
    } catch {
      setFailed(true);
    }
  }, [runId]);

  // A new `revision` reads the run again.
  useEffect(() => {
    load().catch(() => setFailed(true));
  }, [load, revision]);

  if (!runId || failed) return null;
  if (cards === null) {
    return (
      <p
        className={
          'mt-2 text-xs text-gray-600 dark:text-gray-400' /* palette-ok: also shown on the task detail's fixed white/gray-800 run card */
        }
      >
        {t('needsAttention.loading', 'Loading what this answer needs…')}
      </p>
    );
  }
  return cards.map(card => (
    <AttentionCard
      key={card.callId || card.code}
      runId={runId}
      card={card}
      onChanged={load}
      onRunAgain={onRunAgain}
      headingLevel={headingLevel}
      takeFocus={takeFocus}
    />
  ));
}

export default NeedsAttentionCard;
