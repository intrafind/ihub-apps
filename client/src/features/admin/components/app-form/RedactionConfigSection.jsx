// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps
import { useTranslation } from 'react-i18next';
import { CHECKBOX_CLASS, HELP_CLASS, INPUT_CLASS, LABEL_CLASS } from '../formStyles';
import { getLocalizedContent } from '../../../../utils/localizeContent';
import {
  canSearchWith,
  runsOutsideOrganisation
} from '../../../../../../shared/redaction/modelHosting.js';

/** The engines an admin picks here; the AI search needs a model, picked below it. */
const ENGINES = ['patterns', 'entities', 'llm'];
const OUTPUTS = ['blackOut', 'labels'];

/** Defaults of `redactionConfigSchema` (server/validators/appConfigSchema.js). */
const DEFAULTS = {
  engines: ['patterns', 'entities'],
  outputs: ['blackOut', 'labels'],
  maxFileSizeMB: 50,
  maxPages: 200,
  pdfDpi: 150,
  retentionHours: 24
};

/**
 * Redaction card, only for apps of type `redaction` (#4436): which engines
 * look for personal data, what the user may replace it with, and the limits.
 */
function RedactionConfigSection({ app, onChange, availableModels = [], t }) {
  const config = app.redactionConfig || {};
  const engines = config.engines || DEFAULTS.engines;
  const { i18n } = useTranslation();
  const language = String(i18n?.language || 'en').split('-')[0];
  // Only models the AI search can run: chat models that answer in a fixed JSON form.
  const chatModels = availableModels.filter(canSearchWith);
  const searchModel = availableModels.find(model => model.id === config.llmModel) || null;
  const outputs = config.outputs || DEFAULTS.outputs;
  const set = change => onChange('redactionConfig', { ...config, ...change });
  const toggle = (list, value, checked) =>
    checked ? [...new Set([...list, value])] : list.filter(entry => entry !== value);

  const number = (key, min, max) => (
    <div>
      <label htmlFor={`app-redaction-${key}`} className={LABEL_CLASS}>
        {t(`admin.apps.edit.redaction.${key}`)}
      </label>
      <input
        id={`app-redaction-${key}`}
        type="number"
        min={min}
        max={max}
        value={config[key] ?? DEFAULTS[key]}
        onChange={event => {
          const value = Number(event.target.value);
          if (Number.isFinite(value)) set({ [key]: value });
        }}
        className={`${INPUT_CLASS} max-w-[10rem]`}
      />
    </div>
  );

  return (
    <div className="bg-admin-surface dark:bg-admin-surface-dark shadow-sm px-4 py-5 sm:rounded-lg sm:p-6">
      <div className="md:form-cols:grid md:form-cols:grid-cols-3 md:form-cols:gap-6">
        <div className="md:form-cols:col-span-1">
          <h3 className="text-lg font-medium leading-6 text-admin-fg dark:text-admin-fg-dark">
            {t('admin.apps.edit.redaction.title')}
          </h3>
          <p className="mt-1 text-sm text-admin-fg-muted dark:text-admin-fg-muted-dark">
            {t('admin.apps.edit.redaction.description')}
          </p>
        </div>
        <div className="mt-5 md:form-cols:col-span-2 md:form-cols:mt-0 space-y-5">
          <fieldset>
            <legend className={LABEL_CLASS}>{t('admin.apps.edit.redaction.engines')}</legend>
            <div className="space-y-2">
              {ENGINES.map(engine => (
                <div key={engine} className="flex items-start gap-2">
                  <input
                    id={`app-redaction-engine-${engine}`}
                    type="checkbox"
                    checked={engines.includes(engine)}
                    disabled={engines.length === 1 && engines.includes(engine)}
                    onChange={event => {
                      const change = { engines: toggle(engines, engine, event.target.checked) };
                      // The AI search cannot be saved without a model: take the first one.
                      if (engine === 'llm' && event.target.checked && !config.llmModel) {
                        change.llmModel = chatModels[0]?.id;
                      }
                      set(change);
                    }}
                    className={`${CHECKBOX_CLASS} mt-0.5`}
                  />
                  <label htmlFor={`app-redaction-engine-${engine}`} className="text-sm">
                    <span className="block text-admin-fg dark:text-admin-fg-dark">
                      {t(`admin.apps.edit.redaction.engine.${engine}`)}
                    </span>
                    <span className={HELP_CLASS}>
                      {t(`admin.apps.edit.redaction.engineHelp.${engine}`)}
                    </span>
                  </label>
                </div>
              ))}
            </div>
          </fieldset>
          {engines.includes('llm') && (
            <div>
              <label htmlFor="app-redaction-llmModel" className={LABEL_CLASS}>
                {t('admin.apps.edit.redaction.llmModel')}
              </label>
              <select
                id="app-redaction-llmModel"
                value={config.llmModel || ''}
                onChange={event => set({ llmModel: event.target.value || undefined })}
                className={`${INPUT_CLASS} max-w-md`}
              >
                {!config.llmModel && (
                  <option value="">{t('admin.apps.edit.redaction.pickModel')}</option>
                )}
                {config.llmModel && !chatModels.some(model => model.id === config.llmModel) && (
                  <option value={config.llmModel}>{config.llmModel}</option>
                )}
                {chatModels.map(model => (
                  <option key={model.id} value={model.id}>
                    {getLocalizedContent(model.name, language) || model.id}
                  </option>
                ))}
              </select>
              <p className={`${HELP_CLASS} mt-1`}>{t('admin.apps.edit.redaction.llmModelHelp')}</p>
              {searchModel && runsOutsideOrganisation(searchModel) && (
                <p
                  className="mt-2 rounded-md bg-warning-subtle text-warning px-3 py-2 text-sm"
                  data-testid="redaction-cloud-warning"
                  role="note"
                >
                  {t('admin.apps.edit.redaction.cloudWarning', {
                    model: getLocalizedContent(searchModel.name, language) || searchModel.id
                  })}
                </p>
              )}
            </div>
          )}
          <fieldset>
            <legend className={LABEL_CLASS}>{t('admin.apps.edit.redaction.outputs')}</legend>
            <div className="space-y-2">
              {OUTPUTS.map(output => (
                <div key={output} className="flex items-center gap-2">
                  <input
                    id={`app-redaction-output-${output}`}
                    type="checkbox"
                    checked={outputs.includes(output)}
                    disabled={outputs.length === 1 && outputs.includes(output)}
                    onChange={event =>
                      set({ outputs: toggle(outputs, output, event.target.checked) })
                    }
                    className={CHECKBOX_CLASS}
                  />
                  <label
                    htmlFor={`app-redaction-output-${output}`}
                    className="text-sm text-admin-fg dark:text-admin-fg-dark"
                  >
                    {t(`redaction.outputs.${output}`)}
                  </label>
                </div>
              ))}
            </div>
          </fieldset>
          <div>
            <div className="flex items-center gap-2">
              <input
                id="app-redaction-ocr"
                type="checkbox"
                checked={config.ocr !== false}
                onChange={event => set({ ocr: event.target.checked })}
                className={CHECKBOX_CLASS}
              />
              <label
                htmlFor="app-redaction-ocr"
                className="text-sm text-admin-fg dark:text-admin-fg-dark"
              >
                {t('admin.apps.edit.redaction.ocr')}
              </label>
            </div>
            <p className={HELP_CLASS}>{t('admin.apps.edit.redaction.ocrHelp')}</p>
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            {number('maxFileSizeMB', 1, 200)}
            {number('maxPages', 1, 500)}
            {number('pdfDpi', 100, 300)}
            {number('retentionHours', 1, 168)}
          </div>
          <p className={HELP_CLASS}>{t('admin.apps.edit.redaction.retentionHelp')}</p>
        </div>
      </div>
    </div>
  );
}

export default RedactionConfigSection;
