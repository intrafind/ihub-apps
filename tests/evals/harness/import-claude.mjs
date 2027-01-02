// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Turns chats of a Claude data export (Settings → Privacy → Export data) into own
 * tasks and a lane with the answers the Claude app gave, so that nobody has to ask
 * again by hand. Only the first question of a chat and its first answer are used.
 * The result holds private chats: keep it outside the repository.
 *
 *   node tests/evals/harness/import-claude.mjs --export conversations.json
 *     --pick pick.json --out <folder>
 *
 * `pick.json` is a list of `{ uuid, kind, split, rubric? }`; each `split` becomes the
 * task file `<out>/<split>.json`. The answers go to `<out>/report/claude-app/`.
 */

import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const RUBRIC =
  'Good: answers the question that was asked, first thing and in its language; facts, prices and dates are right and, where they change, backed by sources; says what it does not know; as long as the question deserves. Bad: a wrong or made-up fact, a missed part of the question, advice nobody can act on, length without content.';

const textOf = message =>
  message.content
    .filter(block => block.type === 'text')
    .map(block => block.text)
    .join('\n\n')
    .trim();

/** What a tool returned, as text. */
const resultText = content =>
  typeof content === 'string'
    ? content
    : (Array.isArray(content) ? content : [])
        .map(part => part?.text ?? '')
        .filter(Boolean)
        .join('\n');

/** The steps of an answer: reasoning (the app exports summaries of it), calls, results. */
export function stepsOf(message) {
  return message.content.flatMap(block => {
    if (block.type === 'thinking') {
      const text = block.thinking || (block.summaries ?? []).map(entry => entry.summary).join('\n');
      return text ? [{ kind: 'thought', text }] : [];
    }
    if (block.type === 'tool_use') {
      return [{ kind: 'call', tool: block.name, args: block.input }];
    }
    if (block.type === 'tool_result') {
      return [{ kind: 'result', text: resultText(block.content).slice(0, 4000) }];
    }
    return block.type === 'text' ? [{ kind: 'text', text: block.text }] : [];
  });
}

/** How long the answer took. An answer that was touched again hours later counts from its start. */
function secondsOf(question, answer) {
  const since = time => (Date.parse(time) - Date.parse(question.created_at)) / 1000;
  const updated = since(answer.updated_at);
  return updated < 6 * 3600 || !answer.created_at ? updated : since(answer.created_at);
}

/** Reports and files the app wrote next to the chat. */
export function filesOf(message) {
  return message.content
    .filter(
      block =>
        block.type === 'tool_use' &&
        block.name === 'artifacts' &&
        typeof block.input?.content === 'string'
    )
    .map(({ input }) => ({
      name: `${input.title || 'report'}.md`,
      bytes: Buffer.byteLength(input.content),
      text: input.content
    }));
}

/**
 * @param {Object} chat - one conversation of the export
 * @param {{kind: string, rubric?: string}} pick
 * @returns {{task: Object, record: Object}|null} null when the chat has no written answer
 */
export function importChat(chat, pick) {
  const messages = chat.chat_messages ?? [];
  const asked = messages.findIndex(message => message.sender === 'human');
  const question = messages[asked];
  const answer = messages.slice(asked + 1).find(message => message.sender === 'assistant');
  if (!question || !answer || !textOf(answer)) return null;
  const prompt = textOf(question);
  const day = question.created_at.slice(0, 10);
  const steps = stepsOf(answer);
  const task = {
    kind: pick.kind,
    language: pick.language ?? 'de',
    prompt,
    rubric: `${pick.rubric ?? RUBRIC} The question was first asked on ${day}: a result may describe the state of that day, so a fact that changed later is not a mistake. A result may know who asked; that alone wins nothing.`
  };
  const record = {
    task: `${pick.kind}-own`,
    kind: pick.kind,
    split: 'own',
    lane: 'claude-app',
    attempt: 1,
    startedAt: question.created_at,
    prompt,
    harness: 'Claude app (export)',
    model: null,
    tools: [...new Set(steps.filter(step => step.kind === 'call').map(step => step.tool))],
    answer: textOf(answer),
    files: filesOf(answer),
    steps,
    usage: null,
    seconds: secondsOf(question, answer),
    checks: { score: null, results: [] }
  };
  return { task, record };
}

function main() {
  const option = name => process.argv[process.argv.indexOf(`--${name}`) + 1];
  const chats = new Map(
    JSON.parse(fs.readFileSync(option('export'), 'utf8')).map(chat => [chat.uuid, chat])
  );
  const out = option('out');
  const lane = path.join(out, 'report', 'claude-app');
  fs.mkdirSync(lane, { recursive: true });
  const splits = {};
  const picks = JSON.parse(fs.readFileSync(option('pick'), 'utf8'));
  // A task and its answer are found by the kind, in whichever split it is.
  const kinds = picks.map(pick => pick.kind);
  const twice = kinds.filter((kind, i) => kinds.indexOf(kind) !== i);
  if (twice.length > 0) throw new Error(`Each kind once, in all splits: ${twice.join(', ')}`);
  for (const pick of picks) {
    const imported = importChat(chats.get(pick.uuid) ?? {}, pick);
    if (!imported) {
      console.log(`${pick.kind}: no written answer in the export, left out`);
      continue;
    }
    (splits[pick.split] ??= []).push(imported.task);
    fs.writeFileSync(
      path.join(lane, `${imported.record.task}.1.json`),
      JSON.stringify(imported.record, null, 2)
    );
  }
  for (const [split, tasks] of Object.entries(splits)) {
    fs.writeFileSync(path.join(out, `${split}.json`), JSON.stringify(tasks, null, 2));
    console.log(`${split}: ${tasks.length} tasks`);
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) main();
