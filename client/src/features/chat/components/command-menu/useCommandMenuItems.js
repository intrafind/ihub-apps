// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import usePromptSearchItems from '../../../prompts/hooks/usePromptSearchItems';
import { pickerSkillToken } from '../../../skills/utils/skillPicker';
import {
  isRowOn,
  matchesQuery,
  needsConnect,
  setRowOn
} from '../../../integrations/picker/pickerState';

/** Prompts (and skills) the root list shows before "All prompts (n)". */
export const ROOT_PROMPT_LIMIT = 5;

/** Most prompts or skills a filtered list shows. */
export const FILTERED_LIMIT = 20;

/**
 * One row of the command menu.
 *
 * @typedef {Object} CommandRow
 * @property {string} id - Unique in the menu (it becomes the option's id)
 * @property {string} label - What the row says; also what the filter matches
 * @property {string} [description] - A second line; the filter matches it too
 * @property {string[]} [searchText] - More text the filter matches (a prompt's text, its
 *   owner, a skill's server), as the `/` search did
 * @property {string} [icon] - Icon name
 * @property {Object} [logoRow] - An integration row, drawn with its logo instead of `icon`
 * @property {string} [hint] - A short hint at the end (`/name` of a skill)
 * @property {'action'|'toggle'|'drill'} kind - Runs and closes / switches and stays / opens a panel
 * @property {boolean} [checked] - A toggle's state
 * @property {boolean} [disabled]
 * @property {string} [panel] - The panel a `drill` row opens
 * @property {() => (void|Promise<*>)} [run] - What an action or a toggle does
 * @property {string} [failedText] - What the menu shows when `run` fails (its promise rejects)
 */

/**
 * One section of the command menu.
 *
 * @typedef {Object} CommandSection
 * @property {string} id - `attach`, `tools`, `context`, `prompts`, `skills`
 * @property {string} label - The section's heading
 * @property {CommandRow[]} rows
 */

/**
 * What else a prompt or skill is found by, besides its name and description:
 * the fields the `/` search matched (`prompt`, `ownerName`, `serverName`).
 *
 * @param {Object} item - A prompt or skill item
 * @returns {string[]}
 */
export function searchTextOf(item) {
  return [item.prompt, item.ownerName, item.serverName].filter(
    value => typeof value === 'string' && value
  );
}

/**
 * The row of a prompt or a skill. A skill's hint is what picking it writes
 * after `/` (`pickerSkillToken`): an MCP server's skill shows its id.
 *
 * @param {Object} item - A `usePromptSearchItems` entry (`_type` prompt or skill)
 * @param {(item: Object) => *} [onPick]
 * @returns {Object} The row
 */
function itemRow(item, onPick) {
  return {
    id: `${item._type}-${item.id || item.name}`,
    label: item.name,
    description: item.description || (item._type === 'prompt' ? item.prompt : undefined),
    icon: item._type === 'skill' ? 'sparkles' : item.icon || 'clipboard',
    hint: item._type === 'skill' ? `/${pickerSkillToken(item)}` : undefined,
    searchText: searchTextOf(item),
    kind: 'action',
    run: () => onPick?.(item)
  };
}

/**
 * Keeps the rows a filter matches.
 *
 * @param {CommandRow[]} rows
 * @param {string} query
 * @returns {CommandRow[]}
 */
export function filterRows(rows, query) {
  return rows.filter(
    row =>
      matchesQuery({ name: row.label, description: row.description }, query) ||
      (row.searchText || []).some(text => matchesQuery({ name: text }, query))
  );
}

/**
 * The sections of the chat's command menu ("+" and "/", iAssistant patterns),
 * without React: attach actions, the integrations picker, prompts and skills,
 * in one list.
 *
 * 1. **Attach**: upload, the storage integrations, iFinder documents, magic prompt and its undo;
 * 2. **Tools and integrations**: web search and every integration as an on/off
 *    row (`Connect …` where one must be connected first), then a drill-in to
 *    the full picker (scopes, image generation, default, manage);
 * 3. **Message context**: the host's "Include …" toggles;
 * 4. **Prompts**: five, then "All prompts (n)";
 * 5. **Skills**: five, then "All skills (n)".
 *
 * With a filter every row that matches is listed (prompts and skills up to
 * {@link FILTERED_LIMIT}), and the drill-ins are left out. Empty sections are
 * left out.
 *
 * @param {Object} input
 * @param {(key: string, fallback: string|Object, options?: Object) => string} input.t
 * @param {string} [input.query=''] - The filter text
 * @param {Object} [input.attach] - `{ localUploadEnabled, onUpload, cloudProviders, onCloudProviderSelect,
 *   onIFinder, magicPromptEnabled, onMagicPrompt, magicPromptLoading, showUndoMagicPrompt, onUndoMagicPrompt }`
 * @param {Object} [input.tools] - `{ rows, enabledTools, onEnabledToolsChange, websearch, subAgents, onConnect, hasMore }`
 * @param {Array<{key: string, label: string, description?: string, enabled: boolean, onChange: Function}>} [input.context]
 * @param {Object[]} [input.prompts] - Prompt items (`_type: 'prompt'`), ordered
 * @param {Object[]} [input.skills] - Skill items (`_type: 'skill'`), ordered
 * @param {(item: Object) => *} [input.onPick] - Uses a prompt or a skill
 * @param {boolean} [input.disabled=false] - The composer is busy: actions are disabled
 * @returns {CommandSection[]}
 */
