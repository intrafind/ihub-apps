// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { fetchPrompts } from '../../../api';
import { fetchSkills } from '../../../api/endpoints/skills';
import { getLocalizedContent } from '../../../utils/localizeContent';
import usePromptPreferences from './usePromptPreferences';
import { selectPickerSkills } from '../../skills/utils/skillPicker';

/**
 * Order in which the items are sorted. The app's global skills (`skill`) come
 * before the caller's own skills and the skills shared with them.
 */
const GROUP_ORDER = [
  'favorites',
  'recent',
  'mine',
  'shared',
  'global',
  'skill',
  'skillMine',
  'skillShared',
  'skillServer'
];

/**
 * The prompts and skills a chat's `/` offers, loaded while `isOpen`: my own
 * prompts, the ones shared with me and the global ones (localized), and the
 * skills the app offers (`selectPickerSkills`). Favorites and recents come
 * first; within a group, prompts for this app first.
 *
 * Used by the chat's command menu (`CommandMenu`, through `useCommandMenuItems`).
 *
 * @param {Object} options
 * @param {boolean} options.isOpen - Load while true; fresh on every open
 * @param {string} [options.appId] - The current app, to rank its prompts first
 * @param {string[]} [options.appSkills=[]] - The app's global skills
 * @param {boolean} [options.allowPersonalSkills=true] - Whether the app offers personal skills
 * @param {string[]|null} [options.selectedSkills=null] - The only skills the app uses, if it names them
 * @param {boolean} [options.skillsEnabled=true] - Whether skills are offered at all
 * @param {boolean} [options.promptsEnabled=true] - Whether prompts are offered
 * @returns {{
 *   searchItems: Object[],
 *   recordUsage: (id: string) => void
 * }} The ordered items (prompts have `_type: 'prompt'`, skills `_type: 'skill'`
 *   and their picker `group`) and the recorder for "Recently used"
 */
export function usePromptSearchItems({
  isOpen,
  appId,
  appSkills = [],
  allowPersonalSkills = true,
  selectedSkills = null,
  skillsEnabled = true,
  promptsEnabled = true
}) {
  const { i18n } = useTranslation();
  const [prompts, setPrompts] = useState([]);
  const [skills, setSkills] = useState([]);
  const { favorites, recents, recordUsage } = usePromptPreferences();
  // Compared by content: a new array each render must not refetch. Skill
  // names are slugs, so '|' cannot occur in one.
  const appSkillsKey = (Array.isArray(appSkills) ? appSkills : []).join('|');
  const selectedSkillsKey = Array.isArray(selectedSkills) ? selectedSkills.join('|') : null;

  useEffect(() => {
    if (!isOpen) return undefined;
    let active = true;
    void (async () => {
      try {
        const [rawPrompts, rawSkills] = await Promise.all([
          promptsEnabled ? fetchPrompts().catch(() => []) : Promise.resolve([]),
          // Fresh on every open: another user's share or revocation, or a
          // deleted skill, must show up without waiting for a cache to expire.
          skillsEnabled
            ? fetchSkills(undefined, { skipCache: true, appId }).catch(() => [])
            : Promise.resolve([])
        ]);
        if (!active) return;
        setPrompts(
          (Array.isArray(rawPrompts) ? rawPrompts : []).map(p => ({
            ...p,
            _type: 'prompt',
            scope: p.scope || 'global',
            name: getLocalizedContent(p.name, i18n.language),
            prompt: getLocalizedContent(p.prompt, i18n.language),
            description: getLocalizedContent(p.description, i18n.language),
            ownerName: p.owner?.name || ''
          }))
        );
        setSkills(
          selectPickerSkills(rawSkills, {
            appSkills: appSkillsKey ? appSkillsKey.split('|') : [],
            allowPersonal: allowPersonalSkills,
            selected: selectedSkillsKey === null ? null : selectedSkillsKey.split('|')
          })
        );
      } catch (err) {
        console.error('Failed to load prompts/skills', err);
      }
    })();
    return () => {
      active = false;
    };
  }, [
    isOpen,
    i18n.language,
    promptsEnabled,
    skillsEnabled,
    allowPersonalSkills,
    appSkillsKey,
    selectedSkillsKey,
    appId
  ]);

  const groupOf = useMemo(() => {
    const favs = new Set(favorites);
    const recentSet = new Set(recents);
    return item => {
      if (item._type === 'skill') return item.group || 'skill';
      if (favs.has(item.id)) return 'favorites';
      if (recentSet.has(item.id)) return 'recent';
      return item.scope;
    };
  }, [favorites, recents]);

  // Favorites, then recents (most recent first), then mine, shared and
  // global; within a group, prompts for this app first.
  const searchItems = useMemo(() => {
    const rank = item => GROUP_ORDER.indexOf(groupOf(item));
    return [...prompts, ...skills].sort((a, b) => {
      const byGroup = rank(a) - rank(b);
      if (byGroup !== 0) return byGroup;
      if (groupOf(a) === 'recent') return recents.indexOf(a.id) - recents.indexOf(b.id);
      const aApp = a.appId && a.appId === appId ? 0 : 1;
      const bApp = b.appId && b.appId === appId ? 0 : 1;
      return aApp - bApp;
    });
  }, [prompts, skills, groupOf, recents, appId]);

  return { searchItems, recordUsage };
}

export default usePromptSearchItems;
