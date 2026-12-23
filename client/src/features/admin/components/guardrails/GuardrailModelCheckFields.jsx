// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import Icon from '../../../../shared/components/Icon';
import {
  MAX_MODEL_CHECK_CATEGORIES,
  MAX_MODEL_CHECK_POLICY,
  MODEL_CHECK_CATEGORY,
  MODEL_CHECK_LIMITS,
  MODEL_CHECK_TEMPLATES,
  modelCheckTemplate
} from '../../../../../../shared/guardrails/modelCheckTemplates.js';
import { MODEL_CHECK_TIMINGS } from '../../../../../../shared/guardrails/kinds.js';
import { getLocalizedContent } from '../../../../utils/localizeContent';
import {
  CHECKBOX_CLASS,
  HELP_CLASS,
  INPUT_CLASS,
  LABEL_CLASS,
  RADIO_CLASS,
  SECONDARY_BUTTON_CLASS
} from '../formStyles';

/** Providers that cannot answer in JSON: never a checking model. */
const NO_JSON_PROVIDERS = new Set(['iassistant-conversation']);

/**
 * Whether a model can check: a chat model that is switched on and can answer
 * in JSON. The server checks the same when the guardrail is saved.
 *
 * @param {Object} model - As the admin models list gives it
 * @returns {boolean}
 */
export function canCheck(model) {
  return (
    Boolean(model) &&
    model.enabled !== false &&
    (model.modelType || 'chat') === 'chat' &&
    model.supportsStructuredOutput !== false &&
    !model.supportsImageGeneration &&
    !NO_JSON_PROVIDERS.has(model.provider)
  );
}

/** The categories as the admin typed them: split at commas and spaces, de-duplicated. */
export function parseCategories(text) {
  return [
    ...new Set(
      String(text || '')
        .split(/[\s,]+/u)
        .map(item => item.trim())
        .filter(Boolean)
    )
  ];
}

const numberOrUndefined = (raw, parse = Number.parseFloat) => {
  const value = parse(raw, 10);
  return Number.isFinite(value) ? value : undefined;
};

/**
 * A model check of a guardrail (#4435): which model checks, against which
 * rule in plain words, which categories it may name, and how sure it has to
 * be. A check that blocks also says when (`timing`): show the answer and
 * withdraw it on a flag, or hold it until the check allows it.
 *
 * @param {Object} props
 * @param {Object} props.detector - `{ type: 'modelCheck', model, template?, policy, categories, … }`
 * @param {Object[]} props.models - The admin models list
 * @param {string} [props.action] - The guardrail's action
 * @param {(changes: Object) => void} props.onChange
 * @param {() => void} props.onRemove
 */
