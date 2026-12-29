// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { pointer } from '../../ledger.js';
import { OFF, claim, info, lost, settle, settleMany } from './fates.js';
import { isObject, isText, listNames, listOf, textOf } from './values.js';

/**
 * Assistants that call each other.
 *
 * @module shared/switchover/readers/libreChat/team
 */

export function readTeam(context, assistant, main) {
  const agent = main.value;
  const slots = new Map();
  const nameOf = id => context.names.get(id) || id;
  const helper = id => {
    if (!slots.has(id)) {
      slots.set(id, `helper:${assistant.helpers.length}`);
      assistant.helpers.push({ name: nameOf(id), ...(context.names.has(id) && { key: id }) });
    }
    return slots.get(id);
  };
  const own = assistant.key;

  listOf(agent.edges).forEach((edge, index) => {
    if (!isObject(edge)) return;
    const at = `/edges/${index}`;
    const to = [edge.to].flat().filter(isText);
    const from = [edge.from].flat().filter(isText);
    const others = to.filter(id => id !== own);
    const targets = others.length > 0 ? others : from.filter(id => id !== own);
    if (targets.length === 0) {
      settleMany(
        context,
        assistant,
        main,
        Object.keys(edge).map(key => at + pointer(key)),
        lost('Passes work on to itself', 'An iHub app does not start itself again.')
      );
      return;
    }
    const verb =
      edge.edgeType === 'direct' ? 'Always passes its answer on to' : 'Hands questions over to';
    const what = `${verb} ${targets.map(nameOf).join(', ')}`;
    if (Array.isArray(edge.to)) {
      edge.to.forEach((id, i) => {
        if (id !== own && isText(id)) {
          claim(context, assistant, main, `${at}/to/${i}`, helper(id), what, { reference: true });
        }
      });
    }
    for (const key of ['to', 'from', 'edgeType']) {
      claim(context, assistant, main, at + pointer(key), helper(targets[0]), what, {
        reference: true
      });
    }
    const direct = edge.edgeType === 'direct';
    const extras = {
      description: ['when to do it', 'The model read this text to decide when to hand over.'],
      prompt: direct
        ? [
            'text for the next assistant',
            'LibreChat put this text before the work of the next assistant.'
          ]
        : [
            'text about what to hand over',
            'The model read this text to know what to tell the other assistant.'
          ],
      promptKey: ['name of the handed over text', 'A technical name for the handed over text.'],
      excludeResults: [
        'earlier answers',
        edge.excludeResults === true
          ? 'The next assistant did not see the earlier answers.'
          : 'The next assistant saw the earlier answers.'
      ],
      condition: ['condition', 'It decided when the hand-over happened.']
    };
    for (const [key, [label, why]] of Object.entries(extras)) {
      settle(
        context,
        assistant,
        main,
        at + pointer(key),
        lost(
          `${what}: ${label} (${key})`,
          `${why} This tool does not connect the two in iHub.${key === 'prompt' ? ' Keep the text if you want to rebuild it.' : ''}`
        )
      );
    }
  });
  listOf(agent.agent_ids).forEach((id, index) => {
    if (!isText(id)) return;
    claim(
      context,
      assistant,
      main,
      `/agent_ids/${index}`,
      helper(id),
      `Next in its chain (older setting): ${nameOf(id)}`,
      { reference: true }
    );
  });

  const team = agent.subagents;
  if (!isObject(team)) return;
  if (team.enabled !== true && team.graphsEnabled !== true) {
    settle(context, assistant, main, '/subagents', info('Helpers', OFF));
    return;
  }
  listOf(team.agent_ids).forEach((id, index) => {
    if (!isText(id)) return;
    claim(
      context,
      assistant,
      main,
      `/subagents/agent_ids/${index}`,
      helper(id),
      `Uses ${nameOf(id)} as a helper`,
      { reference: true }
    );
  });
  listOf(team.graphs).forEach((graph, index) => {
    if (!isObject(graph)) return;
    const at = `/subagents/graphs/${index}`;
    const members = listOf(graph.agent_ids).map(id => (id === own ? 'itself' : nameOf(id)));
    const what = `Team ${textOf(graph.name) || index + 1}`;
    const why = `An iHub app does not hand work to a team of assistants. Members: ${listNames(members)}. They are imported one by one if they are in the export.`;
    listOf(graph.edges).forEach((edge, i) => {
      settle(
        context,
        assistant,
        main,
        `${at}/edges/${i}/prompt`,
        lost(
          `${what}: prompt of step ${i + 1}`,
          'LibreChat put this text before the next step. Keep it if you want to rebuild the team.'
        )
      );
    });
    settle(context, assistant, main, `${at}/description`, lost(`${what}: description`, why));
    settle(context, assistant, main, at, lost(what, why));
  });
  const switches = {
    enabled: 'It could give parts of its work to helpers.',
    graphsEnabled: 'It could give work to teams of assistants.',
    allowSelf: 'It could start itself again for a part of its work.',
    shareFiles: 'Its helpers got the files of the chat.'
  };
  for (const [key, why] of Object.entries(switches)) {
    settle(
      context,
      assistant,
      main,
      `/subagents/${key}`,
      team[key] === false
        ? info(`Helpers (${key})`, OFF)
        : lost(`Helpers (${key})`, `${why} An iHub app does all of its work itself.`)
    );
  }
}
