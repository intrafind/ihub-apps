#!/usr/bin/env node

// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Translate a PowerPoint, Word, Excel or PDF file with a model of this installation, and list
 * what a person should look at. For trying the translation on real decks
 * before the app exists; there is no server and no user interface.
 *
 *     node scripts/translate-document.mjs deck.pptx --to=de --model=<id>
 *         [--from=en] [--style="formal, address people with Sie"]
 *         [--out=deck.de.pptx] [--dry-run]
 *
 * `--dry-run` reads the file and prints what it holds, without calling a
 * model. The text goes to the chosen model and nowhere else: requests a
 * provider refuses are not saved for diagnosis, as the server would do.
 *
 * The calls are recorded in the usage reports without a user, so no personal
 * limit applies. The script sends no traces or metrics.
 */
import { open, readFile, realpath, rename, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import {
  formatNumber,
  parseFlags,
  quietServerLog
} from '../server/storage/commands/commandSupport.js';

const USAGE =
  'Usage: node scripts/translate-document.mjs <file.pptx|file.docx|file.xlsx|file.pdf> --to=<language> --model=<id> [--from=<language>] [--style=<text>] [--out=<file>] [--dry-run]';

const LEFT_OUT = {
  charts: 'charts (names of series and categories, or the whole chart)',
  diagrams: 'SmartArt diagrams',
  embedded: 'embedded objects, such as Excel tables',
  pictures: 'pictures (text inside a picture stays)',
  comments: 'slides with comments',
  documentComments: 'comments',
  boundTexts: 'fields filled from somewhere else',
  keptTexts: 'texts that formulas or pivot tables need as they are',
  pivotTables: 'pivot tables',
  altTexts: 'descriptions of pictures for screen readers',
  masterTexts: 'texts in the slide design',
  scannedPages: 'scanned pages',
  unreadableTexts: 'texts the PDF does not let us change',
  formFields: 'form fields',
  signatures: 'signatures (removed: they are not valid for the translation)'
};

const FINDINGS = {
  untranslated: 'not translated, the original stayed',
  formattingLost: 'translated, but formatting inside the text is gone',
  numbersDiffer: 'the numbers are not the same',
  addressDiffers: 'a web or e-mail address changed',
  unchanged: 'came back unchanged',
  textTooLong: 'the text no longer fits its box',
  wordTooWide: 'a word is wider than its box',
  textOffSlide: 'the text runs off the slide',
  sameAsAnother:
    'another text has the same translation, and formulas compare texts; the original stayed',
  textDoesNotFit: 'cannot stand in a list, a formula or a column name; the original stayed',
  textNotSet: 'could not be set in the PDF; the original stayed',
  columnTooNarrow: 'the column is too narrow'
};

/** Bring up what a model call needs: configuration, storage and the key for secrets. */
async function loadInstallation() {
  const { loadJson } = await import('../server/configLoader.js');
  const { bootstrapStorage } = await import('../server/storage/bootstrap.js');
  const { default: tokenStorage } = await import('../server/services/TokenStorageService.js');
  const { default: configCache } = await import('../server/configCache.js');
  await bootstrapStorage((await loadJson('config/platform.json')) || {});
  await tokenStorage.initializeEncryptionKey({ create: false });
  await configCache.initialize();
  const { LLMClient } = await import('../server/services/loop/LLMClient.js');
  const { recordLlmCall } = await import('../server/services/usage/usageRecorder.js');
  const { flushQueue } = await import('../server/services/UsageEventLog.js');
  const recorded = [];
  const llmClient = new LLMClient({
    debugDumps: false,
    usage: { record: call => recorded.push(recordLlmCall(call)) }
  });
  /** Usage is written every few seconds; the command ends before that. */
  const saveUsage = async () => {
    await Promise.all(recorded);
    await flushQueue();
  };
  return { llmClient, saveUsage };
}

const isSameFile = async (a, b) =>
  (await realpath(a)) === (await realpath(b).catch(() => path.resolve(b)));

/** Write the whole file or nothing. Who may read the original may read it, nobody else. */
async function writeWhole(file, data, original) {
  const { mode } = await stat(original);
  const partial = `${file}.${process.pid}.part`;
  // `wx`: never write through a link that somebody put there.
  const handle = await open(partial, 'wx', mode & 0o666);
  try {
    await handle.writeFile(data).finally(() => handle.close());
    await rename(partial, file);
  } catch (error) {
    await rm(partial, { force: true });
    throw error;
  }
}

async function main() {
  const [file, ...rest] = process.argv.slice(2);
  const values = ['to', 'from', 'model', 'style', 'out'];
  const { flags, unknown } = parseFlags(rest, [...values, 'dry-run'], values);
  const isComplete = values.every(name => flags[name] !== true) && flags.to && flags.model;
  if (!file || file.startsWith('--') || unknown.length || !(flags['dry-run'] || isComplete)) {
    console.error(USAGE);
    return 2;
  }
  quietServerLog();

  const { ADAPTERS } = await import('../server/services/translation/engine/adapters.js');
  const { PART_NAMES } = await import('../shared/documentTranslation/translation.js');
  const { dir, name, ext } = path.parse(file);
  const format = ext.slice(1).toLowerCase();
  const adapter = ADAPTERS[format];
  if (!adapter) {
    console.error(`Possible files: ${Object.keys(ADAPTERS).join(', ')}.`);
    return 2;
  }
  const partName = PART_NAMES[format];
  const bytes = await readFile(file);
  const document = await adapter.read(bytes);
  console.log(
    `${formatNumber(document.parts)} ${partName}s, ${formatNumber(document.segments.length)} texts, ${formatNumber(document.words)} words`
  );
  const leftOut = Object.entries(document.leftOut).filter(
    ([kind, count]) => count > 0 && LEFT_OUT[kind]
  );
  if (leftOut.length) console.log('Not translated:');
  for (const [kind, count] of leftOut) console.log(`  ${count} ${LEFT_OUT[kind]}`);
  if (document.leftOut.comparedTexts) {
    console.log('Formulas compare texts: compare their results with the original.');
  }
  if (flags['dry-run']) return 0;

  const out = flags.out || path.join(dir, `${name}.${flags.to}.${format}`);
  if (await isSameFile(file, out)) {
    console.error('--out names the original. Choose another file: the original is never changed.');
    return 2;
  }

  const { translateSegments } = await import('../server/services/translation/translateSegments.js');
  const { createTranslationCall } =
    await import('../server/services/translation/translationCall.js');
  const { llmClient, saveUsage } = await loadInstallation();
  const model = llmClient.findModel(flags.model);
  if (!model) {
    console.error(`There is no enabled model "${flags.model}".`);
    return 2;
  }
  const interrupt = new AbortController();
  process.once('SIGINT', () => interrupt.abort());
  const { translations, findings } = await translateSegments(document.segments, {
    format,
    targetLanguage: flags.to,
    sourceLanguage: flags.from,
    styleNote: flags.style,
    complete: createTranslationCall({ llmClient, model, signal: interrupt.signal }),
    onProgress: ({ done, total }) => console.error(`  ${done} of ${total} texts`)
  }).finally(saveUsage);
  const built = await adapter.build(bytes, translations, { language: flags.to });
  await writeWhole(out, built.buffer, file);

  const found = [...findings, ...built.findings].sort((a, b) => a.part - b.part || a.id - b.id);
  const all = found.filter(({ code }) => code !== 'textSmaller');
  const smaller = found.filter(({ code }) => code === 'textSmaller');
  console.log(`Written: ${out}`);
  console.log(all.length ? `To check (${all.length}):` : 'Nothing found to check.');
  const { plainText } = await import('../shared/documentTranslation/markers.js');
  const sources = new Map(document.segments.map(({ id, source }) => [id, plainText(source)]));
  const placeOf = ({ part, cell }) =>
    document.sheets
      ? `${partName} "${document.sheets[part - 1].name}"${cell ? `, ${cell}` : ''}`
      : `${partName} ${part}`;
  for (const { part, id, code, percent, cell } of all) {
    const used = percent ? ` (${percent} % of the room)` : '';
    console.log(
      `  ${placeOf({ part, cell })}: ${FINDINGS[code]}${used}: "${sources.get(id).slice(0, 60)}"`
    );
  }
  if (smaller.length) console.log(`Made smaller to fit (${smaller.length}):`);
  for (const { part, id, percent } of smaller) {
    console.log(
      `  ${partName} ${part}: ${percent} % of the size: "${sources.get(id).slice(0, 60)}"`
    );
  }
  return 0;
}

try {
  process.exit(await main());
} catch (error) {
  console.error(error?.message || error);
  process.exit(1);
}
