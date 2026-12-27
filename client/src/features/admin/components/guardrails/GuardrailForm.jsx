// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useId } from 'react';
import { useTranslation } from 'react-i18next';
import Icon from '../../../../shared/components/Icon';
import DynamicLanguageEditor from '../../../../shared/components/DynamicLanguageEditor';
import Switch from '../../../../shared/components/Switch';
import GroupMultiSelect from '../GroupMultiSelect';
import {
  CHECKBOX_CLASS,
  HELP_CLASS,
  INPUT_CLASS,
  LABEL_CLASS,
  MONO_INPUT_CLASS,
  RADIO_CLASS,
  SECONDARY_BUTTON_CLASS
} from '../formStyles';
import { BUILTIN_EXAMPLES, overrideModeOf } from './guardrailUi';
import GuardrailTryIt from './GuardrailTryIt';
import GuardrailBuiltinRule from './GuardrailBuiltinRule';
import GuardrailToolFields from './GuardrailToolFields';
import GuardrailWebhookFields from './GuardrailWebhookFields';
import GuardrailEntityFields from './GuardrailEntityFields';
import GuardrailBrowserModel from './GuardrailBrowserModel';
import useFeatureFlags from '../../../../shared/hooks/useFeatureFlags';
import GuardrailModelCheckFields from './GuardrailModelCheckFields';
import { modelCheckTemplate } from '../../../../../../shared/guardrails/modelCheckTemplates.js';
import {
  ACTIONS,
  BUILTIN_KINDS,
  MAX_WEBHOOKS,
  MODEL_CHECK_ACTIONS,
  MODEL_CHECK_STAGES,
  SCOPES,
  SERVER_ONLY_DETECTORS,
  STAGES,
  TOOL_STAGES,
  WARN_CHOICES
} from '../../../../../../shared/guardrails/kinds.js';
import { getLocalizedContent } from '../../../../utils/localizeContent';

const ID_PATTERN = /^[a-z0-9][a-z0-9-]{0,62}$/;
const LABEL_PATTERN = /^[a-zA-Z][a-zA-Z0-9_]{0,40}$/;

function Section({ number, title, description, children, testId }) {
  return (
    <section
      className="rounded-lg border border-line bg-surface p-5 shadow-xs"
      data-testid={testId}
    >
      <h2 className="text-base font-semibold text-fg-strong">
        <span className="mr-2 text-fg-muted">{number}.</span>
        {title}
      </h2>
      {description && <p className="mt-1 text-sm text-fg-muted">{description}</p>}
      <div className="mt-4 space-y-4">{children}</div>
    </section>
  );
}

/**
 * A checkbox or radio button. The hint describes it (`aria-describedby`)
 * rather than being part of its name, so "Block" is named "Block".
 */
function Choice({ type, label, hint, className, ...inputProps }) {
  const id = useId();
  return (
    <div className="flex items-start gap-2 text-sm text-fg">
      <input
        id={id}
        type={type}
        className={`${className} mt-0.5`}
        aria-describedby={hint ? `${id}-hint` : undefined}
        {...inputProps}
      />
      <div>
        <label htmlFor={id}>{label}</label>
        {hint && (
          <p id={`${id}-hint`} className="text-xs text-fg-muted">
            {hint}
          </p>
        )}
      </div>
    </div>
  );
}

function Check({ checked, onChange, label, hint, disabled }) {
  return (
    <Choice
      type="checkbox"
      className={CHECKBOX_CLASS}
      checked={checked}
      disabled={disabled}
      onChange={event => onChange(event.target.checked)}
      label={label}
      hint={hint}
    />
  );
}

function Radio({ name, value, current, onChange, label, hint, disabled }) {
  return (
    <Choice
      type="radio"
      className={RADIO_CLASS}
      name={name}
      value={value}
      checked={current === value}
      onChange={() => onChange(value)}
      label={label}
      hint={hint}
      disabled={disabled}
    />
  );
}

/** The stages a guardrail that masks keeps: all but the answer, at least the request. */
const maskableStages = stages => {
  const kept = (stages || []).filter(stage => stage !== 'output');
  return kept.length ? kept : ['input'];
};

const toggle = (list, value, on) =>
  on ? [...new Set([...(list || []), value])] : (list || []).filter(item => item !== value);

/**
 * The form of one guardrail (Admin → Guardrails → edit). Sections follow the
 * concept: name and message, what to check, how to detect, what to do, where
 * it applies, the check in the browser, and Try it.
 *
 * @param {Object} props
 * @param {Object} props.value - The guardrail being edited
 * @param {(next: Object) => void} props.onChange
 * @param {boolean} props.isNew - The id can be set
 * @param {string[]} props.takenIds - Ids of the other guardrails
 * @param {{apps: Object[], models: Object[], groups: Object}} props.choices
 */
/**
 * A model check's settings that fit an action (#4435): only a blocking check
 * has a timing, and only an observing one checks a share of the chats.
 */
