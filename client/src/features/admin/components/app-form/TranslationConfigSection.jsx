// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps
import { useTranslation } from 'react-i18next';
import {
  DEFAULT_MAX_FILE_SIZE_MB,
  DEFAULT_MAX_WORDS,
  DEFAULT_TARGET_LANGUAGES
} from '../../../../../../shared/documentTranslation/translation.js';
import { languageNamer } from '../../../../shared/utils/languageName';
import { getLocalizedContent } from '../../../../utils/localizeContent';
import { CHECKBOX_CLASS, INPUT_CLASS } from '../formStyles';

/** Languages an admin can tick. Any other code can stand in the JSON of the app. */
const LANGUAGES = [
  ...DEFAULT_TARGET_LANGUAGES,
  ...['ar', 'bg', 'cs', 'da', 'el', 'et', 'fi', 'he', 'hr', 'hu', 'ja', 'ko', 'lt', 'lv', 'no'],
  ...['pt-BR', 'ro', 'ru', 'sk', 'sl', 'sv', 'tr', 'uk', 'vi', 'zh']
];

const LABEL = 'block text-sm font-medium text-fg';
const HELP = 'mt-1 text-sm text-fg-muted';

function NumberField({ id, label, value, fallback, max, onChange }) {
  return (
    <div>
      <label htmlFor={id} className={LABEL}>
        {label}
      </label>
      <input
        id={id}
        type="number"
        min={1}
        max={max}
        value={value ?? ''}
        placeholder={String(fallback)}
        onChange={event =>
          onChange(event.target.value === '' ? undefined : Number(event.target.value))
        }
        className={`${INPUT_CLASS} mt-1`}
      />
    </div>
  );
}

/**
 * What an app of the type `translation` offers: languages, model, wording and
 * limits. An empty field stands for the default.
 */
function TranslationConfigSection({ app, availableModels = [], onChange }) {
  const { t, i18n } = useTranslation();
  const nameOf = languageNamer(i18n.language);
  const config = app.translationConfig || {};
  const chosen = config.targetLanguages || DEFAULT_TARGET_LANGUAGES;
  const languages = [...new Set([...LANGUAGES, ...chosen])]
    .map(code => ({ code, name: nameOf(code) }))
    .toSorted((a, b) => a.name.localeCompare(b.name, i18n.language));

  const set = (key, value) => {
    const { [key]: _previous, ...rest } = config;
    onChange('translationConfig', value === undefined ? rest : { ...rest, [key]: value });
  };
  const toggle = (code, isOn) => {
    const next = isOn ? [...chosen, code] : chosen.filter(other => other !== code);
    // An app has to offer at least one.
    if (next.length) set('targetLanguages', next);
  };

  return (
    <div className="bg-surface px-4 py-5 shadow-sm sm:rounded-lg sm:p-6">
      <div className="md:form-cols:grid md:form-cols:grid-cols-3 md:form-cols:gap-6">
        <div className="md:form-cols:col-span-1">
          <h3 className="text-lg font-medium leading-6 text-fg">
            {t('admin.apps.edit.translation.title')}
          </h3>
          <p className={HELP}>{t('admin.apps.edit.translation.description')}</p>
        </div>
        <div className="mt-5 space-y-6 md:form-cols:col-span-2 md:form-cols:mt-0">
          <fieldset>
            <legend className={LABEL}>{t('admin.apps.edit.translation.languages')}</legend>
            <div className="mt-2 grid max-h-72 grid-cols-1 gap-x-4 gap-y-2 overflow-y-auto rounded-control border border-line p-3 sm:grid-cols-2 lg:grid-cols-3">
              {languages.map(({ code, name }) => (
                <label key={code} className="flex items-start gap-2 text-sm text-fg">
                  <input
                    type="checkbox"
                    className={`${CHECKBOX_CLASS} mt-0.5`}
                    checked={chosen.includes(code)}
                    onChange={event => toggle(code, event.target.checked)}
                  />
                  {name}
                </label>
              ))}
            </div>
          </fieldset>
          <div>
            <label htmlFor="app-translation-model" className={LABEL}>
              {t('admin.apps.edit.preferredModel')}
            </label>
            <select
              id="app-translation-model"
              value={app.preferredModel || ''}
              onChange={event => onChange('preferredModel', event.target.value || undefined)}
              className={`${INPUT_CLASS} mt-1`}
            >
              <option value="">{t('admin.apps.edit.translation.anyModel')}</option>
              {availableModels.map(model => (
                <option key={model.id} value={model.id}>
                  {getLocalizedContent(model.name, i18n.language) || model.id}
                </option>
              ))}
            </select>
            <p className={HELP}>{t('admin.apps.edit.translation.modelHelp')}</p>
          </div>
          <div>
            <label htmlFor="app-translation-style" className={LABEL}>
              {t('admin.apps.edit.translation.style')}
            </label>
            <textarea
              id="app-translation-style"
              rows={3}
              maxLength={1000}
              value={config.styleNote || ''}
              onChange={event => set('styleNote', event.target.value || undefined)}
              aria-describedby="app-translation-style-help"
              className={`${INPUT_CLASS} mt-1`}
            />
            <p id="app-translation-style-help" className={HELP}>
              {t('admin.apps.edit.translation.styleHelp')}
            </p>
          </div>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <NumberField
              id="app-translation-size"
              label={t('admin.apps.edit.translation.maxSize')}
              value={config.maxFileSizeMB}
              fallback={DEFAULT_MAX_FILE_SIZE_MB}
              max={100}
              onChange={value => set('maxFileSizeMB', value)}
            />
            <NumberField
              id="app-translation-words"
              label={t('admin.apps.edit.translation.maxWords')}
              value={config.maxWords}
              fallback={DEFAULT_MAX_WORDS}
              max={500000}
              onChange={value => set('maxWords', value)}
            />
          </div>
        </div>
      </div>
    </div>
  );
}

export default TranslationConfigSection;