export default function GuardrailModelCheckFields({
  detector,
  models,
  action = 'observe',
  onChange,
  onRemove
}) {
  const { t, i18n } = useTranslation();
  const id = useId();
  const usable = (models || []).filter(canCheck);
  const chosen = (models || []).find(model => model.id === detector.model) || null;
  const unusable = Boolean(detector.model) && models?.length > 0 && !canCheck(chosen);
  const categories = detector.categories || [];
  // What the admin types, so "injection, " keeps its comma while typing; a
  // template that sets other categories shows those.
  const [categoriesText, setCategoriesText] = useState(categories.join(', '));
  const shownCategories =
    parseCategories(categoriesText).join(',') === categories.join(',')
      ? categoriesText
      : categories.join(', ');
  const badCategories = categories.filter(category => !MODEL_CHECK_CATEGORY.test(category));
  const pickTemplate = templateId => {
    const template = modelCheckTemplate(templateId);
    if (!template) {
      onChange({ template: undefined });
      return;
    }
    onChange({
      template: template.id,
      policy: template.policy,
      categories: [...template.categories]
    });
  };

  return (
    <div
      className="space-y-3 rounded-md border border-line p-3"
      data-testid="guardrail-model-check-detector"
    >
      <div className="flex items-start justify-between gap-3">
        <div>
          <p className={LABEL_CLASS}>{t('admin.guardrails.modelCheck.title', 'Model check')}</p>
          <p className={HELP_CLASS}>
            {t(
              'admin.guardrails.modelCheck.help',
              'A second model reads each message, answer or tool result against a rule you write and says whether it breaks it. Messages are checked while the answer is written, so people barely wait.'
            )}
          </p>
        </div>
        <button
          type="button"
          className={SECONDARY_BUTTON_CLASS}
          onClick={onRemove}
          aria-label={t('admin.guardrails.modelCheck.remove', 'Remove the model check')}
        >
          <Icon name="trash" size="sm" />
        </button>
      </div>

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <div>
          <label htmlFor={`${id}-model`} className={LABEL_CLASS}>
            {t('admin.guardrails.modelCheck.model', 'Checking model')}
          </label>
          <select
            id={`${id}-model`}
            className={INPUT_CLASS}
            value={detector.model || ''}
            required
            aria-invalid={unusable ? 'true' : undefined}
            aria-describedby={`${id}-model-help`}
            onChange={event => onChange({ model: event.target.value })}
            data-testid="guardrail-model-check-model"
          >
            <option value="">{t('admin.guardrails.modelCheck.pickModel', 'Pick a model')}</option>
            {usable.map(model => (
              <option key={model.id} value={model.id}>
                {getLocalizedContent(model.name, i18n.language) || model.id}
              </option>
            ))}
            {unusable && <option value={detector.model}>{detector.model}</option>}
          </select>
          <p id={`${id}-model-help`} className={unusable ? 'mt-1 text-xs text-danger' : HELP_CLASS}>
            {unusable
              ? t(
                  'admin.guardrails.modelCheck.modelUnusable',
                  'This model is switched off or cannot answer in JSON. Pick another.'
                )
              : t(
                  'admin.guardrails.modelCheck.modelHelp',
                  'A small, fast model is enough. The text goes to this model: for confidential content, pick one that runs in your network.'
                )}
          </p>
        </div>
        <div>
          <label htmlFor={`${id}-template`} className={LABEL_CLASS}>
            {t('admin.guardrails.modelCheck.template', 'Start from')}
          </label>
          <select
            id={`${id}-template`}
            className={INPUT_CLASS}
            value={detector.template || ''}
            aria-describedby={`${id}-template-help`}
            onChange={event => pickTemplate(event.target.value)}
          >
            <option value="">{t('admin.guardrails.modelCheck.ownRule', 'My own rule')}</option>
            {MODEL_CHECK_TEMPLATES.map(template => (
              <option key={template.id} value={template.id}>
                {t(`admin.guardrails.modelCheck.templateName.${template.id}`, template.id)}
              </option>
            ))}
          </select>
          <p id={`${id}-template-help`} className={HELP_CLASS}>
            {t(
              'admin.guardrails.modelCheck.templateHelp',
              'Fills in the rule and the categories. You can change both.'
            )}
          </p>
        </div>
      </div>

      <div>
        <label htmlFor={`${id}-policy`} className={LABEL_CLASS}>
          {t('admin.guardrails.modelCheck.policy', 'Rule')}
        </label>
        <textarea
          id={`${id}-policy`}
          rows={5}
          className={INPUT_CLASS}
          value={detector.policy || ''}
          maxLength={MAX_MODEL_CHECK_POLICY}
          required
          aria-describedby={`${id}-policy-help`}
          onChange={event => onChange({ policy: event.target.value })}
          data-testid="guardrail-model-check-policy"
        />
        <p id={`${id}-policy-help`} className={HELP_CLASS}>
          {t(
            'admin.guardrails.modelCheck.policyHelp',
            'Say in plain words what to flag and what is allowed. Write it in English: small models follow English rules best, whatever language the text is in.'
          )}
        </p>
      </div>

      <div>
        <label htmlFor={`${id}-categories`} className={LABEL_CLASS}>
          {t('admin.guardrails.modelCheck.categories', 'Categories')}
        </label>
        <input
          id={`${id}-categories`}
          className={INPUT_CLASS}
          value={shownCategories}
          aria-invalid={badCategories.length ? 'true' : undefined}
          aria-describedby={`${id}-categories-help`}
          onChange={event => {
            setCategoriesText(event.target.value);
            onChange({ categories: parseCategories(event.target.value) });
          }}
        />
        <p
          id={`${id}-categories-help`}
          className={badCategories.length ? 'mt-1 text-xs text-danger' : HELP_CLASS}
        >
          {badCategories.length
            ? t(
                'admin.guardrails.modelCheck.categoriesInvalid',
                'Use lower-case letters, digits and _, starting with a letter.'
              )
            : t('admin.guardrails.modelCheck.categoriesHelp', {
                count: MAX_MODEL_CHECK_CATEGORIES,
                defaultValue:
                  'Separated by commas, at most {{count}}. The model names the ones a text breaks; the Safety tab counts them.'
              })}
        </p>
      </div>

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <div>
          <label htmlFor={`${id}-confidence`} className={LABEL_CLASS}>
            {t('admin.guardrails.modelCheck.minConfidence', 'Minimum confidence')}
          </label>
          <input
            id={`${id}-confidence`}
            type="number"
            className={INPUT_CLASS}
            min={MODEL_CHECK_LIMITS.minConfidence.min}
            max={MODEL_CHECK_LIMITS.minConfidence.max}
            step={0.05}
            placeholder={String(MODEL_CHECK_LIMITS.minConfidence.default)}
            value={detector.minConfidence ?? ''}
            aria-describedby={`${id}-confidence-help`}
            onChange={event => onChange({ minConfidence: numberOrUndefined(event.target.value) })}
          />
          <p id={`${id}-confidence-help`} className={HELP_CLASS}>
            {t(
              'admin.guardrails.modelCheck.minConfidenceHelp',
              'A flag the model is less sure of counts as allowed. 0.7 when empty.'
            )}
          </p>
        </div>
        <div>
          <label htmlFor={`${id}-sample`} className={LABEL_CLASS}>
            {t('admin.guardrails.modelCheck.sampleRate', 'Share of chats checked (%)')}
          </label>
          <input
            id={`${id}-sample`}
            type="number"
            className={INPUT_CLASS}
            min={1}
            max={100}
            step={1}
            placeholder="100"
            value={
              Number.isFinite(detector.sampleRate) ? Math.round(detector.sampleRate * 100) : ''
            }
            disabled={action !== 'observe'}
            aria-describedby={`${id}-sample-help`}
            onChange={event => {
              const percent = numberOrUndefined(event.target.value, Number.parseInt);
              onChange({
                sampleRate:
                  percent === undefined || percent >= 100 ? undefined : Math.max(percent, 1) / 100
              });
            }}
          />
          <p id={`${id}-sample-help`} className={HELP_CLASS}>
            {action === 'observe'
              ? t(
                  'admin.guardrails.modelCheck.sampleRateHelp',
                  'Check only some chats, to try a model on real traffic at a lower cost. A chat is checked fully or not at all.'
                )
              : t(
                  'admin.guardrails.modelCheck.sampleRateActing',
                  'A check that warns or blocks checks every chat: otherwise the others would pass unchecked.'
                )}
          </p>
        </div>
        <div>
          <label htmlFor={`${id}-timeout`} className={LABEL_CLASS}>
            {t('admin.guardrails.modelCheck.timeout', 'Wait at most (ms)')}
          </label>
          <input
            id={`${id}-timeout`}
            type="number"
            className={INPUT_CLASS}
            min={MODEL_CHECK_LIMITS.timeoutMs.min}
            max={MODEL_CHECK_LIMITS.timeoutMs.max}
            step={500}
            placeholder={String(MODEL_CHECK_LIMITS.timeoutMs.default)}
            value={Number.isInteger(detector.timeoutMs) ? detector.timeoutMs : ''}
            aria-describedby={`${id}-timeout-help`}
            onChange={event =>
              onChange({ timeoutMs: numberOrUndefined(event.target.value, Number.parseInt) })
            }
          />
          <p id={`${id}-timeout-help`} className={HELP_CLASS}>
            {t(
              'admin.guardrails.modelCheck.timeoutHelp',
              'Between 500 and 30,000 ms; 4,000 when empty. A tool result waits for the check; a late answer counts as a failed check.'
            )}
          </p>
        </div>
      </div>

      {action === 'block' && (
        <fieldset className="space-y-2" data-testid="guardrail-model-check-timing">
          <legend className={LABEL_CLASS}>
            {t('admin.guardrails.modelCheck.timing', 'When it blocks')}
          </legend>
          {MODEL_CHECK_TIMINGS.map(timing => (
            <label key={timing} className="flex items-start gap-2 text-sm text-fg">
              <input
                type="radio"
                name={`${id}-timing`}
                value={timing}
                className={`${RADIO_CLASS} mt-0.5`}
                checked={(detector.timing || 'interrupt') === timing}
                onChange={() => onChange({ timing })}
              />
              <span>
                {t(`admin.guardrails.modelCheck.timingLabel.${timing}`, timing)}
                <span className={`block ${HELP_CLASS}`}>
                  {t(`admin.guardrails.modelCheck.timingHint.${timing}`, '')}
                </span>
              </span>
            </label>
          ))}
          <p className={HELP_CLASS}>
            {t(
              'admin.guardrails.modelCheck.timingAlwaysHold',
              'Where shown text cannot be taken back (the API, voice mode, scheduled tasks), the answer always waits.'
            )}
          </p>
        </fieldset>
      )}

      <label className="flex items-start gap-2 text-sm text-fg">
        <input
          type="checkbox"
          className={`${CHECKBOX_CLASS} mt-0.5`}
          checked={detector.includeAppContext !== false}
          onChange={event =>
            onChange({ includeAppContext: event.target.checked ? undefined : false })
          }
        />
        <span>
          {t('admin.guardrails.modelCheck.appContext', "Tell the model the app's purpose")}
          <span className={`block ${HELP_CLASS}`}>
            {t(
              'admin.guardrails.modelCheck.appContextHelp',
              "The app's name and description go with the rule, so a rule such as off-topic knows what is on topic."
            )}
          </span>
        </span>
      </label>
    </div>
  );
}
