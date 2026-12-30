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
 * `<file>-<id>.png` and `<file>-<id>.txt`, the words around it. `--descriptions`
 * takes the words for them: `{ "<id>": { "alt": "…", "confidence": 1 } }`, or
 * `{ "decorative": true }`.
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

async function savePictures(figures, usedPlan) {
  const folder = flags.get('save-pictures');
  const { picturesOf } =
    await import('../server/services/documents/accessibility/service/pagePictures.js');
  await mkdir(folder, { recursive: true });
  for (const { id, png, near } of await picturesOf(source, figures, usedPlan)) {
    await writeFile(path.join(folder, `${base}-${id}.png`), png);
    await writeFile(path.join(folder, `${base}-${id}.txt`), near);
  }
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
  describeFigures: async (figures, usedPlan) => {
    if (flags.get('save-pictures')) await savePictures(figures, usedPlan);
    return descriptions;
  },
  ...(scans ? { readScan: scans.readScan, scansAtOnce: SCANS_AT_ONCE } : {}),
  plan,
  fileName: path.basename(from)
});
await scans?.close();
if (scans?.stats.failed) report.scans = scans.stats;
report.milliseconds = Math.round(performance.now() - start);
if (bytes) await writeFile(to, bytes);
await writeFile(`${to}.json`, JSON.stringify(report, null, 2));
if (flags.has('save-reading') && reading) {
  await writeFile(`${to}.reading.json`, JSON.stringify(reading));
}
if (flags.has('save-plan') && used) await writeFile(`${to}.plan.json`, JSON.stringify(used));
console.log(JSON.stringify({ ...report, needsPerson: report.needsPerson.length }));
