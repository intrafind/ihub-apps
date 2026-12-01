// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useTranslation } from 'react-i18next';
import SkillsSelector from '../../../../shared/components/SkillsSelector';
import { ALL_SKILLS, assignsAllSkills } from '../../../../../../shared/appWildcards.js';
import { CHECKBOX_CLASS, RADIO_CLASS } from '../formStyles';

function CheckboxField({ id, checked, onChange, label, help }) {
  return (
    <div>
      <div className="flex items-center">
        <input
          id={id}
          type="checkbox"
          checked={checked}
          onChange={e => onChange(e.target.checked)}
          className={CHECKBOX_CLASS}
        />
        <label htmlFor={id} className="ml-2 block text-sm text-gray-900 dark:text-gray-100">
          {label}
        </label>
      </div>
      <p className="mt-1 text-xs text-gray-500 dark:text-gray-400">{help}</p>
    </div>
  );
}

function SkillsConfigSection({
  enabled,
  allowPersonal,
  autoActivate,
  selectedSkills,
  onEnabledChange,
  onAllowPersonalChange,
  onAutoActivateChange,
  onSkillsChange
}) {
  const { t } = useTranslation();
  const allSkills = assignsAllSkills(selectedSkills);
  // The skills picked one by one stay next to "*": `skillSettings.autoActivate`
  // still runs them, and switching back to "Only selected skills" restores them.
  const chooseAll = all => {
    if (all === allSkills) return;
    const named = selectedSkills.filter(name => name !== ALL_SKILLS);
    onSkillsChange(all ? [ALL_SKILLS, ...named] : named);
  };

  return (
    <div className="bg-white dark:bg-gray-800 shadow-sm px-4 py-5 sm:rounded-lg sm:p-6">
      <div className="md:form-cols:grid md:form-cols:grid-cols-3 md:form-cols:gap-6">
        <div className="md:form-cols:col-span-1">
          <h3 className="text-lg font-medium leading-6 text-gray-900 dark:text-gray-100">
            {t('admin.apps.edit.skillsTitle')}
          </h3>
          <p className="mt-1 text-sm text-gray-500 dark:text-gray-400">
            {t(
              'admin.apps.edit.skillsDesc',
              'Configure which agent skills are available for this app'
            )}
          </p>
        </div>
        <div className="mt-5 md:form-cols:mt-0 md:form-cols:col-span-2 space-y-4">
          <CheckboxField
            id="skills-enabled"
            checked={enabled}
            onChange={onEnabledChange}
            label={t('admin.apps.edit.skillsEnabled', 'Enable skills in this app')}
            help={t(
              'admin.apps.edit.skillsEnabledHelp',
              'Skills are opt-in. When off, the app gets no skill list, no skill tools and no active skills, even if users own or are shared skills.'
            )}
          />
          {enabled && (
            <fieldset className="space-y-2">
              <legend className="sr-only">{t('admin.apps.edit.skillsTitle')}</legend>
              <div>
                <label className="flex items-start gap-3 cursor-pointer text-sm font-medium text-gray-900 dark:text-gray-100">
                  <input
                    type="radio"
                    name="skills-mode"
                    className={`${RADIO_CLASS} mt-0.5`}
                    checked={allSkills}
                    onChange={() => chooseAll(true)}
                    aria-describedby="skills-all-help"
                  />
                  {t('admin.apps.edit.skillsAll', 'All skills')}
                </label>
                <p id="skills-all-help" className="pl-7 text-xs text-gray-500 dark:text-gray-400">
                  {t(
                    'admin.apps.edit.skillsAllHelp',
                    "Every skill the user's groups grant, including skills installed later."
                  )}
                </p>
              </div>
              <label className="flex items-start gap-3 cursor-pointer text-sm font-medium text-gray-900 dark:text-gray-100">
                <input
                  type="radio"
                  name="skills-mode"
                  className={`${RADIO_CLASS} mt-0.5`}
                  checked={!allSkills}
                  onChange={() => chooseAll(false)}
                />
                {t('admin.apps.edit.skillsSelected', 'Only selected skills')}
              </label>
            </fieldset>
          )}
          {enabled && !allSkills && (
            <SkillsSelector selectedSkills={selectedSkills} onSkillsChange={onSkillsChange} />
          )}
          {enabled && (
            <CheckboxField
              id="skills-auto-activate"
              checked={autoActivate}
              onChange={onAutoActivateChange}
              label={t(
                'admin.apps.edit.skillsAutoActivate',
                'Load the selected skills on every turn'
              )}
              help={t(
                'admin.apps.edit.skillsAutoActivateHelp',
                'The model gets the full instructions of the skills selected above from the start, instead of having to load them itself. Use it when the app depends on a skill; it costs the skill\'s length in tokens on every turn. Has no effect on "All skills" alone.'
              )}
            />
          )}
          {enabled && (
            <CheckboxField
              id="skills-allow-personal"
              checked={allowPersonal}
              onChange={onAllowPersonalChange}
              label={t('admin.apps.edit.skillsAllowPersonal', "Allow users' personal skills")}
              help={t(
                'admin.apps.edit.skillsAllowPersonalHelp',
                "Offer users' own and shared skills in addition to the skills listed above. Turn off to allow only the listed skills."
              )}
            />
          )}
        </div>
      </div>
    </div>
  );
}

export default SkillsConfigSection;
