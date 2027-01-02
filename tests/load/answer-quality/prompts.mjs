// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The same questions as two prompts each, built by iHub's own planner from this checkout.
 */
import {
  planKnowledgeScope,
  renderExcerptsOfMessage,
  renderProjectsBlock
} from '../../../server/services/knowledge/KnowledgeScopePlanner.js';
import {
  focusesFromMessages,
  focusQueriesFromMessages,
  focusQueryFromMessages
} from '../../../server/services/knowledge/focusQuery.js';
import { setTextReader } from '../../../server/services/knowledge/ItemTextService.js';
import { projectSettings } from '../../../server/services/projects/projectSettings.js';
import { prependProjectExcerpts } from '../../../shared/projectExcerpts.js';
import configCache from '../../../server/configCache.js';
import { seeded, shuffle } from './data.mjs';

/** `platform.projects.excerpts` of the two versions; `current` is what iHub ships. */
export const VERSIONS = {
  current: {},
  passages: { placement: 'message', unit: 'passage', maxSections: 24, minRelativeScore: 0.4 }
};

/** Chats are cut after this many questions, so no prompt grows far beyond the others. */
const MAX_TURNS = 6;
const SEARCH = { threads: 0 };
const INSTRUCTIONS =
  'You are a helpful assistant. Answer the question from the project documents, in the language ' +
  'of the question, briefly and exactly. If the documents do not hold the answer, say so.';

const letters = text =>
  text
    .replaceAll('&lt;', '<')
    .replaceAll('&gt;', '>')
    .replace(/[\s#]+/g, '');

function storedProject({ id, docs }) {
  const items = docs.map(doc => ({
    id: doc.id,
    kind: 'upload',
    name: doc.name,
    storage: 'text',
    status: 'ready',
    pinned: false,
    text: { blobKey: `${id}_${doc.id}__v1`, hash: `${id}_${doc.id}`, chars: doc.text.length },
    provenance: { origin: 'uploaded' }
  }));
  return { id: `prj_${id}`, name: 'Project', items };
}

async function buildPrompt(project, messages, excerpts) {
  const plan = await planKnowledgeScope([{ project, mode: 'relevant', origin: 'app' }], {
    model: { contextWindow: 173000, supportsTools: 'none' },
    settings: projectSettings({ projects: { search: SEARCH, excerpts } }),
    ctx: { user: { id: 'answer-quality' }, language: 'en', purpose: 'chat' },
    question: focusQueryFromMessages(messages),
    questions: focusQueriesFromMessages(messages),
    focuses: focusesFromMessages(messages)
  });
  const chat = messages.map(({ role, content }, index) => {
    const message = { role, content };
    const { text } = renderExcerptsOfMessage(plan, index);
    if (text) prependProjectExcerpts(message, text);
    return { role, content: message.content };
  });
  const system = `${INSTRUCTIONS}\n\nProjects:\n${renderProjectsBlock(plan)}`;
  return {
    messages: [{ role: 'system', content: system }, ...chat],
    excerptTokens: plan.usedTokens
  };
}

/** The last question of a chat that has a known answer, with the chat before it. */
function lastKnownQuestion(chat) {
  const turns = chat.turns.slice(0, MAX_TURNS);
  const at = turns.findLastIndex(turn => turn.evidence);
  if (at < 0) return null;
  const messages = turns.slice(0, at).flatMap(turn => [
    { role: 'user', content: turn.question },
    { role: 'assistant', content: turn.reply || turn.answer || 'OK.' }
  ]);
  return {
    ...turns[at],
    at,
    messages: [...messages, { role: 'user', content: turns[at].question }]
  };
}

/**
 * @param {Awaited<ReturnType<typeof import('./data.mjs').buildProjects>>} projects
 * @param {{perProject: (id: string) => number, seed: number}} options
 * @returns {Promise<Array<Object>>} The projects' questions, evenly mixed, so a run that is
 *   stopped early holds some of each.
 */
export async function buildPairs(projects, { perProject, seed }) {
  configCache.setCacheEntry('config/platform.json', { projects: { search: SEARCH } });
  const placed = [];
  for (const source of projects) {
    const texts = new Map(source.docs.map(doc => [doc.id, doc.text]));
    setTextReader(async (_project, item) => texts.get(item.id));
    const project = storedProject(source);
    const wanted = perProject(source.id);
    let count = 0;
    for (const chat of shuffle(source.chats, seeded(seed))) {
      if (count >= wanted) break;
      const asked = lastKnownQuestion(chat);
      if (!asked) continue;
      const pair = {
        id: `${source.id}/${chat.id}/${asked.at}`,
        set: source.id,
        topic: chat.topic,
        question: asked.question,
        knownAnswer: asked.answer,
        evidence: asked.evidence,
        history: asked.messages.slice(0, -1),
        prompts: {}
      };
      for (const [version, excerpts] of Object.entries(VERSIONS)) {
        const prompt = await buildPrompt(project, asked.messages, excerpts);
        const sent = letters(
          prompt.messages.map(m => (m.role === 'assistant' ? '' : m.content)).join('\n')
        );
        prompt.evidenceSent = asked.evidence.every(text => sent.includes(letters(text)));
        pair.prompts[version] = prompt;
      }
      placed.push([count++ / wanted, pair]);
    }
  }
  return placed.sort((a, b) => a[0] - b[0]).map(([, pair]) => pair);
}
