// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useId, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import Badge from '../../../../shared/components/Badge';
import { SECONDARY_BUTTON_CLASS } from '../formStyles';
import { OUTCOMES, OUTCOME_TONES } from './switchOverUi';

/** A reason with more lines than this shows the first few and the number of the others. */
export const GROUP_LIMIT = 5;
const GROUP_SAMPLE = 3;
/** Lines one press on "show more" adds: an export can have thousands. */
const STEP = 200;

/** Read before anything is imported, so they are open; the others are one press away. */
const OPEN = new Set(['lost', 'manual']);

/**
 * The lines of one outcome by their reason. A reason that covers many lines (a
 * field of every base model) comes after the ones that stand alone.
 *
 * @param {Object[]} lines - Report lines of one outcome
 * @returns {{why: string, lines: Object[]}[]}
 */
export function groupByReason(lines) {
  const groups = new Map();
  for (const line of lines) {
    if (!groups.has(line.why)) groups.set(line.why, []);
    groups.get(line.why).push(line);
  }
  const large = group => Number(group.lines.length > GROUP_LIMIT);
  return [...groups]
    .map(([why, members]) => ({ why, lines: members }))
    .sort((a, b) => large(a) - large(b));
}

/** @returns {Record<string, number>} Lines per outcome. */
export function countLines(lines) {
  const counts = Object.fromEntries(OUTCOMES.map(outcome => [outcome, 0]));
  for (const line of lines) counts[line.outcome] += 1;
  return counts;
}

function ReportLine({ line, showAssistant }) {
  const { t } = useTranslation();
  return (
    <li className="py-1.5 text-sm wrap-anywhere">
      <span className="font-medium text-fg">{line.what}</span>
      {showAssistant && (
        <span className="text-fg-muted">
          {' · '}
          {line.assistantKey === null
            ? t('admin.switchOver.report.wholeExport')
            : line.assistant || t('admin.switchOver.noName')}
        </span>
      )}
      {line.to && (
        <span className="block text-xs text-fg-muted">
          {t('admin.switchOver.report.to', { place: line.to })}
        </span>
      )}
      {line.preview && line.preview !== line.what && (
        <span className="block text-xs text-fg-muted">
          {t('admin.switchOver.report.value', { value: line.preview })}
        </span>
      )}
    </li>
  );
}

function ReasonGroup({ why, lines, showAssistant }) {
  const { t } = useTranslation();
  const listId = useId();
  const [shown, setShown] = useState(GROUP_SAMPLE);
  const small = lines.length <= GROUP_LIMIT;
  const visible = small ? lines : lines.slice(0, shown);
  const hidden = lines.length - visible.length;
  return (
    <li className="px-4 py-3">
      {why && <p className="text-sm text-fg-secondary">{why}</p>}
      <ul id={listId} className={why ? 'mt-1 border-l-2 border-line pl-3' : undefined}>
        {visible.map((line, index) => (
          <ReportLine
            key={`${line.assistantKey}:${line.file}:${line.path}:${index}`}
            line={line}
            showAssistant={showAssistant}
          />
        ))}
      </ul>
      {!small && (
        <button
          type="button"
          className={`${SECONDARY_BUTTON_CLASS} mt-1`}
          aria-expanded={shown > GROUP_SAMPLE}
          aria-controls={listId}
          onClick={() => setShown(hidden > 0 ? shown + STEP : GROUP_SAMPLE)}
        >
          {hidden > 0
            ? t(why ? 'admin.switchOver.report.moreSameReason' : 'admin.switchOver.report.more', {
                count: hidden
              })
            : t('admin.switchOver.report.less')}
        </button>
      )}
    </li>
  );
}

function OutcomeSection({ outcome, lines, showAssistant }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(OPEN.has(outcome));
  const groups = useMemo(() => groupByReason(lines), [lines]);
  return (
    <details
      className="rounded-lg border border-line bg-surface"
      open={open}
      onToggle={event => setOpen(event.currentTarget.open)}
      data-testid={`switch-over-lines-${outcome}`}
    >
      <summary className="cursor-pointer rounded-lg px-4 py-3 focus-visible:outline-2 focus-visible:outline-focus">
        <h3 className="inline text-base font-semibold text-fg-strong">
          {t(`admin.switchOver.outcome.${outcome}`)}
        </h3>{' '}
        <Badge tone={OUTCOME_TONES[outcome]} size="md">
          {t('admin.switchOver.report.lines', { count: lines.length })}
        </Badge>
        <span className="mt-0.5 block text-sm text-fg-muted">
          {t(`admin.switchOver.outcomeHint.${outcome}`)}
        </span>
      </summary>
      {open && (
        <ul className="divide-y divide-line border-t border-line">
          {groups.map(group => (
            <ReasonGroup key={group.why} {...group} showAssistant={showAssistant} />
          ))}
        </ul>
      )}
    </details>
  );
}

/**
 * Lines of the report, by outcome and reason: what is lost first and open. The
 * number of every group is always written out, also of the lines not shown.
 *
 * @param {Object} props
 * @param {Object[]} props.lines - Lines of `GET …/report`
 * @param {boolean} [props.showAssistant=true] - Say whose line it is
 */
export default function ReportLines({ lines, showAssistant = true }) {
  const { t, i18n } = useTranslation();
  const byOutcome = useMemo(
    () =>
      OUTCOMES.map(outcome => [outcome, lines.filter(line => line.outcome === outcome)]).filter(
        ([, members]) => members.length > 0
      ),
    [lines]
  );
  return (
    <div className="space-y-3">
      {!i18n.language?.startsWith('en') && lines.length > 0 && (
        <p className="text-sm text-fg-muted">{t('admin.switchOver.report.inEnglish')}</p>
      )}
      {byOutcome.map(([outcome, members]) => (
        <OutcomeSection
          key={outcome}
          outcome={outcome}
          lines={members}
          showAssistant={showAssistant}
        />
      ))}
      {lines.length === 0 && (
        <p className="text-sm text-fg-muted">{t('admin.switchOver.report.none')}</p>
      )}
    </div>
  );
}