function modelChecksFor(detectors, action) {
  return detectors.map(detector => {
    if (detector.type !== 'modelCheck') return detector;
    const { timing, sampleRate, ...rest } = detector;
    return {
      ...rest,
      ...(action === 'block' ? { timing: timing || 'interrupt' } : {}),
      ...(action === 'observe' && sampleRate !== undefined ? { sampleRate } : {})
    };
  });
}

export default function GuardrailForm({ value, onChange, isNew, takenIds = [], choices }) {
  const { t, i18n } = useTranslation();
  const formId = useId();
  const set = changes => onChange({ ...value, ...changes });
  const detectors = value.detectors || [];
  // The schema allows several builtin detectors; the checkboxes show and keep
  // the patterns of all of them, merged into one detector on a change.
  const builtinPatterns = [
    ...new Set(
      detectors
        .filter(detector => detector.type === 'builtin')
        .flatMap(detector => detector.patterns || [])
    )
  ];
  const hasSecrets = detectors.some(detector => detector.type === 'secrets');
  const hasWebhook = detectors.some(detector => detector.type === 'webhook');
  // A check service checks messages and tools, and does not mask (yet).
  const webhookPossible = value.action !== 'mask' && !(value.stages || []).includes('output');
  const webhookCount = detectors.filter(detector => detector.type === 'webhook').length;
  const webhooksFull = webhookCount >= MAX_WEBHOOKS;
  const hasEntities = detectors.some(detector => detector.type === 'entities');
  // One entity model per guardrail; it reads messages and tools, not answers.
  const entitiesPossible = !hasEntities && !(value.stages || []).includes('output');
  const checksInput = (value.stages || []).includes('input');
  const answersOnly = !checksInput;
  // A model check (#4435) stands alone in its guardrail and reads messages,
  // answers and tool results; it observes, warns or blocks, never masks.
  const hasModelCheck = detectors.some(detector => detector.type === 'modelCheck');
  const modelCheckPossible = detectors.length === 0;
  const addModelCheck = () => {
    const template = modelCheckTemplate('promptInjection');
    const stages = (value.stages || []).filter(stage => MODEL_CHECK_STAGES.includes(stage));
    set({
      detectors: [
        {
          type: 'modelCheck',
          model: '',
          template: template.id,
          policy: template.policy,
          categories: [...template.categories]
        }
      ],
      stages: stages.length ? stages : ['input'],
      action: 'observe',
      // It only observes: a failed check refuses nothing.
      onError: 'open',
      browser: { ...(value.browser || {}), enabled: false, mode: value.browser?.mode || 'test' }
    });
  };

  // Secrets of the installation and check services never run in a browser: a
  // guardrail left with only those loses its browser check, which the schema
  // refuses. An entity model stays with the browser's own model (#4437).
  const setDetectors = next => {
    const serverOnly =
      next.length > 0 && next.every(detector => SERVER_ONLY_DETECTORS.includes(detector.type));
    const browserModel =
      value.browser?.model === true && next.some(detector => detector.type === 'entities');
    set(
      serverOnly && !browserModel && value.browser?.enabled
        ? { detectors: next, browser: { ...value.browser, enabled: false } }
        : { detectors: next }
    );
  };
  const setBuiltin = (kind, on) => {
    const patterns = toggle(builtinPatterns, kind, on);
    const others = detectors.filter(detector => detector.type !== 'builtin');
    setDetectors(patterns.length ? [{ type: 'builtin', patterns }, ...others] : others);
  };
  const setSecrets = on =>
    setDetectors(
      on
        ? [...detectors, { type: 'secrets' }]
        : detectors.filter(detector => detector.type !== 'secrets')
    );
  const updateDetector = (index, changes) =>
    setDetectors(
      detectors.map((detector, at) => (at === index ? { ...detector, ...changes } : detector))
    );
  const removeDetector = index => setDetectors(detectors.filter((_, at) => at !== index));

  const idError = isNew
    ? !value.id
      ? null
      : !ID_PATTERN.test(value.id)
        ? t(
            'admin.guardrails.edit.idInvalid',
            'Use lower-case letters, digits and hyphens; start with a letter or digit.'
          )
        : takenIds.includes(value.id)
          ? t('admin.guardrails.edit.idTaken', 'Another guardrail has this id.')
          : null
    : null;

  // Without an override setting, a warning that offers "send anyway" lets
  // everyone send anyway: the same default as effectiveOverride() on the server.
  const override = value.override || {
    allowed: value.action === 'warn' && (value.warnChoices || ['sendAnyway']).includes('sendAnyway')
  };
  const overrideMode = overrideModeOf(override);
  const setOverrideMode = mode => {
    set({
      override:
        mode === 'no'
          ? { allowed: false }
          : {
              allowed: true,
              ...(mode === 'groups' ? { groups: override.groups || [] } : {}),
              ...(override.reasonRequired ? { reasonRequired: true } : {})
            }
    });
  };
  const onError = value.onError || (value.action === 'block' ? 'closed' : 'open');
  // An entity model on the server has a counterpart that runs in the browser (#4437).
  const browserModelOn = useFeatureFlags().isEnabled('guardrailBrowserModel', false);
  // The browser sees only what a person types, and never secrets.
  const browserPossible =
    value.action !== 'mask' &&
    (value.stages || []).includes('input') &&
    (value.scope || ['userMessage', 'attachments']).includes('userMessage') &&
    (hasEntities ||
      detectors.some(detector => ['builtin', 'wordlist', 'regex'].includes(detector.type)));
  // Without patterns only the model can check in the browser.
  const browserNeedsModel =
    hasEntities &&
    !detectors.some(detector => ['builtin', 'wordlist', 'regex'].includes(detector.type));
  const browserMode = value.browser?.enabled ? value.browser.mode || 'test' : 'off';
  const setBrowserMode = mode =>
    set({
      browser:
        mode === 'off'
          ? { ...(value.browser || {}), enabled: false, mode: value.browser?.mode || 'test' }
          : {
              ...(value.browser || {}),
              enabled: true,
              mode,
              ...(browserNeedsModel ? { model: true } : {})
            }
    });
  const appliesTo = value.appliesTo || {};
  const setApplies = changes => set({ appliesTo: { ...appliesTo, ...changes } });
  const preview = getLocalizedContent(value.message, i18n.language);

  return (
    <div className="space-y-6">
      <Section
        number={1}
        testId="guardrail-section-name"
        title={t('admin.guardrails.edit.nameSection', 'Name and message')}
        description={t(
          'admin.guardrails.edit.nameSectionHelp',
          'People see the message when this guardrail blocks or warns. Write it in every language your users use.'
        )}
      >
        <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
          <div className="min-w-0 flex-1">
            <label htmlFor={`${formId}-id`} className={LABEL_CLASS}>
              {t('admin.guardrails.edit.id', 'ID')}
            </label>
            <input
              id={`${formId}-id`}
              className={MONO_INPUT_CLASS}
              value={value.id || ''}
              disabled={!isNew}
              required
              aria-invalid={idError ? 'true' : undefined}
              aria-describedby={`${formId}-id-help`}
              onChange={event => set({ id: event.target.value.trim() })}
            />
            <p
              id={`${formId}-id-help`}
              className={idError ? 'mt-1 text-xs text-danger' : HELP_CLASS}
            >
              {idError ||
                t(
                  'admin.guardrails.edit.idHelp',
                  'Used in events and reports. It cannot be changed later.'
                )}
            </p>
          </div>
          <Switch
            checked={value.enabled !== false}
            onChange={enabled => set({ enabled })}
            label={t('admin.guardrails.edit.enabled', 'On')}
            className="sm:pt-7"
          />
        </div>
        <DynamicLanguageEditor
          label={t('admin.guardrails.edit.name', 'Name')}
          name="name"
          value={value.name || { en: '' }}
          onChange={name => set({ name })}
          required
        />
        <DynamicLanguageEditor
          label={t('admin.guardrails.edit.message', 'Message to users')}
          name="message"
          type="textarea"
          value={value.message || { en: '' }}
          onChange={message => set({ message })}
          required
        />
        {preview && (
          <div>
            <p className="text-xs font-medium text-fg-muted">
              {t('admin.guardrails.edit.preview', 'In the chat:')}
            </p>
            <div className="mt-1 flex items-start gap-2 rounded-md border border-warning bg-warning-subtle p-3 text-sm text-fg">
              <Icon name="shield-exclamation" size="sm" className="mt-0.5 text-warning" />
              <span>{preview}</span>
            </div>
          </div>
        )}
      </Section>

      <Section
        number={2}
        testId="guardrail-section-check"
        title={t('admin.guardrails.edit.checkSection', 'What to check')}
      >
        <fieldset className="space-y-2">
          <legend className={LABEL_CLASS}>{t('admin.guardrails.edit.stages', 'Check')}</legend>
          {STAGES.map(stage => (
            <Check
              key={stage}
              checked={(value.stages || []).includes(stage)}
              onChange={on => set({ stages: toggle(value.stages, stage, on) })}
              label={t(`admin.guardrails.edit.stageLabel.${stage}`, stage)}
              hint={
                value.action === 'mask' && stage === 'output'
                  ? t(
                      'admin.guardrails.edit.stageMaskHint',
                      'A guardrail that masks checks what is sent, not answers.'
                    )
                  : hasWebhook && stage === 'output'
                    ? t(
                        'admin.guardrails.edit.stageWebhookHint',
                        'A check service checks what is sent, not answers while they stream.'
                      )
                    : hasEntities && stage === 'output'
                      ? t(
                          'admin.guardrails.edit.stageEntitiesHint',
                          'An entity model checks what is sent, not answers while they stream.'
                        )
                      : hasModelCheck && !MODEL_CHECK_STAGES.includes(stage)
                        ? t(
                            'admin.guardrails.edit.stageModelCheckHint',
                            'A model check reads messages, answers and tool results.'
                          )
                        : t(`admin.guardrails.edit.stageHint.${stage}`, '')
              }
              // Masking changes what is sent: an answer has been written already.
              // A check service cannot hold back an answer piece by piece.
              disabled={
                ((value.action === 'mask' || hasWebhook || hasEntities) && stage === 'output') ||
                (hasModelCheck && !MODEL_CHECK_STAGES.includes(stage))
              }
            />
          ))}
        </fieldset>
        {(value.stages || []).some(stage => TOOL_STAGES.includes(stage)) && (
          <GuardrailToolFields value={value} set={set} />
        )}
        {checksInput && (
          <fieldset className="space-y-2">
            <legend className={LABEL_CLASS}>
              {t('admin.guardrails.edit.scope', 'Parts of the request')}
            </legend>
            {SCOPES.map(scope => (
              <Check
                key={scope}
                checked={(value.scope || ['userMessage', 'attachments']).includes(scope)}
                onChange={on =>
                  set({ scope: toggle(value.scope || ['userMessage', 'attachments'], scope, on) })
                }
                label={t(`admin.guardrails.scope.${scope}`, scope)}
              />
            ))}
          </fieldset>
        )}
      </Section>

      <Section
        number={3}
        testId="guardrail-section-detect"
        title={t('admin.guardrails.edit.detectSection', 'How to detect')}
      >
        <fieldset className="space-y-2">
          <legend className={LABEL_CLASS}>
            {t('admin.guardrails.edit.builtin', 'Built-in patterns')}
          </legend>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            {BUILTIN_KINDS.map(kind => (
              <div key={kind}>
                <Check
                  checked={builtinPatterns.includes(kind)}
                  onChange={on => setBuiltin(kind, on)}
                  disabled={hasModelCheck}
                  label={t(`admin.guardrails.kind.${kind}`, kind)}
                  hint={BUILTIN_EXAMPLES[kind]}
                />
                <GuardrailBuiltinRule
                  kind={kind}
                  disabled={hasModelCheck}
                  onCopy={copy => setDetectors([...detectors, copy])}
                />
              </div>
            ))}
          </div>
        </fieldset>
        <Check
          checked={hasSecrets}
          onChange={setSecrets}
          disabled={hasModelCheck}
          label={t('admin.guardrails.edit.secrets', 'Keys and passwords of this installation')}
          hint={t(
            'admin.guardrails.edit.secretsHint',
            'API keys of models and providers, stored credentials and the secrets of the platform configuration. Checked on the server only.'
          )}
        />
        {detectors.map((detector, index) =>
          detector.type === 'regex' ? (
            <div
              // eslint-disable-next-line @eslint-react/no-array-index-key -- detectors have no id
              key={index}
              className="grid grid-cols-1 gap-3 rounded-md border border-line p-3 sm:grid-cols-[10rem_1fr_auto]"
            >
              <label className="text-sm text-fg">
                {t('admin.guardrails.edit.label', 'Label')}
                <input
                  className={`${MONO_INPUT_CLASS} mt-1`}
                  value={detector.label || ''}
                  aria-invalid={
                    detector.label && !LABEL_PATTERN.test(detector.label) ? 'true' : undefined
                  }
                  onChange={event => updateDetector(index, { label: event.target.value.trim() })}
                />
              </label>
              <div className="text-sm text-fg">
                <label className="block">
                  {t('admin.guardrails.edit.pattern', 'Regular expression')}
                  <input
                    className={`${MONO_INPUT_CLASS} mt-1`}
                    value={detector.pattern || ''}
                    maxLength={200}
                    onChange={event => updateDetector(index, { pattern: event.target.value })}
                  />
                </label>
                <label className="mt-1 flex items-center gap-2 text-xs text-fg-muted">
                  <input
                    type="checkbox"
                    className={CHECKBOX_CLASS}
                    checked={(detector.flags || '').includes('i')}
                    onChange={event => {
                      // Only "i" is toggled here; a stored "u" stays.
                      const rest = (detector.flags || '').replace('i', '');
                      updateDetector(index, {
                        flags: (event.target.checked ? `i${rest}` : rest) || undefined
                      });
                    }}
                  />
                  {t('admin.guardrails.edit.ignoreCase', 'Ignore upper and lower case')}
                </label>
              </div>
              <button
                type="button"
                className={`${SECONDARY_BUTTON_CLASS} self-end`}
                onClick={() => removeDetector(index)}
                aria-label={t('admin.guardrails.edit.removePattern', 'Remove this pattern')}
              >
                <Icon name="trash" size="sm" />
              </button>
            </div>
          ) : detector.type === 'wordlist' ? (
            <div
              // eslint-disable-next-line @eslint-react/no-array-index-key -- detectors have no id
              key={index}
              className="grid grid-cols-1 gap-3 rounded-md border border-line p-3 sm:grid-cols-[10rem_1fr_auto]"
            >
              <label className="text-sm text-fg">
                {t('admin.guardrails.edit.label', 'Label')}
                <input
                  className={`${MONO_INPUT_CLASS} mt-1`}
                  value={detector.label || ''}
                  onChange={event => updateDetector(index, { label: event.target.value.trim() })}
                />
              </label>
              <div className="text-sm text-fg">
                <label className="block">
                  {t('admin.guardrails.edit.words', 'Words, one per line')}
                  <textarea
                    rows={4}
                    className={`${INPUT_CLASS} mt-1`}
                    value={(detector.words || []).join('\n')}
                    onChange={event =>
                      updateDetector(index, { words: event.target.value.split('\n') })
                    }
                  />
                </label>
                <label className="mt-1 flex items-center gap-2 text-xs text-fg-muted">
                  <input
                    type="checkbox"
                    className={CHECKBOX_CLASS}
                    checked={detector.wholeWord !== false}
                    onChange={event => updateDetector(index, { wholeWord: event.target.checked })}
                  />
                  {t('admin.guardrails.edit.wholeWord', 'Whole words only')}
                </label>
              </div>
              <button
                type="button"
                className={`${SECONDARY_BUTTON_CLASS} self-end`}
                onClick={() => removeDetector(index)}
                aria-label={t('admin.guardrails.edit.removeWords', 'Remove this word list')}
              >
                <Icon name="trash" size="sm" />
              </button>
            </div>
          ) : detector.type === 'webhook' ? (
            <GuardrailWebhookFields
              // eslint-disable-next-line @eslint-react/no-array-index-key -- detectors have no id
              key={index}
              detector={detector}
              onChange={changes => updateDetector(index, changes)}
              onRemove={() => removeDetector(index)}
            />
          ) : detector.type === 'entities' ? (
            <GuardrailEntityFields
              // eslint-disable-next-line @eslint-react/no-array-index-key -- detectors have no id
              key={index}
              detector={detector}
              onChange={changes => updateDetector(index, changes)}
              onRemove={() => removeDetector(index)}
            />
          ) : detector.type === 'modelCheck' ? (
            <GuardrailModelCheckFields
              // eslint-disable-next-line @eslint-react/no-array-index-key -- detectors have no id
              key={index}
              detector={detector}
              models={choices?.models || []}
              action={value.action}
              onChange={changes => updateDetector(index, changes)}
              onRemove={() => removeDetector(index)}
            />
          ) : null
        )}
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            className={SECONDARY_BUTTON_CLASS}
            disabled={hasModelCheck}
            onClick={() =>
              setDetectors([...detectors, { type: 'regex', label: 'custom', pattern: '' }])
            }
          >
            <Icon name="plus" size="sm" />
            {t('admin.guardrails.edit.addPattern', 'Add a pattern')}
          </button>
          <button
            type="button"
            className={SECONDARY_BUTTON_CLASS}
            disabled={hasModelCheck}
            onClick={() =>
              setDetectors([
                ...detectors,
                { type: 'wordlist', label: 'words', words: [], wholeWord: true }
              ])
            }
          >
            <Icon name="plus" size="sm" />
            {t('admin.guardrails.edit.addWords', 'Add a word list')}
          </button>
          <button
            type="button"
            className={SECONDARY_BUTTON_CLASS}
            disabled={!webhookPossible || webhooksFull || hasModelCheck}
            aria-describedby={
              !webhookPossible
                ? `${formId}-webhook-unavailable`
                : webhooksFull
                  ? `${formId}-webhook-full`
                  : undefined
            }
            onClick={() => setDetectors([...detectors, { type: 'webhook', url: '' }])}
          >
            <Icon name="plus" size="sm" />
            {t('admin.guardrails.edit.addWebhook', 'Add a check service')}
          </button>
          <button
            type="button"
            className={SECONDARY_BUTTON_CLASS}
            disabled={!entitiesPossible || hasModelCheck}
            aria-describedby={
              !entitiesPossible && !hasEntities ? `${formId}-entities-unavailable` : undefined
            }
            onClick={() => setDetectors([...detectors, { type: 'entities', model: '' }])}
            data-testid="guardrail-add-entities"
          >
            <Icon name="plus" size="sm" />
            {t('admin.guardrails.edit.addEntities', 'Add an entity model')}
          </button>
          {!hasModelCheck && (
            <button
              type="button"
              className={SECONDARY_BUTTON_CLASS}
              disabled={!modelCheckPossible}
              aria-describedby={!modelCheckPossible ? `${formId}-model-check-alone` : undefined}
              onClick={addModelCheck}
              data-testid="guardrail-add-model-check"
            >
              <Icon name="plus" size="sm" />
              {t('admin.guardrails.edit.addModelCheck', 'Add a model check')}
            </button>
          )}
        </div>
        {(hasModelCheck || !modelCheckPossible) && (
          <p id={`${formId}-model-check-alone`} className={HELP_CLASS}>
            {hasModelCheck
              ? t(
                  'admin.guardrails.edit.modelCheckAlone',
                  'A model check stands alone in its guardrail: put patterns and other detectors in a guardrail of their own.'
                )
              : t(
                  'admin.guardrails.edit.modelCheckNeedsEmpty',
                  'A model check stands alone in its guardrail: untick the patterns above first, or start a new guardrail from the Prompt injection template.'
                )}
          </p>
        )}
        {!entitiesPossible && !hasEntities && (
          <p id={`${formId}-entities-unavailable`} className={HELP_CLASS}>
            {t(
              'admin.guardrails.edit.entitiesUnavailable',
              'An entity model checks messages and tools, not answers.'
            )}
          </p>
        )}
        {webhookPossible && webhooksFull && (
          <p id={`${formId}-webhook-full`} className={HELP_CLASS}>
            {t('admin.guardrails.edit.webhookLimit', {
              count: MAX_WEBHOOKS,
              defaultValue: 'A guardrail asks at most {{count}} check services.'
            })}
          </p>
        )}
        {!webhookPossible && (
          <p id={`${formId}-webhook-unavailable`} className={HELP_CLASS}>
            {t(
              'admin.guardrails.edit.webhookUnavailable',
              'A check service works with Observe, Warn or Block, on messages and tools, not on answers.'
            )}
          </p>
        )}
        {(value.stages || []).includes('output') &&
          detectors.some(detector => detector.type === 'regex') && (
            <p className={HELP_CLASS}>
              {t(
                'admin.guardrails.edit.outputPatternHint',
                'Patterns checked on answers must match at most 256 characters: use bounded repeats such as {1,40} instead of * or +.'
              )}
            </p>
          )}
      </Section>

      <Section
        number={4}
        testId="guardrail-section-action"
        title={t('admin.guardrails.edit.actionSection', 'What to do')}
      >
        <fieldset className="space-y-2">
          <legend className={LABEL_CLASS}>{t('admin.guardrails.edit.action', 'Action')}</legend>
          {ACTIONS.map(action => (
            <Radio
              key={action}
              name={`${formId}-action`}
              value={action}
              current={value.action}
              onChange={next =>
                set(
                  next === 'mask'
                    ? {
                        action: next,
                        stages: maskableStages(value.stages),
                        browser: { ...value.browser, enabled: false }
                      }
                    : hasModelCheck
                      ? {
                          action: next,
                          detectors: modelChecksFor(detectors, next),
                          // An observing check refuses nothing, also when it fails.
                          ...(next === 'observe' ? { onError: 'open' } : {})
                        }
                      : { action: next }
                )
              }
              label={t(`admin.guardrails.action.${action}`, action)}
              hint={
                hasModelCheck && !MODEL_CHECK_ACTIONS.includes(action)
                  ? t(
                      'admin.guardrails.edit.modelCheckMaskHint',
                      'Not with a model check: it judges the whole text and finds no passage to replace.'
                    )
                  : action === 'mask' && hasWebhook
                    ? t(
                        'admin.guardrails.edit.maskWebhookHint',
                        'Not with a check service: it says where it found something, not what to put there.'
                      )
                    : t(`admin.guardrails.actionHint.${action}`, '')
              }
              disabled={
                (action === 'mask' && hasWebhook) ||
                (hasModelCheck && !MODEL_CHECK_ACTIONS.includes(action))
              }
            />
          ))}
        </fieldset>
        {value.action === 'warn' && (
          <fieldset className="space-y-2">
            <legend className={LABEL_CLASS}>
              {t('admin.guardrails.edit.warnChoices', 'What people can do after a warning')}
            </legend>
            {WARN_CHOICES.map(choice => (
              <Check
                key={choice}
                checked={(value.warnChoices || WARN_CHOICES).includes(choice)}
                onChange={on =>
                  set({ warnChoices: toggle(value.warnChoices || WARN_CHOICES, choice, on) })
                }
                label={t(`admin.guardrails.warnChoice.${choice}`, choice)}
              />
            ))}
          </fieldset>
        )}
        {value.action === 'mask' && (
          <fieldset className="space-y-2" data-testid="guardrail-mask-options">
            <legend className={LABEL_CLASS}>
              {t('admin.guardrails.edit.maskOptions', 'Masking')}
            </legend>
            <Check
              checked={value.restore !== false}
              onChange={on => set({ restore: on })}
              label={t(
                'admin.guardrails.edit.restore',
                'Show people the real values in the answer'
              )}
              hint={t(
                'admin.guardrails.edit.restoreHint',
                "The model writes placeholders such as <pii type='email' id='1'/>; iHub puts the values back before people read the answer. Turn off to leave the placeholders."
              )}
            />
            <Check
              checked={value.nonText === 'block'}
              onChange={on => set({ nonText: on ? 'block' : 'pass' })}
              label={t(
                'admin.guardrails.edit.nonTextBlock',
                'Refuse messages with images, audio or files that cannot be masked'
              )}
              hint={t(
                'admin.guardrails.edit.nonTextHint',
                'Text from uploaded documents is masked. Images and audio cannot be: without this, they are sent as they are.'
              )}
            />
          </fieldset>
        )}
        {value.action !== 'observe' && value.action !== 'mask' && !answersOnly && (
          <fieldset className="space-y-2">
            <legend className={LABEL_CLASS}>
              {t('admin.guardrails.edit.override', 'People may send anyway')}
            </legend>
            {['no', 'yes', 'groups'].map(mode => (
              <Radio
                key={mode}
                name={`${formId}-override`}
                value={mode}
                current={overrideMode}
                onChange={setOverrideMode}
                label={t(`admin.guardrails.edit.overrideMode.${mode}`, mode)}
              />
            ))}
            {overrideMode === 'groups' && (
              <>
                <GroupMultiSelect
                  id={`${formId}-override-groups`}
                  label={t('admin.guardrails.edit.overrideGroups', 'Groups that may send anyway')}
                  value={override.groups || []}
                  onChange={groups => set({ override: { ...override, allowed: true, groups } })}

                  availableGroups={Object.entries(choices?.groups || {}).map(([id, group]) => ({
                    id,
                    name: getLocalizedContent(group?.name, i18n.language) || id
                  }))}
                />
                {!override.groups?.length && (
                  <p className="text-xs text-fg-muted">
                    {t(
                      'admin.guardrails.edit.overrideGroupsEmpty',
                      'Pick at least one group. Until then, nobody may send anyway.'
                    )}
                  </p>
                )}
              </>
            )}
            {overrideMode !== 'no' && (
              <Check
                checked={override.reasonRequired === true}
                onChange={reasonRequired => set({ override: { ...override, reasonRequired } })}
                label={t('admin.guardrails.edit.reasonRequired', 'Ask for a reason')}
                hint={t(
                  'admin.guardrails.edit.reasonHint',
                  'The reason is stored with the message in the chat.'
                )}
              />
            )}
          </fieldset>
        )}
        <fieldset className="space-y-2">
          <legend className={LABEL_CLASS}>
            {t('admin.guardrails.edit.onError', 'If the check fails or runs out of time')}
          </legend>
          <Radio
            name={`${formId}-onerror`}
            value="open"
            current={onError}
            onChange={next => set({ onError: next })}
            label={t('admin.guardrails.edit.onErrorOpen', 'Let the message through')}
          />
          <Radio
            name={`${formId}-onerror`}
            value="closed"
            current={onError}
            onChange={next => set({ onError: next })}
            label={t('admin.guardrails.edit.onErrorClosed', 'Refuse the message')}
            disabled={hasModelCheck && value.action === 'observe'}
            hint={
              hasModelCheck && value.action === 'observe'
                ? t(
                    'admin.guardrails.edit.onErrorModelCheck',
                    'A model check that observes refuses nothing, also when it fails.'
                  )
                : undefined
            }
          />
        </fieldset>
        {(value.stages || []).includes('output') && (
          <fieldset className="space-y-2" data-testid="guardrail-non-text-answers">
            <legend className={LABEL_CLASS}>
              {t('admin.guardrails.edit.nonTextAnswers', 'Images in answers')}
            </legend>
            <p className="text-sm text-fg-muted">
              {t(
                'admin.guardrails.edit.nonTextAnswersHint',
                'A guardrail reads the text of an answer. It cannot read images a model creates.'
              )}
            </p>
            {['pass', 'record', 'block'].map(policy => (
              <Radio
                key={policy}
                name={`${formId}-non-text-answers`}
                value={policy}
                current={value.nonTextAnswers || 'pass'}
                onChange={next => set({ nonTextAnswers: next })}
                label={t(`admin.guardrails.edit.nonTextAnswers_${policy}`, policy)}
              />
            ))}
          </fieldset>
        )}
        {value.action !== 'mask' && (
          <fieldset className="space-y-2">
            <legend className={LABEL_CLASS}>
              {t(
                'admin.guardrails.edit.unattended',
                'Where nobody can answer a warning (workflows, scheduled tasks, the API)'
              )}
            </legend>
            <Radio
              name={`${formId}-unattended`}
              value="observe"
              current={value.unattended || 'observe'}
              onChange={next => set({ unattended: next })}
              label={t('admin.guardrails.edit.unattendedObserve', 'Only record it')}
            />
            <Radio
              name={`${formId}-unattended`}
              value="block"
              current={value.unattended || 'observe'}
              onChange={next => set({ unattended: next })}
              label={t('admin.guardrails.edit.unattendedBlock', 'Block the call')}
            />
          </fieldset>
        )}
      </Section>

      <Section
        number={5}
        testId="guardrail-section-applies"
        title={t('admin.guardrails.edit.appliesSection', 'Where it applies')}
        description={t(
          'admin.guardrails.edit.appliesHelp',
          'Everywhere, or only for some models, apps or groups. A model call is checked when any of them matches.'
        )}
      >
        <Check
          checked={appliesTo.platform === true}
          onChange={platform => setApplies({ platform })}
          label={t('admin.guardrails.edit.platform', 'Everywhere on the platform')}
        />
        {appliesTo.platform !== true && (
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
            <fieldset>
              <legend className={LABEL_CLASS}>{t('admin.guardrails.edit.models', 'Models')}</legend>
              <div className="max-h-48 space-y-1 overflow-y-auto rounded-md border border-line p-2">
                {(choices?.models || []).map(model => (
                  <Check
                    key={model.id}
                    checked={(appliesTo.models || []).includes(model.id)}
                    onChange={on => setApplies({ models: toggle(appliesTo.models, model.id, on) })}
                    label={getLocalizedContent(model.name, i18n.language) || model.id}
                  />
                ))}
              </div>
            </fieldset>
            <fieldset>
              <legend className={LABEL_CLASS}>{t('admin.guardrails.edit.apps', 'Apps')}</legend>
              <div className="max-h-48 space-y-1 overflow-y-auto rounded-md border border-line p-2">
                {(choices?.apps || []).map(app => (
                  <Check
                    key={app.id}
                    checked={(appliesTo.apps || []).includes(app.id)}
                    onChange={on => setApplies({ apps: toggle(appliesTo.apps, app.id, on) })}
                    label={getLocalizedContent(app.name, i18n.language) || app.id}
                  />
                ))}
              </div>
            </fieldset>
            <div className="lg:col-span-2">
              <GroupMultiSelect
                id={`${formId}-groups`}
                label={t('admin.guardrails.edit.groups', 'Groups')}
                value={appliesTo.groups || []}
                onChange={groups => setApplies({ groups })}
                availableGroups={Object.entries(choices?.groups || {}).map(([id, group]) => ({
                  id,
                  name: getLocalizedContent(group?.name, i18n.language) || id
                }))}
              />
            </div>
          </div>
        )}
      </Section>

      <Section
        number={6}
        testId="guardrail-section-browser"
        title={t('admin.guardrails.edit.browserSection', 'Check in the browser')}
        description={t(
          'admin.guardrails.edit.browserHelp',
          'Checks the message while it is typed, before anything is sent, and offers to mask what it found. The check on the server runs anyway.'
        )}
      >
        {/* Off stays selectable: a guardrail whose check became impossible must be able to turn it off. */}
        <fieldset className="space-y-2">
          <legend className="sr-only">
            {t('admin.guardrails.edit.browserSection', 'Check in the browser')}
          </legend>
          <Radio
            name={`${formId}-browser`}
            value="off"
            current={browserMode}
            onChange={setBrowserMode}
            label={t('admin.guardrails.edit.browserOff', 'Off')}
          />
          <Radio
            name={`${formId}-browser`}
            value="test"
            current={browserMode}
            onChange={setBrowserMode}
            disabled={!browserPossible}
            label={t('admin.guardrails.edit.browserTest', 'Test mode')}
            hint={t(
              'admin.guardrails.edit.browserTestHint',
              'Nobody is warned. Usage Reports → Safety counts what it would have warned about.'
            )}
          />
          <Radio
            name={`${formId}-browser`}
            value="active"
            current={browserMode}
            onChange={setBrowserMode}
            disabled={!browserPossible}
            label={t('admin.guardrails.edit.browserActive', 'Active')}
            hint={t(
              'admin.guardrails.edit.browserActiveHint',
              'People see what it found under the message field and are asked before they send it.'
            )}
          />
        </fieldset>
        {!browserPossible ? (
          <p className="text-sm text-fg-muted" data-testid="guardrail-browser-unavailable">
            {t(
              'admin.guardrails.edit.browserUnavailable',
              'Only for a guardrail that checks messages with patterns, word lists or an entity model. Secrets of this installation are never sent to a browser.'
            )}
          </p>
        ) : (
          browserMode !== 'off' && (
            <>
              <GuardrailBrowserModel
                on={value.browser?.model === true}
                required={browserNeedsModel}
                featureOn={browserModelOn}
                serverChecksNames={hasEntities}
                onChange={model => set({ browser: { ...value.browser, model } })}
              />
              {!browserNeedsModel && (
                <p
                  className="rounded-md border border-warning bg-warning-subtle px-3 py-2 text-sm text-fg"
                  data-testid="guardrail-browser-exposed"
                >
                  {t(
                    'admin.guardrails.edit.browserExposed',
                    'The word lists and patterns of this guardrail are sent to the browsers of the people it applies to, where they can read them.'
                  )}
                </p>
              )}
            </>
          )
        )}
      </Section>

      <Section
        number={7}
        testId="guardrail-section-try"
        title={t('admin.guardrails.edit.trySection', 'Try it')}
        description={t(
          'admin.guardrails.edit.tryHelp',
          'Check a sample with the settings above, saved or not, before people see what the guardrail does.'
        )}
      >
        <GuardrailTryIt guardrail={value} />
      </Section>
    </div>
  );
}
