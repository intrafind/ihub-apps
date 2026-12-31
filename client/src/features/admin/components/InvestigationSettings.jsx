// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useTranslation } from 'react-i18next';
import { getLocalizedContent } from '../../../utils/localizeContent';
import {
  canSearchWith,
  runsOutsideOrganisation
} from '../../../../../shared/redaction/modelHosting.js';
import { INVESTIGATION_SETTING_RANGES } from '../../../../../shared/investigationSettings.js';
import { CHECKBOX_CLASS, HELP_CLASS, INPUT_CLASS, LABEL_CLASS } from './formStyles';
import { investigationFieldId, isValidInvestigationNumber } from '../utils/investigationSettings';

const WARNING_CLASS = 'mt-2 rounded-md bg-warning-subtle text-warning px-3 py-2 text-sm';

/**
 * The settings of the investigation workspace (`platform.investigations`), shown under the switch
 * "Investigation workspace" on Admin → Features while it is on.
 *
 * The component holds no state: the page loads the settings and saves them.
 *
 * @param {object} props
 * @param {object} props.value - The form, see `investigationForm`: the numbers as typed.
 * @param {(change: object) => void} props.onChange - Called with the changed fields.
 * @param {object[]} props.models - All models of the installation (`GET /api/admin/models` items).
 * @returns {JSX.Element}
 */
function InvestigationSettings({ value, onChange, models }) {
  const { t, i18n } = useTranslation();
  const nameOf = model => getLocalizedContent(model.name, i18n.language) || model.id;
  // The same models a person can start a run with.
  const options = models.filter(canSearchWith);
  const conflictModel = options.find(model => model.id === value.conflictModelId);
  const isUnavailable = Boolean(value.conflictModelId) && !conflictModel;
  const isRefused =
    Boolean(conflictModel) && !value.allowCloudModels && runsOutsideOrganisation(conflictModel);
  const cloudId = investigationFieldId('allowCloudModels');
  const modelId = investigationFieldId('conflictModelId');

  const numberField = key => {
    const id = investigationFieldId(key);
    const { min, max } = INVESTIGATION_SETTING_RANGES[key];
    const isValid = isValidInvestigationNumber(key, value[key]);
    return (
      <div key={key}>
        <label htmlFor={id} className={LABEL_CLASS}>
          {t(`admin.features.investigations.${key}.label`)}
        </label>
        <input
          id={id}
          type="number"
          inputMode="numeric"
          min={min}
          max={max}
          step={1}
          value={value[key]}
          onChange={event => onChange({ [key]: event.target.value })}
          aria-invalid={!isValid || undefined}
          aria-describedby={isValid ? `${id}-help` : `${id}-error ${id}-help`}
          className={`${INPUT_CLASS} max-w-[12rem] aria-[invalid=true]:border-red-500`}
        />
        {!isValid && (
          <p id={`${id}-error`} className="mt-1 text-xs text-red-700 dark:text-red-300">
            {t('admin.features.investigations.outOfRange', { min, max })}
          </p>
        )}
        <p id={`${id}-help`} className={HELP_CLASS}>
          {t(`admin.features.investigations.${key}.help`)}
        </p>
      </div>
    );
  };

  return (
    <div
      role="group"
      aria-labelledby="feature-name-investigations"
      className="mt-4 space-y-4"
      data-testid="investigation-settings"
    >
      <div className="grid gap-4 sm:grid-cols-2">
        {Object.keys(INVESTIGATION_SETTING_RANGES).map(numberField)}
      </div>

      <div className="flex items-start gap-2">
        <input
          id={cloudId}
          type="checkbox"
          checked={value.allowCloudModels}
          onChange={event => onChange({ allowCloudModels: event.target.checked })}
          aria-describedby={`${cloudId}-help`}
          className={`${CHECKBOX_CLASS} mt-0.5`}
        />
        <div>
          <label
            htmlFor={cloudId}
            className="block text-sm font-medium text-gray-700 dark:text-gray-300"
          >
            {t('admin.features.investigations.allowCloudModels.label')}
          </label>
          <p id={`${cloudId}-help`} className={value.allowCloudModels ? WARNING_CLASS : HELP_CLASS}>
            {t('admin.features.investigations.allowCloudModels.help')}
          </p>
        </div>
      </div>

      <div>
        <label htmlFor={modelId} className={LABEL_CLASS}>
          {t('admin.features.investigations.conflictModel.label')}
        </label>
        <select
          id={modelId}
          value={value.conflictModelId}
          onChange={event => onChange({ conflictModelId: event.target.value })}
          aria-describedby={
            isUnavailable || isRefused ? `${modelId}-warning ${modelId}-help` : `${modelId}-help`
          }
          className={`${INPUT_CLASS} max-w-md`}
        >
          <option value="">{t('admin.features.investigations.conflictModel.same')}</option>
          {options.map(model => (
            <option key={model.id} value={model.id}>
              {nameOf(model)}
            </option>
          ))}
          {isUnavailable && (
            <option value={value.conflictModelId}>
              {t('admin.features.investigations.unavailableOption', {
                model: value.conflictModelId
              })}
            </option>
          )}
        </select>
        <p id={`${modelId}-help`} className={HELP_CLASS}>
          {t('admin.features.investigations.conflictModel.help')}
        </p>
        {(isUnavailable || isRefused) && (
          <p id={`${modelId}-warning`} className={WARNING_CLASS}>
            {t(
              `admin.features.investigations.conflictModel.${isRefused ? 'cloud' : 'unavailable'}`,
              {
                model: conflictModel ? nameOf(conflictModel) : value.conflictModelId
              }
            )}
          </p>
        )}
      </div>

      <p className="text-xs text-gray-600 dark:text-gray-400">
        {t('admin.features.investigations.applies')}
      </p>
    </div>
  );
}

export default InvestigationSettings;