export function buildCommandMenuSections({
  t,
  query = '',
  attach = null,
  tools = null,
  context = [],
  prompts = [],
  skills = [],
  onPick = null,
  disabled = false
}) {
  const filtering = String(query || '').trim() !== '';
  const sections = [];

  // 1. Attach
  const attachRows = [];
  if (attach?.localUploadEnabled) {
    attachRows.push({
      id: 'attach-upload',
      label: t('integrationPicker.upload', 'Upload file'),
      icon: 'paper-clip',
      kind: 'action',
      disabled,
      run: () => attach.onUpload?.()
    });
  }
  for (const provider of attach?.cloudProviders || []) {
    attachRows.push({
      id: `attach-cloud-${provider.id}`,
      label: provider.displayName || provider.name,
      icon: 'cloud',
      kind: 'action',
      disabled,
      run: () => attach.onCloudProviderSelect?.(provider)
    });
  }
  // "iFinder documents…": the iFinder browser, attaching to this chat.
  if (typeof attach?.onIFinder === 'function') {
    attachRows.push({
      id: 'attach-ifinder',
      label: t('ifinderBrowser.chatAttach.menu', 'iFinder documents…'),
      icon: 'magnifying-glass',
      kind: 'action',
      disabled,
      run: () => attach.onIFinder()
    });
  }
  if (attach?.magicPromptEnabled && !attach?.showUndoMagicPrompt) {
    attachRows.push({
      id: 'attach-magic',
      label: t('common.magicPrompt', 'Magic Prompt'),
      icon: 'sparkles',
      kind: 'action',
      // While it rewrites the text, a second start would rewrite the rewrite.
      disabled: disabled || Boolean(attach.magicPromptLoading),
      run: () => attach.onMagicPrompt?.()
    });
  }
  if (attach?.showUndoMagicPrompt) {
    attachRows.push({
      id: 'attach-undo-magic',
      label: t('chatActions.undoMagicPrompt', 'Undo magic prompt'),
      icon: 'arrowLeft',
      kind: 'action',
      disabled,
      run: () => attach.onUndoMagicPrompt?.()
    });
  }
  sections.push({
    id: 'attach',
    label: t('commandMenu.sections.attach', 'Attach'),
    rows: attachRows
  });

  // 2. Tools and integrations
  const toolRows = [];
  if (tools?.websearch?.available) {
    toolRows.push({
      id: 'tool-websearch',
      label: t('websearch.toggleLabel', 'Web Search'),
      logoRow: { kind: 'websearch' },
      kind: 'toggle',
      checked: Boolean(tools.websearch.enabled),
      disabled,
      run: () => tools.websearch.onChange(!tools.websearch.enabled)
    });
  }
  if (tools?.subAgents?.available) {
    toolRows.push({
      id: 'tool-sub-agents',
      label: t('chat.subAgent.switch.label', 'Sub-agents'),
      description: t(
        'chat.subAgent.switch.description',
        'Let iHub hand parts of the work to sub-agents'
      ),
      icon: 'user-group',
      kind: 'toggle',
      checked: Boolean(tools.subAgents.enabled),
      disabled,
      run: () => tools.subAgents.onChange(!tools.subAgents.enabled)
    });
  }
  const pickerRows = Array.isArray(tools?.rows) ? tools.rows : [];
  const toggleable =
    Array.isArray(tools?.enabledTools) && typeof tools?.onEnabledToolsChange === 'function';
  for (const row of pickerRows) {
    if (needsConnect(row)) {
      const canConnect = Boolean(row.connection?.connectable && tools.onConnect);
      toolRows.push({
        id: `tool-connect-${row.id}`,
        label: t('commandMenu.connect', 'Connect {{name}}', { name: row.name }),
        description: row.description,
        logoRow: row,
        kind: 'action',
        disabled: disabled || !canConnect,
        run: () => tools.onConnect(row),
        failedText: t('integrationPicker.connectFailed', 'The sign-in could not be started.')
      });
      continue;
    }
    const on = isRowOn(row, tools.enabledTools);
    toolRows.push({
      id: `tool-${row.id}`,
      label: row.name,
      description: row.description,
      logoRow: row,
      kind: 'toggle',
      checked: on,
      disabled: disabled || !toggleable || row.connection?.status === 'unavailable',
      run: () => tools.onEnabledToolsChange(setRowOn(pickerRows, tools.enabledTools, row.id, !on))
    });
  }
  if (tools?.hasMore && !filtering) {
    toolRows.push({
      id: 'tool-more',
      label: t('commandMenu.integrationSettings', 'Scopes and more settings'),
      icon: 'adjustments-vertical',
      kind: 'drill',
      panel: 'integrations'
    });
  }
  sections.push({
    id: 'tools',
    label: t('commandMenu.sections.tools', 'Tools and integrations'),
    rows: toolRows
  });

  // 3. Message context
  sections.push({
    id: 'context',
    label: t('commandMenu.sections.context', 'Message context'),
    rows: (context || []).map(toggle => ({
      id: `context-${toggle.key}`,
      label: toggle.label,
      description: toggle.description,
      icon: 'document-text',
      kind: 'toggle',
      checked: Boolean(toggle.enabled),
      run: () => toggle.onChange(!toggle.enabled)
    }))
  });

  // 4 and 5. Prompts and skills
  const listSection = (id, label, items, allLabel) => {
    const all = items.map(item => itemRow(item, onPick));
    if (filtering) {
      return { id, label, rows: filterRows(all, query).slice(0, FILTERED_LIMIT) };
    }
    const rows = all.slice(0, ROOT_PROMPT_LIMIT);
    if (all.length > ROOT_PROMPT_LIMIT) {
      rows.push({
        id: `${id}-all`,
        label: allLabel(all.length),
        icon: 'list',
        kind: 'drill',
        panel: id
      });
    }
    return { id, label, rows };
  };
  sections.push(
    listSection('prompts', t('commandMenu.sections.prompts', 'Prompts'), prompts, count =>
      t('commandMenu.allPrompts', 'All prompts ({{count}})', { count })
    )
  );
  sections.push(
    listSection('skills', t('commandMenu.sections.skills', 'Skills'), skills, count =>
      t('commandMenu.allSkills', 'All skills ({{count}})', { count })
    )
  );

  return sections
    .map(section =>
      section.id === 'prompts' || section.id === 'skills' || !filtering
        ? section
        : { ...section, rows: filterRows(section.rows, query) }
    )
    .filter(section => section.rows.length > 0);
}

