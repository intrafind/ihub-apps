// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Worker thread: repairs one PDF. An upload is untrusted and can be large;
 * `repairInWorker.js` ends the thread when it takes too long.
 *
 * Pictures without words go out as `pictures` messages and come back as
 * `descriptions`, so no file or key of a model is in this thread.
 */
import { parentPort, workerData } from 'node:worker_threads';
import { createScanReader } from '../scanReader.js';
import { changedPages, pageCountOf, picturesOf } from './pagePictures.js';

// The PDF libraries write a line for each damaged object: thousands for some files.
for (const level of ['log', 'info', 'warn', 'error']) console[level] = () => {};

/** Pictures per message: each is up to a few hundred KB. */
const PICTURES_AT_ONCE = 8;

const send = (type, data = {}, transfer = []) =>
  parentPort.postMessage({ type, ...data }, transfer);

/** What was found out about pictures stands in for what the plan says about them. */
function forgetWords(nodes, known) {
  for (const node of nodes) {
    if (known.has(node.id)) delete node.alt;
    if (node.children) forgetWords(node.children, known);
  }
}

async function repair({ bytes, options }) {
  const {
    maxPages,
    askForWords,
    scanBudgetMs = 0,
    plan: givenPlan = null,
    descriptions = [],
    ...rest
  } = options;
  // Null for a file only the engine can open or name the fault of.
  const pages = await pageCountOf(bytes);
  if (pages > maxPages) return send('done', { report: { refused: 'too-many-pages', pages } });

  const [{ repairPdf }, { fontProgram }] = await Promise.all([
    import(workerData.engine),
    import(workerData.fonts).catch(() => ({}))
  ]);
  const words = new Map(descriptions);
  if (givenPlan) forgetWords(givenPlan.children, words);
  // Kept as it is before decorative pictures are taken out, so that a person can take one back.
  let plan = null;
  const describeFigures = async (figures, current) => {
    plan = structuredClone(current);
    const missing = askForWords ? figures.filter(({ id }) => !words.has(id)) : [];
    for (let at = 0; at < missing.length; at += PICTURES_AT_ONCE) {
      const group = missing.slice(at, at + PICTURES_AT_ONCE);
      const pictures = await picturesOf(bytes, group, current);
      if (!pictures.length) continue;
      const answer = new Promise(resolve => parentPort.once('message', resolve));
      send('pictures', {
        pictures,
        language: current.language,
        done: at,
        total: missing.length
      });
      for (const [id, entry] of (await answer).descriptions) words.set(id, entry);
    }
    return words;
  };
  const scans =
    scanBudgetMs > 0
      ? createScanReader({ budgetMs: scanBudgetMs, languageDir: workerData.languageDir })
      : null;
  const result = await repairPdf(bytes, {
    ...rest,
    ...(scans ? { readScan: scans.readScan } : {}),
    ...(givenPlan ? { plan: givenPlan } : {}),
    fontProgram,
    describeFigures,
    onProgress: progress => send('progress', { progress })
  }).finally(() => scans?.close());
  if (!result.bytes) return send('done', { report: result.report });

  send('progress', { progress: { step: 'compare' } });
  const different = await changedPages(bytes, result.bytes);
  const repaired = new Uint8Array(result.bytes);
  return send(
    'done',
    {
      bytes: repaired,
      plan: plan || result.plan,
      reading: result.reading || [],
      language: result.plan.language,
      title: result.plan.title,
      descriptions: [...words],
      report: { ...result.report, different, ...(scans ? { scans: scans.stats } : {}) }
    },
    [repaired.buffer]
  );
}

parentPort.once('message', job =>
  repair(job).catch(error => send('failed', { name: error?.name, message: error?.message }))
);
