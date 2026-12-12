// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useTranslation } from 'react-i18next';
import { formatBytes } from '../../admin/utils/systemResourcesFormat';
import {
  isIFinderProject,
  pendingQuotaState,
  projectUsage,
  quotaSegmentWidths
} from '../utils/projectView';

const BAR_COLORS = {
  ok: 'bg-indigo-500',
  warn: 'bg-amber-500',
  full: 'bg-red-500'
};

/**
 * The hatching of the pending segment: stripes of the text colour with
 * transparent gaps that show the bar's track. The colour comes from a
 * `text-*` class, so dark mode and the over-the-limit red need no second
 * gradient, and no `color-mix()` is needed (older browsers drop it).
 */
/** The red of a full quota, as on main. */
const DANGER_TEXT = 'text-red-600 dark:text-red-400';

const PENDING_HATCH = {
  backgroundImage: 'repeating-linear-gradient(135deg, currentColor 0 3px, transparent 3px 6px)'
};

/**
 * Stripe colours of the pending segment, chosen for contrast against the
 * track (`bg-gray-200` / `dark:bg-gray-700`, WCAG 1.4.11): indigo while the
 * items fit, red when adding them all would pass the limit.
 */
const PENDING_COLORS = {
  fits: 'text-indigo-600 dark:text-indigo-300', // palette-ok: no token is indigo-600 / indigo-300; picked for contrast with the fixed gray track
  over: DANGER_TEXT
};

/** The line that separates the pending segment from the used one. */
const SEGMENT_DIVIDER = 'border-l-2 border-white dark:border-gray-800'; // palette-ok: the gap shows the fixed white / gray-800 card behind the bar

/**
 * One quota as a labelled bar, optionally with a second, hatched segment for
 * items that are chosen but not added yet.
 *
 * @param {Object} props
 * @param {string} props.label
 * @param {string} props.value - The visible amount ("14 of 50", "14 + 12 of 50").
 * @param {{ratio: number, level: string, limit: number|null}} props.state - `quotaState`.
 * @param {ReturnType<typeof pendingQuotaState>|null} [props.pending] - The pending
 *   items; `null` (or none pending) draws one segment, as before.
 * @param {string} [props.valueText] - What the progress bar says to a screen
 *   reader instead of a bare percentage (used with a pending segment).
 * @returns {JSX.Element}
 */
function QuotaBar({ label, value, state, pending = null, valueText }) {
  const hasPending = Boolean(pending && pending.pending > 0);
  const warnText = state.level === 'full' || (hasPending && pending.over);
  const widths = quotaSegmentWidths(state, hasPending ? pending : null);
  return (
    <div className="min-w-0">
      <div className="flex justify-between gap-2 text-xs text-gray-600 dark:text-gray-400">
        <span>{label}</span>
        <span
          className={`${warnText ? DANGER_TEXT : ''} ${
            hasPending && pending.over ? 'font-semibold' : ''
          }`}
        >
          {value}
        </span>
      </div>
      {state.limit !== null && (
        <div
          className="mt-1 h-1.5 rounded-full bg-gray-200 dark:bg-gray-700 overflow-hidden flex"
          role="progressbar"
          aria-label={label}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={widths.used}
          aria-valuetext={hasPending ? valueText : undefined}
        >
          <div
            className={`h-full ${BAR_COLORS[state.level]}`}
            style={{ width: `${widths.used}%` }}
            data-segment="used"
          />
          {hasPending && (
            <div
              className={`h-full ${pending.over ? PENDING_COLORS.over : PENDING_COLORS.fits} ${
                widths.used > 0 && widths.pending > 0 ? SEGMENT_DIVIDER : ''
              }`}
              style={{ ...PENDING_HATCH, width: `${widths.pending}%` }}
              data-segment="pending"
              data-over={pending.over ? 'true' : 'false'}
            />
          )}
        </div>
      )}
    </div>
  );
}

/**
 * A project's usage against the quotas (spec 1 §9.4): items and bytes, each
 * as a bar that turns amber near the limit and red at it.
 *
 * With `pending`, the items bar also shows the items that are chosen but not
 * added yet as a second, hatched segment, and its text reads "14 + 12 of 50".
 * The segment is indigo, and red only when adding them all would pass the
 * limit; then the text says so in words too ("(over the limit)"), so the
 * state never rests on colour alone.
 *
 * @param {Object} props
 * @param {Object} props.project - With `usage` (and `items`).
 * @param {Object|null} props.config - `_config` with `limits`.
 * @param {number} [props.pending=0] - Items chosen but not added yet.
 * @param {string} [props.className]
 * @returns {JSX.Element}
 */
function ProjectUsageBar({ project, config, pending = 0, className = '' }) {
  const { t } = useTranslation();
  const usage = projectUsage(project, config);
  const itemsPending = pendingQuotaState(usage.items, pending);
  const hasPending = itemsPending.pending > 0;

  let itemsValue;
  let itemsValueText;
  if (hasPending && usage.items.limit !== null) {
    const values = {
      used: usage.items.used,
      pending: itemsPending.pending,
      limit: usage.items.limit
    };
    if (itemsPending.over) {
      itemsValue = t(
        'projects.usage.itemsPendingOfOver',
        '{{used}} + {{pending}} of {{limit}} (over the limit)',
        values
      );
      itemsValueText = t(
        'projects.usage.pendingValueTextOver',
        '{{used}} added, {{pending}} selected, limit {{limit}} exceeded',
        values
      );
    } else {
      itemsValue = t(
        'projects.usage.itemsPendingOf',
        '{{used}} + {{pending}} of {{limit}}',
        values
      );
      itemsValueText = t(
        'projects.usage.pendingValueText',
        '{{used}} added, {{pending}} selected, limit {{limit}}',
        values
      );
    }
  } else if (hasPending) {
    itemsValue = t('projects.usage.itemsPending', '{{used}} + {{pending}}', {
      used: usage.items.used,
      pending: itemsPending.pending
    });
  } else {
    itemsValue =
      usage.items.limit !== null
        ? t('projects.usage.itemsOf', '{{used}} of {{limit}}', usage.items)
        : String(usage.items.used);
  }
  const itemsPendingProp = hasPending ? itemsPending : null;

  const bytesValue =
    usage.bytes.limit !== null
      ? t('projects.usage.bytesOf', '{{used}} of {{limit}}', {
          used: formatBytes(usage.bytes.used),
          limit: formatBytes(usage.bytes.limit)
        })
      : formatBytes(usage.bytes.used);
  // A smart collection holds ids, not files: one bar, its documents against
  // iFinder's cap, and no storage.
  if (isIFinderProject(project)) {
    return (
      <div className={`grid grid-cols-1 gap-3 ${className}`} data-testid="project-usage">
        <QuotaBar
          label={t('projects.usage.documents', 'Documents')}
          value={itemsValue}
          state={usage.items}
          pending={itemsPendingProp}
          valueText={itemsValueText}
        />
      </div>
    );
  }
  return (
    <div
      className={`grid grid-cols-1 sm:grid-cols-2 gap-3 ${className}`}
      data-testid="project-usage"
    >
      <QuotaBar
        label={t('projects.usage.items', 'Items')}
        value={itemsValue}
        state={usage.items}
        pending={itemsPendingProp}
        valueText={itemsValueText}
      />
      <QuotaBar
        label={t('projects.usage.storage', 'Storage')}
        value={bytesValue}
        state={usage.bytes}
      />
    </div>
  );
}

export default ProjectUsageBar;
