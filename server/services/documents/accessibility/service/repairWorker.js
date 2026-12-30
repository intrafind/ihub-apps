// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Child process: repairs one PDF. An upload is untrusted and can be large;
 * `repairInWorker.js` ends the process when it takes too long, and
 * `repairWatchdog.js` when it needs too much memory.
 *
 * Pictures without words go out as `pictures` messages and come back as
 * `descriptions`, pages to look at as `pages` and `answers`, so no key of a
 * model is in this process.
 */
import { writeFile } from 'node:fs/promises';
import { serialize } from 'node:v8';
import { Worker } from 'node:worker_threads';
import { createScanReader } from '../scanReader.js';
import { pageBlocksOf } from './pageBlocks.js';
import { changedPages, markedPagesOf, pageCountOf, picturesOf } from './pagePictures.js';

// The PDF libraries write a line for each damaged object: thousands for some files.
for (const level of ['log', 'info', 'warn', 'error']) console[level] = () => {};

/** Pictures per message: each is up to a few hundred KB. */
const PICTURES_AT_ONCE = 8;
const PAGES_AT_ONCE = 12;
/** A second text recognition starts only while this share of the memory is free. */
const ROOM_FOR_SCANS = 0.65;
/** Steps during which scans are read, or may still be. */
const BEFORE_SCANS_END = new Set(['read', 'structure', 'recognise']);

// Ctrl+C reaches every process of a terminal. The server decides what ends here.
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => {});
process.on('disconnect', () => process.exit());
// When the machine runs out of memory, Linux ends this process and not the server.
if (process.platform === 'linux') {
  writeFile('/proc/self/oom_score_adj', '1000').catch(() => {});
}

const send = (type, data = {}) => process.send({ type, ...data });
/** The answer goes into the memory of the server: a small file must not fill it. */
function sendResult(result, maxBytes) {
  if (serialize(result).length > maxBytes) {
    return send('failed', { name: 'ResultTooLarge' });
  }
  return send('done', result);
}

/** Asks the server, and waits for its answer. */
async function ask(type, data) {
  const answer = new Promise(resolve => process.once('message', resolve));
  send(type, data);
  return answer;
}

/** What was found out about pictures stands in for what the plan says about them. */
function forgetWords(nodes, known) {
  for (const node of nodes) {
    if (known.has(node.id)) delete node.alt;
    if (node.children) forgetWords(node.children, known);
  }
}

async function repair({
  bytes,
  options,
  engine,
  fonts,
  languageDir,
  maxMemoryBytes,
  maxResultBytes
}) {
  const {
    maxPages,
    askForWords,
    askForReview,
    scanBudgetMs = 0,
    scansAtOnce = 1,
    plan: givenPlan = null,
    descriptions = [],
    ...rest
  } = options;
  // Null for a file only the engine can open or name the fault of.
  const pages = await pageCountOf(bytes);
  if (pages > maxPages) return send('done', { report: { refused: 'too-many-pages', pages } });

  const [{ repairPdf }, { fontProgram }] = await Promise.all([
    import(engine),
    import(fonts).catch(() => ({}))
  ]);
  const words = new Map(descriptions);
  if (givenPlan) forgetWords(givenPlan.children, words);
  // Kept as it is before decorative pictures are taken out, so that a person can take one back.
  let plan = null;
  const describeFigures = async (figures, current, pages) => {
    plan = structuredClone(current);
    const missing = askForWords ? figures.filter(({ id }) => !words.has(id)) : [];
    for (let at = 0; at < missing.length; at += PICTURES_AT_ONCE) {
      const group = missing.slice(at, at + PICTURES_AT_ONCE);
      const pictures = await picturesOf(bytes, group, current, pages);
      if (!pictures.length) continue;
      const { descriptions: found } = await ask('pictures', {
        pictures,
        language: current.language,
        done: at,
        total: missing.length
      });
      for (const [id, entry] of found) words.set(id, entry);
    }
    return words;
  };
  const reviewPages = async requests => {
    const answers = new Map();
    for (let at = 0; at < requests.length; at += PAGES_AT_ONCE) {
      const group = requests.slice(at, at + PAGES_AT_ONCE);
      send('progress', { progress: { step: 'review', page: at + 1, total: requests.length } });
      const drawn = await markedPagesOf(bytes, group);
      const { answers: found } = await ask('pages', {
        requests: group.map(({ page, text }, index) => ({ page, text, png: drawn[index] }))
      });
      for (const [page, answer] of found) answers.set(page, answer);
    }
    return answers;
  };
  const scans =
    scanBudgetMs > 0
      ? createScanReader({
          budgetMs: scanBudgetMs,
          languageDir,
          atOnce: scansAtOnce,
          hasRoom: () => process.memoryUsage.rss() < (1 - ROOM_FOR_SCANS) * maxMemoryBytes
        })
      : null;
  const result = await repairPdf(bytes, {
    ...rest,
    ...(scans ? { readScan: scans.readScan, scansAtOnce } : {}),
    ...(askForReview ? { reviewPages } : {}),
    ...(givenPlan ? { plan: givenPlan } : {}),
    fontProgram,
    describeFigures,
    onProgress: progress => {
      // The recognition holds some hundred MB, which the writing of a large file needs.
      if (!BEFORE_SCANS_END.has(progress.step)) scans?.close().catch(() => {});
      send('progress', { progress });
    }
  }).finally(() => scans?.close());
  if (!result.bytes) return send('done', { report: result.report });

  const kept = plan || result.plan;
  const blocks = pageBlocksOf(kept, result.pages);
  send('progress', { progress: { step: 'compare' } });
  const different = await changedPages(bytes, result.bytes);
  return sendResult(
    {
      bytes: result.bytes,
      plan: kept,
      blocks,
      reading: result.reading || [],
      language: result.plan.language,
      title: result.plan.title,
      descriptions: [...words],
      report: { ...result.report, different, ...(scans ? { scans: scans.stats } : {}) }
    },
    maxResultBytes
  );
}

process.once('message', job => {
  new Worker(new URL('./repairWatchdog.js', import.meta.url), {
    workerData: { maxBytes: job.maxMemoryBytes, parentPid: process.ppid },
    execArgv: [],
    resourceLimits: { maxOldGenerationSizeMb: 32, maxYoungGenerationSizeMb: 8 }
  });
  repair(job).catch(error => send('failed', { name: error?.name, message: error?.message }));
});
