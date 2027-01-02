// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Builds projects of about 165,000 tokens with chats about them from two public datasets:
 * GermanQuAD (training split only: its test split is for final checks) and the validation
 * dialogues of MultiDoc2Dial. The same seed gives the same projects.
 */
import fs from 'node:fs';
import path from 'node:path';
import { readParquet, readZipEntry } from './formats.mjs';

const SOURCES = {
  'germanquad-train.parquet':
    'https://huggingface.co/datasets/deepset/germanquad/resolve/refs%2Fconvert%2Fparquet/plain_text/train/0000.parquet',
  'multidoc2dial.zip': 'https://doc2dial.github.io/multidoc2dial/file/multidoc2dial.zip'
};
const ARTICLES_PER_PROJECT = 76;
const DOCS_PER_PROJECT = 12;
const QUESTIONS_PER_CHAT = 5;

/** A small seeded random number generator (0 up to 1). */
export function seeded(seed) {
  let state = seed >>> 0 || 1;
  return () => {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    return (state >>> 0) / 4294967296;
  };
}

export function shuffle(items, random) {
  const out = [...items];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

async function download(cacheDir, name) {
  const file = path.join(cacheDir, name);
  if (!fs.existsSync(file)) {
    console.log(`Downloading ${SOURCES[name]}`);
    const response = await fetch(SOURCES[name]);
    if (!response.ok) throw new Error(`Download failed with HTTP ${response.status}`);
    fs.mkdirSync(cacheDir, { recursive: true });
    fs.writeFileSync(`${file}.part`, Buffer.from(await response.arrayBuffer()));
    fs.renameSync(`${file}.part`, file);
  }
  return fs.readFileSync(file);
}

/** The answer with the words around it, up to the ends of its sentence or 60 characters. */
function answerInContext(context, start, length) {
  const from = Math.max(
    context.lastIndexOf('. ', start) + 1,
    context.lastIndexOf('\n', start) + 1,
    start - 60
  );
  const end = start + length;
  const stops = [context.indexOf('. ', end), context.indexOf('\n', end)].filter(at => at >= 0);
  return context.slice(from, Math.min(...stops, end + 60, context.length)).trim();
}

/** @param {boolean} plain - Without Markdown headings, like the text of many PDF files. */
function germanProject(id, articles, plain, random) {
  const docs = [];
  const chats = [];
  for (let d = 0; d < DOCS_PER_PROJECT; d++) {
    const docId = `doc-${d + 1}`;
    const texts = [];
    for (let a = d; a < articles.length; a += DOCS_PER_PROJECT) {
      const [title, contexts] = articles[a];
      const questions = [];
      texts.push(`${plain ? '' : '# '}${title.replaceAll('_', ' ')}`);
      for (const [context, rows] of contexts) {
        const lines = context.split('\n').slice(1);
        const heading = (_line, marks, text) =>
          plain ? text : `${'#'.repeat(Math.min(marks.length, 4))} ${text}`;
        texts.push(lines.map(line => line.replace(/^(=+)\s*(.*?)\s*=+\s*$/, heading)).join('\n'));
        for (const { question, answer, start } of rows) {
          const evidence = answerInContext(context, start, answer.length);
          questions.push({ question, answer, evidence: [evidence] });
        }
      }
      const mixed = shuffle(questions, random);
      for (let i = 0; i < mixed.length; i += QUESTIONS_PER_CHAT) {
        const turns = mixed.slice(i, i + QUESTIONS_PER_CHAT);
        chats.push({ id: `${title}-${i}`, topic: title, turns });
      }
    }
    docs.push({ id: docId, name: `Handbuch ${d + 1}.docx`, text: texts.join('\n\n') });
  }
  return { id, docs, chats };
}

function germanProjects(file, random) {
  const columns = readParquet(file);
  const articles = new Map();
  columns.context.forEach((context, i) => {
    const title = context.split('\n', 1)[0];
    if (!articles.has(title)) articles.set(title, new Map());
    const contexts = articles.get(title);
    if (!contexts.has(context)) contexts.set(context, []);
    contexts.get(context).push({
      question: columns.question[i].trim(),
      answer: columns['answers.text.list.item'][i],
      start: columns['answers.answer_start.list.item'][i]
    });
  });
  const mixed = shuffle([...articles], random);
  return [false, true].map((plain, i) => {
    const own = mixed.slice(i * ARTICLES_PER_PROJECT, (i + 1) * ARTICLES_PER_PROJECT);
    return germanProject(plain ? 'german-plain' : 'german-headings', own, plain, random);
  });
}

function dialogueDocs(entries) {
  return entries.map(([, doc], i) => {
    const sections = new Map();
    for (const span of Object.values(doc.spans)) {
      const key = `${span.start_sec} ${span.id_sec}`;
      if (!sections.has(key)) sections.set(key, span);
    }
    const parts = [...sections.values()]
      .sort((a, b) => a.start_sec - b.start_sec)
      .filter(span => span.text_sec.trim())
      .map(span => {
        const text = span.text_sec.trim();
        if (!span.id_sec.startsWith('t_')) return text;
        return `${'#'.repeat(Math.min(span.parent_titles.length + 1, 4))} ${text.replace(/\s+/g, ' ')}`;
      });
    return { id: `doc-${i + 1}`, name: doc.title, text: parts.join('\n\n') };
  });
}

function dialogueChat(dialogue, docs) {
  const turns = [];
  dialogue.turns.forEach((turn, i) => {
    if (turn.role === 'user') {
      turns.push({ question: turn.utterance.trim() });
      return;
    }
    const last = turns.at(-1);
    if (!last) return;
    last.reply = [last.reply, turn.utterance].filter(Boolean).join(' ');
    if (dialogue.turns[i - 1].role !== 'user' || turn.da !== 'respond_solution') return;
    const evidence = turn.references
      .filter(reference => reference.label === 'solution')
      .map(reference => docs[reference.doc_id].spans[reference.id_sp].text_sp.trim())
      .filter(Boolean);
    if (evidence.length) Object.assign(last, { evidence, answer: turn.utterance });
  });
  return { id: dialogue.dial_id, topic: dialogue.dial_id, turns };
}

function dialogueProjects(file) {
  const docs = JSON.parse(readZipEntry(file, 'multidoc2dial_doc.json')).doc_data;
  const chats = JSON.parse(readZipEntry(file, 'multidoc2dial_dial_validation.json')).dial_data;
  return Object.entries(docs).map(([domain, own]) => ({
    id: `dialogue-${domain}`,
    docs: dialogueDocs(Object.entries(own)),
    chats: chats[domain].map(dialogue => dialogueChat(dialogue, own))
  }));
}

/**
 * @param {{cacheDir: string, seed: number}} options
 * @returns {Promise<Array<{id: string, docs: Array<{id: string, name: string, text: string}>,
 *   chats: Array<{id: string, topic: string, turns: Array<{question: string, reply?: string,
 *   answer?: string, evidence?: string[]}>}>}>>}
 */
export async function buildProjects({ cacheDir, seed }) {
  const german = await download(cacheDir, 'germanquad-train.parquet');
  const dialogues = await download(cacheDir, 'multidoc2dial.zip');
  return [...germanProjects(german, seeded(seed)), ...dialogueProjects(dialogues)];
}
