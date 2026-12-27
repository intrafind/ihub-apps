// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps
import { CHECKBOX_CLASS, HELP_CLASS, INPUT_CLASS, LABEL_CLASS } from '../formStyles';

/** The engines an admin picks here; the AI engine needs a model and comes with its settings. */
const ENGINES = ['patterns', 'entities'];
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
function RedactionConfigSection({ app, onChange, t }) {
  const config = app.redactionConfig || {};
  const engines = config.engines || DEFAULTS.engines;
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
                    onChange={event =>
                      set({ engines: toggle(engines, engine, event.target.checked) })
                    }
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
