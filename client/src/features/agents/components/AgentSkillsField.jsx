// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useCallback, useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import SearchPicker, { flatSections } from '../../../shared/components/SearchPicker';
import { MultiPickerField } from '../../../shared/components/PickerFields';
import { pickerSkillScope } from '../../skills/utils/skillPicker';
import { AGENT_LIMITS } from '../../../../../shared/agentDefinition.js';

/** The sections of the list, in the order shown. */
const SCOPES = ['mine', 'shared', 'global', 'server'];

/** A user skill's id (`usk_…`) says nothing to a person; every other id is a name. */
const isUserSkillId = id => id.startsWith('usk_');

/**
 * The skills an agent uses: only the chosen ones show, and a button opens the
 * searchable list of all skills the person may use, by where they come from.
 *
 * @param {Object} props
 * @param {Object[]} props.skills - The entries of `GET /api/skills`.
 * @param {boolean} props.loaded - `skills` is loaded: a chosen one not in it can no longer be used.
 * @param {string[]} props.selectedIds
 * @param {(ids: string[]) => void} props.onChange
 */
export default function AgentSkillsField({ skills, loaded, selectedIds, onChange }) {
  const { t } = useTranslation();
  const max = AGENT_LIMITS.skills;
  const full = selectedIds.length >= max;
  const entries = useMemo(
    () =>
      skills.map(skill => {
        const from = skill.server?.name || skill.owner?.name;
        const scope = pickerSkillScope(skill);
        const detail = skill.description || '';
        return {
          id: skill.id || skill.name,
          label: skill.displayName || skill.name,
          detail: from && scope !== 'mine' ? [from, detail].filter(Boolean).join(' · ') : detail,
          scope
        };
      }),
    [skills]
  );
  // A chosen skill that is gone stays shown, so it can be taken out.
  const names = useMemo(
    () => [
      ...entries,
      ...selectedIds
        .filter(id => isUserSkillId(id) && !entries.some(entry => entry.id === id))
        .map(id => ({
          id,
          label: loaded ? t('agents.editor.tools.skillGone') : t('agents.editor.tools.skill')
        }))
    ],
    [entries, selectedIds, loaded, t]
  );
  const sectionsOf = useCallback(
    search =>
      SCOPES.flatMap(scope => {
        const options = entries
          .filter(entry => entry.scope === scope)
          .map(({ id, label, detail }) => ({
            id,
            label,
            detail,
            disabled: full && !selectedIds.includes(id)
          }));
        const [found] = flatSections(options)(search);
        return found
          ? [
              {
                id: scope,
                label: t(`agents.editor.tools.skillSections.${scope}`),
                options: found.options
              }
            ]
          : [];
      }),
    [entries, full, selectedIds, t]
  );
  return (
    <MultiPickerField
      testId="agent-skills"
      label={t('agents.editor.tools.skills')}
      hint={t('agents.editor.tools.skillsHint', { max })}
      addLabel={t('agents.editor.tools.addSkill')}
      icon="sparkles"
      options={names}
      selectedIds={selectedIds}
      onChange={onChange}
      max={max}
      fullText={t('agents.editor.tools.skillsFull', { max })}
      renderPicker={picker => (
        <SearchPicker
          {...picker}
          sectionsOf={sectionsOf}
          texts={{
            search: t('agents.editor.tools.searchSkills'),
            empty: t('agents.editor.tools.noSkills')
          }}
        />
      )}
    />
  );
}
