// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useEffect, useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import {
  entityModelKinds,
  fetchEntityModels,
  isEntityModelReady
} from '../../../../api/entityModelsAdminApi';
import { DEFAULT_BROWSER_ENTITY_KINDS } from '../../../../../../shared/guardrails/kinds.js';
import { MAX_BROWSER_MODEL_BYTES } from '../../../../../../shared/guardrails/entityModels.js';
import { getLocalizedContent } from '../../../../utils/localizeContent';
import { CHECKBOX_CLASS, HELP_CLASS } from '../formStyles';

/**
 * Whether browsers may get a model, as far as the list says. The server
 * decides (`browserModel.js`): it also compares the files with the catalogue.
 */
function isForBrowsers(model) {
  return (
    model.provider === 'onnx' &&
    model.entities?.browser === true &&
    isEntityModelReady(model) &&
    (model.entityFiles?.bytes ?? 0) <= MAX_BROWSER_MODEL_BYTES &&
    entityModelKinds(model).some(kind => DEFAULT_BROWSER_ENTITY_KINDS.includes(kind))
  );
}

/**
 * Whether the check in the browser also uses the entity model that runs there
 * (`browser.model`, #4437), and what is missing for it: the feature, or a
 * model offered to browsers.
 *
 * @param {Object} props
 * @param {boolean} props.on
 * @param {boolean} props.required - The guardrail has nothing else the browser can check
 * @param {boolean} props.featureOn - The feature `guardrailBrowserModel`
 * @param {boolean} props.serverChecksNames - The guardrail has an entity model on the server
 * @param {(on: boolean) => void} props.onChange
 */
export default function GuardrailBrowserModel({
  on,
  required,
  featureOn,
  serverChecksNames,
  onChange
}) {
  const { t, i18n } = useTranslation();
  const id = useId();
  // null while loading.
  const [models, setModels] = useState(null);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (!featureOn) return undefined;
    let cancelled = false;
    fetchEntityModels()
      .then(items => {
        if (!cancelled) setModels(items);
      })
      .catch(() => {
        if (!cancelled) setFailed(true);
      });
    return () => {
      cancelled = true;
    };
  }, [featureOn, attempt]);

  // The server picks the same one: the first by id (`browserModel.js`).
  const model =
    (models || []).filter(isForBrowsers).sort((a, b) => a.id.localeCompare(b.id))[0] || null;

  let state = null;
  if (!featureOn) {
    state = (
      <>
        {t(
          'admin.guardrails.edit.browserModelFeatureOff',
          'Has no effect yet: the feature "Find names in the browser" is off.'
        )}{' '}
        <Link to="/admin/features" className="text-link hover:underline">
          {t('admin.guardrails.edit.browserModelFeatures', 'Open Features')}
        </Link>
      </>
    );
  } else if (failed) {
    state = (
      <>
        {t(
          'admin.guardrails.edit.browserModelLoadError',
          'Could not check which model browsers use.'
        )}{' '}
        <button
          type="button"
          className="text-link hover:underline"
          onClick={() => {
            setFailed(false);
            setAttempt(count => count + 1);
          }}
        >
          {t('common.retry', 'Retry')}
        </button>
      </>
    );
  } else if (models && !model) {
    state = (
      <>
        {t(
          'admin.guardrails.edit.browserModelMissing',
          'Has no effect yet: no installed entity model is offered to browsers.'
        )}{' '}
        <Link to="/admin/models?type=entities" className="text-link hover:underline">
          {t('admin.guardrails.entityModels.manage', 'Manage entity models')}
        </Link>
      </>
    );
  } else if (model) {
    state = t('admin.guardrails.edit.browserModelUses', 'Browsers use {{name}}.', {
      name: getLocalizedContent(model.name, i18n.language) || model.id,
      interpolation: { escapeValue: false }
    });
  }

  return (
    <div data-testid="guardrail-browser-model">
      <label className="flex items-start gap-2 text-sm text-fg">
        <input
          type="checkbox"
          className={`${CHECKBOX_CLASS} mt-0.5`}
          checked={on}
          // Without patterns there is nothing else to check with.
          disabled={required && on}
          aria-describedby={`${id}-help`}
          onChange={event => onChange(event.target.checked)}
        />
        {t('admin.guardrails.edit.browserModel', 'Also find names and addresses in the browser')}
      </label>
      <div id={`${id}-help`} className={`${HELP_CLASS} space-y-1`}>
        <p>
          {t(
            'admin.guardrails.edit.browserModelHelp',
            'A small model runs in the background of the page. It loads when a person starts to write; weak devices skip it and use only the patterns.'
          )}
        </p>
        {on && state && <p data-testid="guardrail-browser-model-state">{state}</p>}
        {on && !serverChecksNames && (
          <p data-testid="guardrail-browser-model-only">
            {t(
              'admin.guardrails.edit.browserModelOnly',
              'Names are then checked only in browsers, where people can get around it. Add an entity model under "How to detect" to check them on the server too.'
            )}
          </p>
        )}
      </div>
    </div>
  );
}
