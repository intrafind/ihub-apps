// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useEffect, useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import Icon from '../../../../shared/components/Icon';
import { ENTITY_KINDS } from '../../../../../../shared/guardrails/kinds.js';
import {
  entityModelKinds,
  fetchEntityModels,
  isEntityModelReady
} from '../../../../api/entityModelsAdminApi';
import { getLocalizedContent } from '../../../../utils/localizeContent';
import {
  CHECKBOX_CLASS,
  HELP_CLASS,
  INPUT_CLASS,
  LABEL_CLASS,
  SECONDARY_BUTTON_CLASS
} from '../formStyles';

/** The bounds of an entity model's time per text, as the server checks them (ms). */
export const ENTITY_TIMEOUT = Object.freeze({ default: 5000, min: 200, max: 30000 });

/**
 * An entity model of a guardrail (#4434 slice 4): which installed model
 * reads the text, which kinds count, and how sure it has to be.
 *
 * @param {Object} props
 * @param {Object} props.detector - `{ type: 'entities', model, kinds?, minScore?, timeoutMs? }`
 * @param {(changes: Object) => void} props.onChange
 * @param {() => void} props.onRemove
 */
export default function GuardrailEntityFields({ detector, onChange, onRemove }) {
  const { t, i18n } = useTranslation();
  const id = useId();
  // null while loading, and when the list could not be loaded.
  const [models, setModels] = useState(null);
  // A list that could not be loaded says nothing about the chosen model.
  const [loadFailed, setLoadFailed] = useState(false);

  useEffect(() => {
    let cancelled = false;
    fetchEntityModels()
      .then(items => {
        if (!cancelled) setModels(items);
      })
      .catch(() => {
        if (!cancelled) setLoadFailed(true);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const installed = (models || []).filter(isEntityModelReady);
  const chosen = (models || []).find(model => model.id === detector.model) || null;
  const missing = models !== null && detector.model && !isEntityModelReady(chosen);
  const chosenKinds = entityModelKinds(chosen);
  // Without the list, the chosen model stays selectable as it is.
  const unknown = models === null && Boolean(detector.model);
  const kinds = Array.isArray(detector.kinds) ? detector.kinds : [];
  const offered = chosenKinds.length
    ? ENTITY_KINDS.filter(kind => chosenKinds.includes(kind))
    : ENTITY_KINDS;

  // No kinds set means every kind the model finds.
  const effective = kinds.length ? kinds : offered;
  const setKind = (kind, on) => {
    const next = on
      ? offered.filter(each => each === kind || effective.includes(each))
      : effective.filter(each => each !== kind);
    onChange({ kinds: next.length === offered.length ? undefined : next });
  };
  // Kinds the next model does not find would make the guardrail pass every text.
  const changeModel = id => {
    const nextKinds = entityModelKinds((models || []).find(model => model.id === id) || null);
    const kept = nextKinds.length ? kinds.filter(kind => nextKinds.includes(kind)) : kinds;
    const full = nextKinds.length > 0 && kept.length === nextKinds.length;
    onChange({ model: id, kinds: kept.length === 0 || full ? undefined : kept });
  };

  return (
    <div
      className="space-y-3 rounded-md border border-line p-3"
      data-testid="guardrail-entity-detector"
    >
      <div className="flex items-start justify-between gap-3">
        <div>
          <p className={LABEL_CLASS}>{t('admin.guardrails.edit.entities', 'Entity model')}</p>
          <p className={HELP_CLASS}>
            {t(
              'admin.guardrails.edit.entitiesHelp',
              'A model on this server finds names, addresses, organisations and dates of birth that no pattern describes. It reads each text in about 0.1 to 1 second.'
            )}
          </p>
        </div>
        <button
          type="button"
          className={SECONDARY_BUTTON_CLASS}
          onClick={onRemove}
          aria-label={t('admin.guardrails.edit.removeEntities', 'Remove the entity model')}
        >
          <Icon name="trash" size="sm" />
        </button>
      </div>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <div>
          <label htmlFor={`${id}-model`} className={LABEL_CLASS}>
            {t('admin.guardrails.edit.entitiesModel', 'Model')}
          </label>
          <select
            id={`${id}-model`}
            className={INPUT_CLASS}
            value={detector.model || ''}
            required
            aria-invalid={missing ? 'true' : undefined}
            aria-describedby={`${id}-model-help`}
            onChange={event => changeModel(event.target.value)}
          >
            <option value="">{t('admin.guardrails.edit.entitiesChoose', 'Choose a model')}</option>
            {installed.map(model => (
              <option key={model.id} value={model.id}>
                {getLocalizedContent(model.name, i18n.language) || model.id}
              </option>
            ))}
            {(missing || unknown) && <option value={detector.model}>{detector.model}</option>}
          </select>
          <p id={`${id}-model-help`} className={missing ? 'mt-1 text-xs text-danger' : HELP_CLASS}>
            {loadFailed
              ? t(
                  'admin.guardrails.edit.entitiesLoadFailed',
                  'The installed models could not be loaded.'
                )
              : missing
                ? t(
                    'admin.guardrails.edit.entitiesMissing',
                    'This model is not ready: it is switched off, or its files are not there. Until it is ready, the guardrail fails as set under "If the check fails or runs out of time".'
                  )
                : t(
                    'admin.guardrails.edit.entitiesModelHelp',
                    'Entity models on the Models page that are ready.'
                  )}{' '}
            <Link to="/admin/models?type=entities" className="text-link hover:underline">
              {t('admin.guardrails.entityModels.manage', 'Manage entity models')}
            </Link>
          </p>
        </div>
        <div>
          <label htmlFor={`${id}-timeout`} className={LABEL_CLASS}>
            {t('admin.guardrails.edit.entitiesTimeout', 'Wait at most (ms)')}
          </label>
          <input
            id={`${id}-timeout`}
            type="number"
            className={INPUT_CLASS}
            min={ENTITY_TIMEOUT.min}
            max={ENTITY_TIMEOUT.max}
            step={100}
            placeholder={String(ENTITY_TIMEOUT.default)}
            value={Number.isInteger(detector.timeoutMs) ? detector.timeoutMs : ''}
            aria-describedby={`${id}-timeout-help`}
            onChange={event => {
              const next = Number.parseInt(event.target.value, 10);
              onChange({ timeoutMs: Number.isInteger(next) ? next : undefined });
            }}
          />
          <p id={`${id}-timeout-help`} className={HELP_CLASS}>
            {t(
              'admin.guardrails.edit.entitiesTimeoutHelp',
              'For each 20,000 characters: between 200 and 30,000 ms; 5,000 when empty. A late answer counts as a failed check.'
            )}
          </p>
        </div>
      </div>
      <fieldset>
        <legend className={LABEL_CLASS}>{t('admin.guardrails.edit.entitiesKinds', 'Find')}</legend>
        <div className="mt-1 flex flex-wrap gap-x-4 gap-y-1">
          {offered.map(kind => (
            <label key={kind} className="flex items-center gap-2 text-sm text-fg">
              <input
                type="checkbox"
                className={CHECKBOX_CLASS}
                checked={effective.includes(kind)}
                // At least one kind stays ticked.
                disabled={effective.length === 1 && effective.includes(kind)}
                onChange={event => setKind(kind, event.target.checked)}
              />
              {t(`guardrails.kindNames.${kind}`, kind)}
            </label>
          ))}
        </div>
      </fieldset>
      <div className="max-w-xs">
        <label htmlFor={`${id}-score`} className={LABEL_CLASS}>
          {t('admin.guardrails.edit.entitiesMinScore', 'Minimum confidence')}
        </label>
        <input
          id={`${id}-score`}
          type="number"
          className={INPUT_CLASS}
          min={0}
          max={1}
          step={0.05}
          placeholder="0.5"
          value={typeof detector.minScore === 'number' ? detector.minScore : ''}
          aria-describedby={`${id}-score-help`}
          onChange={event => {
            const next = Number.parseFloat(event.target.value);
            onChange({ minScore: Number.isFinite(next) ? next : undefined });
          }}
        />
        <p id={`${id}-score-help`} className={HELP_CLASS}>
          {t(
            'admin.guardrails.edit.entitiesMinScoreHelp',
            "From 0 to 1. Higher finds less, with fewer mistakes. Empty uses the model's own minimum. The evaluation shows the effect of each value."
          )}
        </p>
      </div>
    </div>
  );
}
