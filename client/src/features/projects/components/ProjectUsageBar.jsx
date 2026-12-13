// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useTranslation } from 'react-i18next';
import Icon from '../../../shared/components/Icon';
import { formatBytes } from '../../admin/utils/systemResourcesFormat';
import {
  bindingQuota,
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

/** The red of a full quota, as on main. */
const DANGER_TEXT = 'text-red-600 dark:text-red-400';

/**
 * The hatching of the pending segment: stripes of the text colour with
 * transparent gaps that show the bar's track. The colour comes from a
 * `text-*` class, so dark mode and the over-the-limit red need no second
 * gradient, and no `color-mix()` is needed (older browsers drop it).
 */
const PENDING_HATCH = {
  backgroundImage: 'repeating-linear-gradient(135deg, currentColor 0 3px, transparent 3px 6px)'
};

/**
 * Stripe colours of the pending segment, chosen for contrast against the
 * track (`bg-track`: gray-200 / dark gray-700, WCAG 1.4.11): indigo while the
 * items fit, red when adding them all would pass the limit.
 */
const PENDING_COLORS = {
  fits: 'text-indigo-600 dark:text-indigo-300', // palette-ok: no token is indigo-600 / indigo-300; picked for contrast with the fixed gray track
  over: DANGER_TEXT
};

/** The line that separates the pending segment from the used one. */
const SEGMENT_DIVIDER = 'border-l-2 border-white dark:border-gray-800'; // palette-ok: the gap shows the fixed white / gray-800 card behind the bar

/** The amount of the binding quota once the meter is not "ok". */
const BINDING_PART_CLASS = 'font-medium text-fg-secondary';

/**
 * The look of the status line under the meter, by its tone: an icon and
 * words in every state, so no state rests on colour alone.
 */
const STATUS_LOOKS = {
  near: { className: 'text-warning', icon: 'exclamation-triangle' },
  /** Full with the pending items: they still fit, so it informs, it does not warn. */
  fullPending: { className: 'text-fg-secondary', icon: 'information-circle' },
  full: { className: DANGER_TEXT, icon: 'exclamation-circle' },
  over: { className: `${DANGER_TEXT} font-semibold`, icon: 'x-circle' }
};

/**
 * The status line of the meter: what the binding quota's state means, in
 * words, or `null` while it is "ok".
 *
 * @param {Function} t - i18next `t`.
 * @param {ReturnType<typeof bindingQuota>} binding
 * @param {boolean} linksContext - The meter counts linked documents that are
 *   chosen (the iFinder tab and its review); a full storage does not block them.
 * @returns {{text: string, tone: keyof STATUS_LOOKS}|null}
 */
function statusOf(t, binding, linksContext) {
  const { key, level, remaining, excess } = binding;
  if (key === null || level === 'ok') return null;
  const items = key === 'items';
  if (level === 'near') {
    return {
      tone: 'near',
      text: items
        ? t('projects.usage.statusNearItems', 'Nearly full: {{count}} items left', {
            count: remaining
          })
        : t('projects.usage.statusNearStorage', 'Nearly full: {{free}} storage left', {
            free: formatBytes(remaining)
          })
    };
  }
  if (level === 'over') {
    return {
      tone: 'over',
      text: items
        ? t('projects.usage.statusOverItems', '{{count}} items over the limit', { count: excess })
        : t('projects.usage.statusOverStorage', 'Storage limit exceeded')
    };
  }
  if (items && binding.pending) {
    return {
      tone: 'fullPending',
      text: t('projects.usage.statusFullPending', 'No room left after these')
    };
  }
  if (items)
    return { tone: 'full', text: t('projects.usage.statusFullItems', 'Item limit reached') };
  return {
    tone: 'full',
    text: `${t('projects.usage.statusFullStorage', 'Storage limit reached')}${
      linksContext ? t('projects.usage.statusLinksFit', '; linked iFinder documents still fit') : ''
    }`
  };
}

/**
 * The visible amount of items and what the meter says of it to a screen
 * reader.
 *
 * @param {Function} t - i18next `t`.
 * @param {ReturnType<typeof projectUsage>['items']} items
 * @param {number} pending - Whole items pending (0 for none).
 * @param {boolean} withUnit - "14 of 50 items" (a project) or "14 of 50" (a
 *   smart collection, whose label already says "Documents").
 * @returns {{value: string, valueText: string}}
 */
function itemsTextOf(t, items, pending, withUnit) {
  if (items.limit === null) {
    const value = pending
      ? t('projects.usage.itemsPending', '{{used}} + {{pending}}', { used: items.used, pending })
      : String(items.used);
    return { value, valueText: value };
  }
  if (pending) {
    const values = { used: items.used, pending, limit: items.limit, count: items.limit };
    return {
      value: withUnit
        ? t(
            'projects.usage.itemsPendingOfUnit',
            '{{used}} + {{pending}} of {{count}} items',
            values
          )
        : t('projects.usage.itemsPendingOf', '{{used}} + {{pending}} of {{limit}}', values),
      valueText: t(
        'projects.usage.pendingValueText',
        '{{used}} added, {{pending}} selected, limit {{limit}}',
        values
      )
    };
  }
  const value = withUnit
    ? t('projects.usage.itemsOfUnit', '{{used}} of {{count}} items', {
        used: items.used,
        count: items.limit
      })
    : t('projects.usage.itemsOf', '{{used}} of {{limit}}', items);
  return { value, valueText: value };
}

/**
 * The visible storage amount: "212 B of 500 MB", or only what is used when
 * there is no storage limit.
 *
 * @param {Function} t - i18next `t`.
 * @param {ReturnType<typeof projectUsage>['bytes']} bytes
 * @returns {string}
 */
function storageTextOf(t, bytes) {
  if (bytes.limit === null) return formatBytes(bytes.used);
  return t('projects.usage.bytesOf', '{{used}} of {{limit}}', {
    used: formatBytes(bytes.used),
    limit: formatBytes(bytes.limit)
  });
}

/**
 * The meter's `aria-valuetext`: the items, the storage if any, and the
 * status line if any ("3 added, 3 selected, limit 6, 212 B of 500 MB. No room
 * left after these.").
 *
 * @param {string} itemsText
 * @param {string|null} storage
 * @param {{text: string}|null} status
 * @returns {string}
 */
function meterValueTextOf(itemsText, storage, status) {
  const amounts = storage ? `${itemsText}, ${storage}` : itemsText;
  return status ? `${amounts}. ${status.text}.` : amounts;
}

/**
 * The meter's track and its segments: the binding quota as it is now
 * (solid) and, while items bind, the items that are chosen but not added yet
 * (hatched).
 *
 * @param {Object} props
 * @param {string} props.label - The meter's name (its visible label).
 * @param {ReturnType<typeof bindingQuota>} props.binding - With a `key`.
 * @param {string} props.valueText - `aria-valuetext`.
 * @returns {JSX.Element}
 */
function QuotaBar({ label, binding, valueText }) {
  const { state, pending } = binding;
  const widths = quotaSegmentWidths(state, pending);
  return (
    <div
      className="mt-1 flex h-2 overflow-hidden rounded-full bg-track"
      role="meter"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={binding.percent}
      aria-valuetext={valueText}
    >
      <div
        className={`h-full ${BAR_COLORS[state.level]}`}
        style={{ width: `${widths.used}%` }}
        data-segment="used"
      />
      {pending && (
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
  );
}

/**
 * A project's usage against its limits as **one** meter (spec 1 §9.4, UI
 * brief 16): "Project limits", the items and the storage in text, and one
 * bar that fills to the *binding* quota, the one closer to its limit
 * ({@link bindingQuota}).
 *
 * - Text: "3 + 3 of 6 items · 212 B of 500 MB", items first. Once the meter
 *   is not "ok", the binding amount is set in a stronger colour.
 * - Bar: the binding quota, solid, amber near the limit and red at it; with
 *   `pending` and items binding, a second, hatched segment for the items that
 *   are chosen but not added yet (red when they would pass the limit).
 * - Status line, only when not "ok": "Nearly full: 1 item left", "No room left
 *   after these", "Item limit reached", "2 items over the limit", … with an
 *   icon, so the state never rests on colour alone.
 * - `role="meter"` (a quota is a level, not progress) named by the visible
 *   label, `aria-valuenow` the projected percent, and always an
 *   `aria-valuetext` that says the amounts and the status. No live region:
 *   the iFinder browser says "No room left in the project." itself.
 *
 * A smart collection keeps its one "Documents" quota (iFinder's cap, no
 * storage) and gets the same status line and role. No limit at all draws no
 * bar, only the amounts.
 *
 * @param {Object} props
 * @param {Object} props.project - With `usage` (and `items`).
 * @param {Object|null} props.config - `_config` with `limits`.
 * @param {number} [props.pending] - Items chosen but not added yet. Passing a
 *   number (0 included) marks the iFinder tab and its review, where a full
 *   storage still lets linked documents in (the status line says so).
 * @param {number} [props.replaces=0] - Item weight that the pending items
 *   replace: the edited saved search's own best N ("Edit search", D-4).
 *   The meter shows the project as it will be after the save, so an edit
 *   that fits is not shown as "Item limit reached".
 * @param {string} [props.className]
 * @returns {JSX.Element}
 *
 * @example
 * // A project of 6 of 6 items, one of them the edited search of 3:
 * <ProjectUsageBar project={project} config={config} pending={3} replaces={3} />
 * // => "3 + 3 of 6 items", "No room left after these" (not an error)
 */
function ProjectUsageBar({ project, config, pending, replaces = 0, className = '' }) {
  const { t } = useTranslation();
  const usage = projectUsage(project, config, { replaces });
  const binding = bindingQuota(usage, pending);
  const collection = isIFinderProject(project);
  const linksContext = Number.isFinite(pending);
  // The items text counts what is pending even where bytes bind (no hatched segment then).
  const pendingCount = pendingQuotaState(usage.items, pending).pending;

  const label = collection
    ? t('projects.usage.documents', 'Documents')
    : t('projects.usage.limits', 'Project limits');
  const items = itemsTextOf(t, usage.items, pendingCount, !collection);
  // A smart collection holds ids, not files: no storage.
  const storage = collection ? null : storageTextOf(t, usage.bytes);
  const status = statusOf(t, binding, linksContext);
  const look = status ? STATUS_LOOKS[status.tone] : null;

  const partClass = key => (status && binding.key === key ? BINDING_PART_CLASS : '');
  const valueText = meterValueTextOf(items.valueText, storage, status);

  return (
    <div
      className={`min-w-0 ${className}`}
      data-testid="project-usage"
      data-binding={binding.key ?? undefined}
      data-state={binding.level}
    >
      <div className="flex flex-wrap items-baseline justify-between gap-x-2 text-xs text-fg-tertiary">
        <span>{label}</span>
        <span className="tabular-nums">
          <span className={partClass('items')}>{items.value}</span>
          {storage && (
            <>
              {' · '}
              <span className={partClass('bytes')}>{storage}</span>
            </>
          )}
        </span>
      </div>
      {binding.key && <QuotaBar label={label} binding={binding} valueText={valueText} />}
      {status && (
        <p className={`mt-1 flex items-start gap-1 text-xs ${look.className}`}>
          <Icon name={look.icon} size="xs" aria-hidden="true" className="mt-0.5 shrink-0" />
          <span>{status.text}</span>
        </p>
      )}
    </div>
  );
}

export default ProjectUsageBar;
