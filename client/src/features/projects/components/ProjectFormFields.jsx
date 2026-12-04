// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useTranslation } from 'react-i18next';
import {
  MAX_PROJECT_DESCRIPTION_LENGTH,
  MAX_PROJECT_INSTRUCTIONS_LENGTH,
  MAX_PROJECT_NAME_LENGTH
} from '../utils/projectView';
import ProjectAppSelect from './ProjectAppSelect';
import KnowledgeModeSelect from './KnowledgeModeSelect';
import { useProjectsAvailability } from '../hooks/useProjects';
import { knowledgeModeDescription } from '../utils/knowledgeModes';
import { HINT_CLASS, INPUT_CLASS, LABEL_CLASS } from './item-dialog/dialogStyles';

/**
 * The translated message of a form validation code.
 *
 * @param {Function} t
 * @param {string} field
 * @param {string|undefined} code
 * @returns {string|null}
 */
function fieldError(t, field, code) {
  if (!code) return null;
  if (code === 'required') return t('projects.form.nameRequired', 'A name is required.');
  const max = {
    name: MAX_PROJECT_NAME_LENGTH,
    description: MAX_PROJECT_DESCRIPTION_LENGTH,
    instructions: MAX_PROJECT_INSTRUCTIONS_LENGTH
  }[field];
  return t('projects.form.tooLong', 'At most {{max}} characters.', { max: max.toLocaleString() });
}

/**
 * Name, description and instructions of a project — the create dialog and
 * the settings card use the same fields. The settings card adds the default
 * app (`showDefaultApp`).
 *
 * @param {Object} props
 * @param {{name: string, description: string, instructions: string, defaultAppId?: string}} props.form
 * @param {(field: string, value: string) => void} props.onChange
 * @param {Object<string, string>} [props.errors] - Field → validation code.
 * @param {string} [props.idPrefix='project'] - Prefix of the input ids.
 * @param {boolean} [props.disabled=false]
 * @param {boolean} [props.showDefaultApp=false]
 * @param {boolean} [props.showKnowledgeMode=false] - The knowledge mode of the project (#3538).
 * @param {boolean} [props.hideInstructions=false] - Leave the instructions out.
 * @param {string[]} [props.lockedFields] - Fields shown but not editable, with
 *   `lockedHint` below them (the name and description of a smart collection where
 *   this installation cannot change collections).
 * @param {string} [props.lockedHint]
 * @returns {JSX.Element}
 */
function ProjectFormFields({
  form,
  onChange,
  errors = {},
  idPrefix = 'project',
  disabled = false,
  showDefaultApp = false,
  showKnowledgeMode = false,
  hideInstructions = false,
  lockedFields = [],
  lockedHint = ''
}) {
  const { t } = useTranslation();
  const { knowledgeModes } = useProjectsAvailability();
  const fields = [
    { field: 'name', label: t('projects.form.name', 'Name'), rows: 0 },
    { field: 'description', label: t('projects.form.description', 'Description'), rows: 2 },
    {
      field: 'instructions',
      label: t('projects.form.instructions', 'Instructions'),
      rows: 6,
      hint: t(
        'projects.form.instructionsHint',
        'Added to the system prompt of every chat in this project, after the app’s own prompt.'
      )
    }
  ];
  return (
    <div className="space-y-4">
      {fields
        .filter(({ field }) => !(hideInstructions && field === 'instructions'))
        .map(({ field, label, rows, hint: fieldHint }) => {
          const id = `${idPrefix}-${field}`;
          const error = fieldError(t, field, errors[field]);
          const locked = lockedFields.includes(field);
          const hint = locked ? lockedHint : fieldHint;
          const common = {
            id,
            value: form[field] || '',
            disabled: disabled || locked,
            onChange: e => onChange(field, e.target.value),
            'aria-invalid': error ? true : undefined,
            className: `${INPUT_CLASS} ${field === 'instructions' ? 'font-mono text-sm' : ''}`
          };
          return (
            <div key={field}>
              <label htmlFor={id} className={LABEL_CLASS}>
                {label}
              </label>
              {rows > 0 ? <textarea rows={rows} {...common} /> : <input type="text" {...common} />}
              {hint && <p className={HINT_CLASS}>{hint}</p>}
              {error && (
                <p role="alert" className="mt-1 text-xs text-red-600 dark:text-red-400">
                  {error}
                </p>
              )}
            </div>
          );
        })}
      {showDefaultApp && (
        <div>
          <label htmlFor={`${idPrefix}-defaultAppId`} className={LABEL_CLASS}>
            {t('projects.form.defaultApp', 'Default app')}
          </label>
          <ProjectAppSelect
            id={`${idPrefix}-defaultAppId`}
            value={form.defaultAppId || ''}
            disabled={disabled}
            noneLabel={t('projects.form.defaultAppNone', 'No default (the installation default)')}
            onChange={value => onChange('defaultAppId', value)}
            className={INPUT_CLASS}
          />
          <p className={HINT_CLASS}>
            {t(
              'projects.form.defaultAppHint',
              'New chats of this project start in this app. Anyone can still pick another app when they start a chat.'
            )}
          </p>
        </div>
      )}
      {showKnowledgeMode && (
        <div>
          <label htmlFor={`${idPrefix}-knowledgeMode`} className={LABEL_CLASS}>
            {t('projects.knowledgeMode.label', 'Knowledge mode')}
          </label>
          <KnowledgeModeSelect
            id={`${idPrefix}-knowledgeMode`}
            value={form.knowledgeMode || ''}
            modes={knowledgeModes}
            disabled={disabled}
            emptyLabel={t('projects.knowledgeMode.automaticDefault', 'Automatic (default)')}
            onChange={value => onChange('knowledgeMode', value)}
          />
          <p className={HINT_CLASS}>
            {knowledgeModeDescription(t, form.knowledgeMode || 'auto')}{' '}
            {t(
              'projects.knowledgeMode.hint',
              'How chats and apps use this project unless they choose otherwise.'
            )}
          </p>
        </div>
      )}
    </div>
  );
}

export default ProjectFormFields;
