// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import SecretRevealDialog from '../../../../shared/components/SecretRevealDialog';
import { useAnnounce } from '../../../../shared/announce/AnnouncerProvider';
import { writeClipboardText } from '../../../../shared/utils/clipboard';
import { buildApiUrl } from '../../../../utils/runtimeBasePath';
import { FIELD_INPUT_CLASS, FIELD_LABEL_CLASS, SMALL_BUTTON_CLASS } from '../steps/stepFields';
import MailFields, { useMailSources } from './MailFields';
import {
  SCHEDULE_PRESETS,
  WEEKDAYS,
  absoluteUrl,
  cronOf,
  newTrigger,
  presetOf,
  timezoneOptions,
  webhookExample
} from './triggerModel';

const PRESET_LABELS = Object.freeze({
  hourly: 'Every hour',
  daily: 'Every day',
  weekdays: 'Every weekday (Monday to Friday)',
  weekly: 'Once a week',
  custom: 'Custom (cron pattern)'
});

const WEEKDAY_LABELS = Object.freeze({
  1: 'Monday',
  2: 'Tuesday',
  3: 'Wednesday',
  4: 'Thursday',
  5: 'Friday',
  6: 'Saturday',
  0: 'Sunday'
});

const PAUSE_TEXTS = Object.freeze({
  admin: 'Paused by an administrator. It starts nothing until an administrator resumes it.',
  owner_inactive:
    'Paused: the person it runs as is deactivated, deleted, or has not signed in for a long time.',
  owner_no_access:
    'Paused: the person it runs as may no longer run this workflow or use its steps.',
  not_allowed: 'Paused: the person it runs as may no longer let workflows run by themselves.',
  too_often: 'Paused: this schedule runs more often than your administrator allows.',
  changed_by_editor:
    'Paused: someone you shared this workflow with changed its steps. Check the steps, then save to let it run again.'
});

const OUTCOME_TEXTS = Object.freeze({
  started: 'Last run started {{when}}.',
  held: 'Last time {{when}}: held, because an administrator paused unattended runs.',
  paused: 'Last time {{when}}: did not start, because the trigger is paused.',
  skipped: 'Last time {{when}}: nothing to start.',
  failed: 'Last time {{when}}: the run could not start.'
});

const KIND_LABELS = Object.freeze({
  schedule: 'On a schedule',
  webhook: 'When another system calls it',
  mail: 'When a new mail arrives'
});

/** A date and time in the reader's language. */
function formatWhen(iso, language) {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleString(language, { dateStyle: 'medium', timeStyle: 'short' });
}

/** Whom a trigger runs as, its pause and its last outcome. */
function TriggerStatus({ trigger, state, mode }) {
  const { t, i18n } = useTranslation();
  const owner = state?.owner || trigger.owner || null;
  const paused = state?.paused || null;
  return (
    <div className="mt-2 space-y-1 text-xs" data-testid={`trigger-status-${trigger.id}`}>
      <p className="text-fg-muted">
        {/* A personal workflow's triggers always run as its owner, who is the reader. */}
        {owner && mode !== 'personal'
          ? t('workflows.triggers.runsAs', 'Runs as {{name}}, with their rights.', {
              name: owner.name || owner.id
            })
          : mode === 'admin'
            ? t(
                'workflows.triggers.runsAsNew',
                'Runs as you, with your rights, once you save the workflow.'
              )
            : t('workflows.triggers.runsAsYou', 'Runs as you, with your rights.')}
      </p>
      {paused && (
        <p
          className="rounded-control bg-warning-subtle px-2 py-1 text-warning"
          data-testid={`trigger-paused-${trigger.id}`}
        >
          {t(`workflows.triggers.paused.${paused.reason}`, PAUSE_TEXTS[paused.reason] || '')}
        </p>
      )}
      {state?.lastOutcome && state?.lastFiredAt && (
        <p className="text-fg-muted">
          {t(
            `workflows.triggers.outcome.${state.lastOutcome}`,
            OUTCOME_TEXTS[state.lastOutcome] || OUTCOME_TEXTS.failed,
            { when: formatWhen(state.lastFiredAt, i18n.language) }
          )}
        </p>
      )}
    </div>
  );
}

