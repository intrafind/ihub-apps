// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { getLocalizedContent } from '../../../utils/localizeContent';

/** What the filter of the page shows. */
export const SHOW = Object.freeze(['all', 'agents', 'workflows']);

/**
 * One row of the shared list.
 *
 * @typedef {Object} CatalogEntry
 * @property {'agent'|'personal'|'workflow'} kind - An agent, a workflow a person
 *   built, or one an administrator published.
 * @property {string} id
 * @property {'yours'|'shared'|'provided'} section - Whose it is, seen from the viewer.
 * @property {string} name
 * @property {string} text - What a search looks through.
 * @property {boolean} [needsYou] - Comes first in its section.
 * @property {Object} item - The agent or workflow as the server sent it.
 */

const textOf = (...parts) => parts.filter(Boolean).join(' ').toLowerCase();

function agentSection(agent) {
  // Someone who only reads the chats of an agent's own identity finds it with the provided ones.
  if (agent.access === 'provided' || agent.access === 'chatAccess') return 'provided';
  return agent.access === 'use' ? 'shared' : 'yours';
}

/**
 * The agents and workflows of a person as one list.
 *
 * @param {Object} sources
 * @param {Object[]} [sources.agents] - From `/api/agents`.
 * @param {Object[]} [sources.personal] - From `/api/user-workflows`.
 * @param {Object[]} [sources.workflows] - From `/api/workflows`.
 * @param {string} language
 * @returns {CatalogEntry[]}
 */
export function catalogEntries({ agents = [], personal = [], workflows = [] }, language) {
  const workflowEntry = (kind, section) => item => {
    const name = getLocalizedContent(item.name, language) || item.id;
    const description = getLocalizedContent(item.description, language);
    return {
      kind,
      id: item.id,
      section: section(item),
      name,
      text: textOf(name, description, item.id),
      item
    };
  };
  return [
    ...agents.map(item => ({
      kind: 'agent',
      id: item.id,
      section: agentSection(item),
      name: item.name,
      text: textOf(item.name, item.goal),
      needsYou: item.activity?.needsYou > 0,
      item
    })),
    ...personal.map(
      workflowEntry('personal', item => (item.scope === 'shared' ? 'shared' : 'yours'))
    ),
    ...workflows.map(workflowEntry('workflow', () => 'provided'))
  ];
}

/**
 * The sections of the list: favorites, what was used last, then everything by
 * whose it is. An empty section is left out; while searching there is one
 * section with the matches (every word of the query, in any case).
 *
 * @param {CatalogEntry[]} entries
 * @param {Object} options
 * @param {'all'|'agents'|'workflows'} options.show
 * @param {string} options.query
 * @param {string[]} options.favorites - Favorite ids.
 * @param {string[]} options.recentIds - Recently used ids, newest first.
 * @param {string} options.language
 * @returns {Array<{id: 'favorites'|'recent'|'yours'|'shared'|'provided'|'matches', entries: CatalogEntry[]}>}
 */
export function catalogSections(entries, { show, query, favorites, recentIds, language }) {
  const shown = entries
    .filter(entry => show === 'all' || (entry.kind === 'agent') === (show === 'agents'))
    .sort(
      (a, b) =>
        Number(Boolean(b.needsYou)) - Number(Boolean(a.needsYou)) ||
        a.name.localeCompare(b.name, language)
    );
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length > 0) {
    return [
      {
        id: 'matches',
        entries: shown.filter(entry => words.every(word => entry.text.includes(word)))
      }
    ];
  }
  const byId = new Map(shown.map(entry => [entry.id, entry]));
  const favoriteIds = new Set(favorites);
  const of = section => shown.filter(entry => entry.section === section);
  return [
    { id: 'favorites', entries: shown.filter(entry => favoriteIds.has(entry.id)) },
    {
      id: 'recent',
      entries: recentIds
        .filter(id => !favoriteIds.has(id))
        .map(id => byId.get(id))
        .filter(Boolean)
    },
    { id: 'yours', entries: of('yours') },
    { id: 'shared', entries: of('shared') },
    { id: 'provided', entries: of('provided') }
  ].filter(section => section.entries.length > 0);
}
