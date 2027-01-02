#!/usr/bin/env node
// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Repair PDFs for accessibility from the command line:
 *
 *   node scripts/repair-pdf-accessibility.mjs in.pdf out.pdf [--plan=plan.json] [--save-plan]
 *     [--save-pictures=folder] [--descriptions=descriptions.json] [--no-ocr]
 *
 * Writes `out.pdf` and `out.pdf.json`, the report. A file that is refused gets
 * only the report.
 *
 * `--save-pictures` writes every picture without a description as
 * `<file>-<id>.png`, `<file>-<id>.txt`, the words around it, and
 * `<file>-<id>.labels`, what the file says about a drawing. `--descriptions`
 * takes the words for them: `{ "<id>": { "alt": "…", "confidence": 1 } }`, or
 * `{ "decorative": true }`. An entry with a `kind` is an answer as a model gives
 * it, and is checked as on the server.
 *
 * Scanned pages are read with text recognition, a few seconds each. `--no-ocr`
 * leaves them as pictures.
 */
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { availableParallelism } from 'node:os';
import path from 'node:path';
import { repairPdf } from '../server/services/documents/accessibility/repairPdf.js';

const files = process.argv.slice(2).filter(value => !value.startsWith('--'));
const flags = new Map(
  process.argv
    .slice(2)
    .filter(value => value.startsWith('--'))
    .map(value => value.slice(2).split('='))
);
const [from, to] = files;
if (!from || !to) {
  console.error('Usage: repair-pdf-accessibility.mjs <in.pdf> <out.pdf> [--plan=plan.json]');
  process.exit(2);
}
const { fontProgram } =
  await import('../server/services/documents/accessibility/fontPrograms.js').catch(() => ({}));
const plan = flags.get('plan') ? JSON.parse(await readFile(flags.get('plan'), 'utf8')) : undefined;
const descriptions = flags.get('descriptions')
  ? new Map(
      Object.entries(JSON.parse(await readFile(flags.get('descriptions'), 'utf8'))).map(
        ([id, words]) => [Number(id), words]
      )
    )
  : null;
const source = await readFile(from);
const base = path.basename(from, '.pdf');

/** The words for the pictures; the answers of a model are compared with the file first. */
async function wordsFor(figures, usedPlan, pages) {
  const folder = flags.get('save-pictures');
  const answers = [...(descriptions || [])].filter(([, words]) => words.kind);
  if (!folder && !answers.length) return descriptions;
  const [{ picturesOf }, { labelsText }, { wordsOf }] = await Promise.all([
    import('../server/services/documents/accessibility/service/pagePictures.js'),
    import('../server/services/documents/accessibility/engine/chartFacts.js'),
    import('../server/services/documents/accessibility/service/pictureAnswer.js')
  ]);
  const pictures = await picturesOf(source, figures, usedPlan, pages);
  if (folder) await mkdir(folder, { recursive: true });
  const words = new Map(descriptions || []);
  for (const { id, png, near, facts } of pictures) {
    if (folder) {
      const name = path.join(folder, `${base}-${id}`);
      await writeFile(`${name}.png`, png);
      await writeFile(`${name}.txt`, near);
      const labels = labelsText(facts);
      if (labels) await writeFile(`${name}.labels`, labels);
    }
    if (words.get(id)?.kind) {
      const own = wordsOf(words.get(id), { near, facts, language: usedPlan.language });
      if (own) words.set(id, own);
      else words.delete(id);
    }
  }
  return words;
}

/** Scanned pages that are read side by side. */
const SCANS_AT_ONCE = Math.min(2, availableParallelism());
const scans = flags.has('no-ocr')
  ? null
  : (await import('../server/services/documents/accessibility/scanReader.js')).createScanReader({
      atOnce: SCANS_AT_ONCE
    });
const start = performance.now();
const {
  bytes,
  plan: used,
  reading,
  report
} = await repairPdf(source, {
  fontProgram,
  describeFigures: wordsFor,
  ...(scans ? { readScan: scans.readScan, scansAtOnce: SCANS_AT_ONCE } : {}),
  plan,
  fileName: path.basename(from)
});
await scans?.close();
if (scans?.stats.failed || scans?.stats.stopped) report.scans = scans.stats;
report.milliseconds = Math.round(performance.now() - start);
if (bytes) await writeFile(to, bytes);
await writeFile(`${to}.json`, JSON.stringify(report, null, 2));
if (flags.has('save-reading') && reading) {
  await writeFile(`${to}.reading.json`, JSON.stringify(reading));
}
if (flags.has('save-plan') && used) await writeFile(`${to}.plan.json`, JSON.stringify(used));
console.log(JSON.stringify({ ...report, needsPerson: report.needsPerson.length }));