/** Whether the runs of a trigger may change other systems without asking its owner. */
function WithoutAskingField({ trigger, onChange, readOnly }) {
  const { t } = useTranslation();
  const baseId = useId();
  return (
    <div className="mt-3 flex items-start gap-2">
      <input
        id={baseId}
        type="checkbox"
        checked={trigger.withoutAsking === true}
        disabled={readOnly}
        aria-describedby={`${baseId}-hint`}
        onChange={event =>
          onChange({ ...trigger, withoutAsking: event.target.checked || undefined })
        }
        className="mt-0.5"
        data-testid={`trigger-without-asking-${trigger.id}`}
      />
      <div>
        <label htmlFor={baseId} className="text-sm text-fg">
          {t('workflows.triggers.withoutAsking', 'Change other systems without asking')}
        </label>
        <p id={`${baseId}-hint`} className="text-xs text-fg-muted">
          {trigger.withoutAsking === true
            ? t(
                'workflows.triggers.withoutAskingOn',
                'A run creates or changes things in connected systems on its own. It still asks before it deletes something, and where an administrator requires it.'
              )
            : t(
                'workflows.triggers.withoutAskingOff',
                'When a call needs approval, the run waits and asks the person it runs as.'
              )}
        </p>
      </div>
    </div>
  );
}

/** The fields of a schedule: how often, at what time, in which time zone. */
function ScheduleFields({ trigger, onChange, readOnly, minIntervalMinutes }) {
  const { t } = useTranslation();
  const baseId = useId();
  const derived = presetOf(trigger.cron);
  // "Custom" is a choice, not something read from the cron: a custom pattern
  // that happens to match a preset (on the way to another one) stays custom.
  const [custom, setCustom] = useState(() => derived.preset === 'custom');
  const choice = custom ? { ...derived, preset: 'custom' } : derived;
  const set = next => onChange({ ...trigger, cron: cronOf({ ...choice, ...next }) });
  const zones = timezoneOptions(trigger.timezone);
  return (
    <div className="grid gap-3 sm:grid-cols-3">
      <div>
        <label htmlFor={`${baseId}-preset`} className={FIELD_LABEL_CLASS}>
          {t('workflows.triggers.howOften', 'How often')}
        </label>
        <select
          id={`${baseId}-preset`}
          value={choice.preset}
          disabled={readOnly}
          onChange={event => {
            const preset = event.target.value;
            setCustom(preset === 'custom');
            if (preset === 'custom') return;
            set({ ...presetOf(trigger.cron), preset });
          }}
          className={FIELD_INPUT_CLASS}
        >
          {SCHEDULE_PRESETS.map(preset => (
            <option key={preset} value={preset}>
              {t(`workflows.triggers.presets.${preset}`, PRESET_LABELS[preset])}
            </option>
          ))}
        </select>
      </div>
      {choice.preset === 'weekly' && (
        <div>
          <label htmlFor={`${baseId}-day`} className={FIELD_LABEL_CLASS}>
            {t('workflows.triggers.day', 'Day')}
          </label>
          <select
            id={`${baseId}-day`}
            value={choice.weekday}
            disabled={readOnly}
            onChange={event => set({ weekday: event.target.value })}
            className={FIELD_INPUT_CLASS}
          >
            {WEEKDAYS.map(day => (
              <option key={day} value={day}>
                {t(`workflows.triggers.weekdays.${day}`, WEEKDAY_LABELS[day])}
              </option>
            ))}
          </select>
        </div>
      )}
      {['daily', 'weekdays', 'weekly'].includes(choice.preset) && (
        <div>
          <label htmlFor={`${baseId}-time`} className={FIELD_LABEL_CLASS}>
            {t('workflows.triggers.time', 'Time')}
          </label>
          <input
            id={`${baseId}-time`}
            type="time"
            value={choice.time}
            disabled={readOnly}
            onChange={event => event.target.value && set({ time: event.target.value })}
            className={FIELD_INPUT_CLASS}
          />
        </div>
      )}
      {choice.preset === 'custom' && (
        <div>
          <label htmlFor={`${baseId}-cron`} className={FIELD_LABEL_CLASS}>
            {t('workflows.triggers.cron', 'Cron pattern')}
          </label>
          <input
            id={`${baseId}-cron`}
            type="text"
            value={trigger.cron || ''}
            disabled={readOnly}
            spellCheck={false}
            placeholder="0 6 * * 1"
            aria-describedby={`${baseId}-cron-hint`}
            onChange={event => onChange({ ...trigger, cron: event.target.value })}
            className={`${FIELD_INPUT_CLASS} font-mono`}
          />
          <p id={`${baseId}-cron-hint`} className="mt-0.5 text-xs text-fg-muted">
            {t('workflows.triggers.cronHint', 'Minute, hour, day of month, month, day of week.')}
          </p>
        </div>
      )}
      <div>
        <label htmlFor={`${baseId}-zone`} className={FIELD_LABEL_CLASS}>
          {t('workflows.triggers.timezone', 'Time zone')}
        </label>
        <select
          id={`${baseId}-zone`}
          value={trigger.timezone || 'UTC'}
          disabled={readOnly}
          onChange={event => onChange({ ...trigger, timezone: event.target.value })}
          className={FIELD_INPUT_CLASS}
        >
          {zones.map(zone => (
            <option key={zone} value={zone}>
              {zone}
            </option>
          ))}
        </select>
      </div>
      {minIntervalMinutes > 0 && (
        <p className="text-xs text-fg-muted sm:col-span-3">
          {t(
            'workflows.triggers.minInterval',
            'A schedule may run at most once every {{minutes}} minutes.',
            { minutes: minIntervalMinutes }
          )}
        </p>
      )}
    </div>
  );
}