/**
 * The rows of a drill-in list (all prompts or all skills), filtered.
 *
 * @param {Object} input
 * @param {(key: string, fallback: string) => string} input.t
 * @param {'prompts'|'skills'} input.panel
 * @param {Object[]} input.prompts
 * @param {Object[]} input.skills
 * @param {string} [input.query='']
 * @param {(item: Object) => *} input.onPick
 * @returns {CommandSection[]} One section
 */
export function buildPanelSections({ t, panel, prompts, skills, query = '', onPick }) {
  const items = panel === 'skills' ? skills : prompts;
  const rows = items.map(item => itemRow(item, onPick));
  return [
    {
      id: panel,
      label:
        panel === 'skills'
          ? t('commandMenu.sections.skills', 'Skills')
          : t('commandMenu.sections.prompts', 'Prompts'),
      rows: filterRows(rows, query)
    }
  ];
}

/**
 * The command menu's sections for the panel on show, with the prompts and
 * skills loaded while the menu is open (`usePromptSearchItems`, the same items
 * as the `/` search).
 *
 * @param {Object} options
 * @param {boolean} options.isOpen
 * @param {'root'|'prompts'|'skills'|'integrations'} options.panel
 * @param {string} options.query
 * @param {Object} options.attach - See {@link buildCommandMenuSections}
 * @param {Object} options.tools - See {@link buildCommandMenuSections}
 * @param {Object[]} options.context - See {@link buildCommandMenuSections}
 * @param {Object} options.promptSource - `{ appId, appSkills, allowPersonalSkills, skillsEnabled, promptsEnabled }`
 * @param {(item: Object) => *} options.onPick - Uses a prompt or skill
 * @param {boolean} [options.disabled]
 * @returns {{ sections: CommandSection[], promptCount: number, skillCount: number }}
 */
export function useCommandMenuItems({
  isOpen,
  panel,
  query,
  attach,
  tools,
  context,
  promptSource,
  onPick,
  disabled = false
}) {
  const { t } = useTranslation();
  const { searchItems, recordUsage } = usePromptSearchItems({ isOpen, ...promptSource });
  const prompts = useMemo(() => searchItems.filter(item => item._type !== 'skill'), [searchItems]);
  const skills = useMemo(() => searchItems.filter(item => item._type === 'skill'), [searchItems]);

  const pick = async item => {
    const used = await onPick(item);
    if (item._type !== 'skill' && used !== false) recordUsage(item.id);
  };

  const sections =
    panel === 'prompts' || panel === 'skills'
      ? buildPanelSections({ t, panel, prompts, skills, query, onPick: pick })
      : panel === 'root'
        ? buildCommandMenuSections({
            t,
            query,
            attach,
            tools,
            context,
            prompts,
            skills,
            onPick: pick,
            disabled
          })
        : [];

  return { sections, promptCount: prompts.length, skillCount: skills.length };
}

export default useCommandMenuItems;