/** The address of a webhook, its secret and how to call it. */
function WebhookFields({ trigger, workflowId, saved, hasSecret, onNewSecret, readOnly }) {
  const { t } = useTranslation();
  const announce = useAnnounce();
  const baseId = useId();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const address = workflowId
    ? absoluteUrl(
        buildApiUrl(
          `workflows/${encodeURIComponent(workflowId)}/webhooks/${encodeURIComponent(trigger.id)}`
        ),
        window.location.origin
      )
    : '';

  const copy = async () => {
    try {
      await writeClipboardText(address);
      announce(t('workflows.triggers.addressCopied', 'Address copied'));
    } catch {
      document.getElementById(`${baseId}-address`)?.select();
    }
  };

  const mint = async () => {
    setBusy(true);
    setError(null);
    try {
      await onNewSecret(trigger.id);
    } catch (err) {
      setError(
        err?.message || t('workflows.triggers.secretFailed', 'The secret could not be made.')
      );
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-2">
      <div>
        <label htmlFor={`${baseId}-address`} className={FIELD_LABEL_CLASS}>
          {t('workflows.triggers.address', 'Address')}
        </label>
        {address ? (
          <div className="flex gap-2">
            <input
              id={`${baseId}-address`}
              type="text"
              readOnly
              value={address}
              onFocus={event => event.target.select()}
              className={`${FIELD_INPUT_CLASS} min-w-0 font-mono`}
              data-testid={`webhook-address-${trigger.id}`}
            />
            <button type="button" className={SMALL_BUTTON_CLASS} onClick={copy}>
              {t('workflows.triggers.copy', 'Copy')}
            </button>
          </div>
        ) : (
          <p className="text-xs text-fg-muted">
            {t(
              'workflows.triggers.addressAfterSave',
              'The address appears once the workflow is saved.'
            )}
          </p>
        )}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <p className="text-xs text-fg-secondary" data-testid={`webhook-secret-${trigger.id}`}>
          {hasSecret
            ? t('workflows.triggers.secretSet', 'A secret is set. It is not shown again.')
            : t(
                'workflows.triggers.noSecret',
                'No secret yet: every call is refused until you create one.'
              )}
        </p>
        {!readOnly && (
          <button
            type="button"
            className={SMALL_BUTTON_CLASS}
            disabled={!saved || busy}
            onClick={mint}
            data-testid={`webhook-new-secret-${trigger.id}`}
          >
            {hasSecret
              ? t('workflows.triggers.newSecret', 'New secret')
              : t('workflows.triggers.createSecret', 'Create secret')}
          </button>
        )}
        {!readOnly && !saved && (
          <span className="text-xs text-fg-muted">
            {t('workflows.triggers.saveFirst', 'Save the workflow first.')}
          </span>
        )}
      </div>
      {error && <p className="text-xs text-danger">{error}</p>}
      <p className="text-xs text-fg-muted">
        {t(
          'workflows.triggers.webhookHint',
          'The other system sends a POST with a JSON body to this address and signs it with the secret. It gets the run back. The same call sent twice starts one run.'
        )}
      </p>
      {address && (
        <details
          className="text-xs text-fg-secondary"
          data-testid={`webhook-example-${trigger.id}`}
        >
          <summary className="cursor-pointer">
            {t('workflows.triggers.webhookExample', 'Show an example call')}
          </summary>
          <p className="mt-1">
            {t(
              'workflows.triggers.webhookExampleHint',
              'Put the secret into SECRET. A sender that can sign only the body, such as GitHub, sends the header X-Hub-Signature-256 instead.'
            )}
          </p>
          <pre className="mt-1 overflow-x-auto rounded-control border border-line bg-surface-muted p-2 font-mono">
            {webhookExample(address)}
          </pre>
        </details>
      )}
    </div>
  );
}

/**
 * "When it runs": by hand, on a schedule, when another system calls a
 * webhook, or when a new mail arrives. Shared by the step list and flow editors of admin workflows and the
 * editor of personal workflows. A run a trigger starts acts as the trigger's
 * owner; the section says whom, whether a trigger is paused and why, and what
 * came of its last fire.
 *
 * @param {Object} props
 * @param {Object[]} props.triggers - The triggers as the editor holds them.
 * @param {((triggers: Object[]) => void)|null} props.onChange - Null shows them read-only.
 * @param {string|null} props.workflowId - The saved workflow's id; null before the first save.
 * @param {'admin'|'personal'} [props.mode='admin']
 * @param {Object<string, Object>} [props.states] - Trigger id → `{ owner, paused, lastOutcome,
 *   lastFiredAt, mailProblem }`, from the server.
 * @param {Set<string>} [props.savedIds] - Ids of the triggers that are saved: only those get a secret.
 * @param {(triggerId: string) => Promise<string>} [props.onNewSecret] - Mints a secret.
 * @param {number} [props.minIntervalMinutes=0]
 * @param {string|null} [props.notAllowed] - Why the caller cannot add triggers.
 */
function WhenItRunsSection({
  triggers = [],
  onChange,
  workflowId,
  mode = 'admin',
  states = {},
  savedIds = new Set(),
  onNewSecret,
  minIntervalMinutes = 0,
  notAllowed = null
}) {
  const { t } = useTranslation();
  const [revealed, setRevealed] = useState(null);
  const mailSources = useMailSources();
  const [minted, setMinted] = useState(() => new Set());
  const readOnly = !onChange;
  const list = Array.isArray(triggers) ? triggers : [];

  const update = (id, next) => onChange(list.map(trigger => (trigger.id === id ? next : trigger)));
  const remove = id => onChange(list.filter(trigger => trigger.id !== id));
  const add = kind => onChange([...list, newTrigger(list, kind, savedIds, mailSources?.[0])]);
  const kindLabel = ({ type }) =>
    t(`workflows.triggers.kinds.${type}`, KIND_LABELS[type] || KIND_LABELS.schedule);

  const mintSecret = async triggerId => {
    const secret = await onNewSecret(triggerId);
    setMinted(current => new Set(current).add(triggerId));
    setRevealed({ triggerId, secret });
  };

  return (
    <section
      aria-labelledby="workflow-triggers-heading"
      className="space-y-3"
      data-testid="workflow-triggers"
    >
      <h2 id="workflow-triggers-heading" className="text-base font-semibold text-fg">
        {t('workflows.triggers.heading', 'When it runs')}
      </h2>
      <p className="text-sm text-fg-muted">
        {mode === 'personal'
          ? t(
              'workflows.triggers.introPersonal',
              'You and the people you share it with start it by hand. It can also run by itself, on a schedule, when another system calls it or when a new mail arrives. Then it runs as you.'
            )
          : t(
              'workflows.triggers.intro',
              'Anyone who may run it starts it by hand. It can also run by itself, on a schedule, when another system calls it or when a new mail arrives. Then it runs as the administrator who set the trigger.'
            )}
      </p>
      <ul className="space-y-3">
        <li className="rounded-lg border border-line bg-surface p-3 text-sm text-fg">
          {t('workflows.triggers.byHand', 'By hand, from Workflows')}
        </li>
        {list.map(trigger => (
          <li
            key={trigger.id}
            className="rounded-lg border border-line bg-surface p-3"
            data-testid={`trigger-${trigger.id}`}
          >
            <div className="mb-2 flex items-center justify-between gap-2">
              <h3 className="text-sm font-medium text-fg">{kindLabel(trigger)}</h3>
              {!readOnly && (
                <button
                  type="button"
                  className={SMALL_BUTTON_CLASS}
                  onClick={() => remove(trigger.id)}
                  aria-label={t('workflows.triggers.removeNamed', 'Remove {{kind}}', {
                    kind: kindLabel(trigger)
                  })}
                >
                  {t('workflows.triggers.remove', 'Remove')}
                </button>
              )}
            </div>
            {trigger.type === 'webhook' ? (
              <WebhookFields
                trigger={trigger}
                workflowId={workflowId}
                saved={Boolean(workflowId) && savedIds.has(trigger.id)}
                hasSecret={trigger.hasSecret === true || minted.has(trigger.id)}
                onNewSecret={mintSecret}
                readOnly={readOnly || !onNewSecret}
              />
            ) : trigger.type === 'mail' ? (
              <MailFields
                trigger={trigger}
                state={states[trigger.id]}
                sources={mailSources}
                onChange={next => update(trigger.id, next)}
                readOnly={readOnly}
              />
            ) : (
              <ScheduleFields
                trigger={trigger}
                onChange={next => update(trigger.id, next)}
                readOnly={readOnly}
                minIntervalMinutes={minIntervalMinutes}
              />
            )}
            <WithoutAskingField
              trigger={trigger}
              onChange={next => update(trigger.id, next)}
              readOnly={readOnly}
            />
            <TriggerStatus trigger={trigger} state={states[trigger.id]} mode={mode} />
          </li>
        ))}
      </ul>
      {notAllowed && <p className="text-sm text-fg-muted">{notAllowed}</p>}
      {!readOnly && !notAllowed && (
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            className={SMALL_BUTTON_CLASS}
            onClick={() => add('schedule')}
            data-testid="add-schedule-trigger"
          >
            {t('workflows.triggers.addSchedule', 'Add a schedule')}
          </button>
          <button
            type="button"
            className={SMALL_BUTTON_CLASS}
            onClick={() => add('webhook')}
            data-testid="add-webhook-trigger"
          >
            {t('workflows.triggers.addWebhook', 'Add a webhook')}
          </button>
          {mailSources?.length > 0 && (
            <button
              type="button"
              className={SMALL_BUTTON_CLASS}
              onClick={() => add('mail')}
              data-testid="add-mail-trigger"
            >
              {t('workflows.triggers.addMail', 'Start on new mail')}
            </button>
          )}
        </div>
      )}
      <SecretRevealDialog
        isOpen={Boolean(revealed)}
        title={t('workflows.triggers.secretTitle', 'The secret of this webhook')}
        secret={revealed?.secret || ''}
        description={t(
          'workflows.triggers.secretDescription',
          'Give it to the system that calls the webhook. It signs each call with it.'
        )}
        onDone={() => setRevealed(null)}
      />
    </section>
  );
}

export default WhenItRunsSection;
