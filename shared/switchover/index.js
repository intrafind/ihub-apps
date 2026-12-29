// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { inLanguage, joined, say } from './messages.js';
import { ExportError, openExport } from './exportFiles.js';
import { Ledger } from './ledger.js';
import { copilotStudio } from './readers/copilotStudio.js';
import { customGpt } from './readers/customGpt.js';
import { langdock } from './readers/langdock.js';
import { libreChat } from './readers/libreChat.js';
import { openWebUi } from './readers/openWebUi.js';
import { OPEN_ONCE_ON, SKILLS_ARE_OFF, toIhub } from './toIhub.js';

/**
 * Assistants of other AI products, turned into iHub apps with an account of
 * everything the export held. See `docs/switch-over.md`.
 *
 * @module shared/switchover
 */

/** Their skills are the skills of iHub. Those of a custom GPT become apps, Copilot's are programs. */
const WITH_SKILLS = new Set([openWebUi, libreChat, langdock]);

/** Whether an admin has to add a skill in iHub. The document skills of iHub are optional. */
const isAboutSkill = ({ outcome, why }) =>
  ['lost', 'manual'].includes(outcome) && /(?<!document )\bskills?\b/i.test(why);

/** In the order they are asked. */
export const READERS = [copilotStudio, openWebUi, libreChat, langdock, customGpt];

/** Whether an export of this product is among files another reader left over. */
const isAmong = (reader, files) => (reader.detectSpare || reader.detect).call(reader, files);

/**
 * The files a reader has no use for: it knows nothing in them, or takes them
 * for a file no assistant uses.
 */
function leftBy(reader, files) {
  const ledger = new Ledger();
  reader.read(files, ledger);
  const used = new Set(
    ledger
      .rows()
      .filter(
        ({ unknown, outcome, assistant, path, preview }) =>
          !unknown && preview !== '' && (assistant || path || outcome !== 'lost')
      )
      .map(({ file }) => file)
  );
  return files.paths.filter(path => !used.has(path));
}

/**
 * Which reader gets which files. An upload can hold exports of several
 * products. The first reader that knows one takes what it can use, the next
 * looks at what is left, and what nobody can use goes back to the first. So
 * every file is read by one reader and counted once.
 */
function share(files) {
  const [first, ...others] = READERS.filter(reader => reader.detect(files));
  if (!first) return [];
  if (!others.some(reader => isAmong(reader, files))) return [{ reader: first, files }];
  const parts = [];
  let left = files.paths;
  for (const reader of [first, ...others]) {
    const rest = files.only(left);
    if (parts.length > 0 && !isAmong(reader, rest)) continue;
    const spare = new Set(leftBy(reader, rest));
    if (spare.size === left.length) continue;
    parts.push({ reader, paths: left.filter(path => !spare.has(path)) });
    left = [...spare];
  }
  if (parts.length < 2) return [{ reader: parts[0]?.reader ?? first, files }];
  parts[0].paths.push(...left);
  // In the order of the upload, as a reader on its own gets them.
  const inOrder = own => files.paths.filter(path => own.includes(path));
  return parts.map(({ reader, paths }) => ({ reader, files: files.only(inOrder(paths)) }));
}

const add = (one, other) =>
  Object.fromEntries(Object.entries(one).map(([key, count]) => [key, count + other[key]]));

/**
 * @param {{name: string, bytes: Uint8Array}[]} uploads
 * @param {object} options
 * @param {object} options.JSZip
 * @param {object} options.yaml - `js-yaml`.
 * @param {string} [options.language='en'] - The language the texts are stored under.
 * @param {Iterable<string>} [options.appIds] - App IDs in use.
 * @param {Iterable<string>} [options.integrationIds] - Integration IDs in use.
 * @param {Record<string, string>} [options.models] - Old model name → iHub model ID.
 * @returns {Promise<{product: string, label: string, assistants: object[], report: object[], totals: object}>}
 *   `product` is that of the first export in the upload, `label` names all;
 *   each assistant has its own `product`.
 */
export async function convertExport(uploads, options) {
  const files = await openExport(uploads, options);
  const parts = share(files);
  // A reader takes what it cannot parse for a damaged file. Too large is another matter.
  files.assertRoom();
  if (parts.length === 0) {
    throw new ExportError(
      'unknownFormat',
      `This is not an export this importer knows. It reads: ${READERS.map(r => r.label).join(', ')}. ${inLanguage(customGpt.help(files), 'en')}`
    );
  }
  const shared = {
    language: options.language || 'en',
    parse: text => files.parseYaml(text),
    appIds: new Set(options.appIds || []),
    integrationIds: new Set(options.integrationIds || []),
    models: options.models || {}
  };
  const assistants = [];
  const report = [];
  let saidSkills = false;
  let totals;
  for (const { reader, files: own } of parts) {
    const ledger = new Ledger();
    const read = reader.read(own, ledger);
    files.assertRoom();
    if (read.length > 0 && assistants.length === 0) ledger.note(OPEN_ONCE_ON);
    const names = new Map(read.map(({ key, name }) => [key, name]));
    // Two products can use one key. The report and the import tell assistants apart by it.
    const keys = new Map();
    for (const { key } of read) {
      const taken = assistants.some(assistant => assistant.key === key);
      keys.set(key, taken ? `${reader.id}:${key}` : key);
    }
    for (const assistant of read) {
      const made = toIhub(assistant, ledger, shared);
      assistants.push({ ...made, key: keys.get(made.key) });
    }
    if (!saidSkills && WITH_SKILLS.has(reader) && ledger.rows().some(isAboutSkill)) {
      ledger.note(SKILLS_ARE_OFF);
      saidSkills = true;
    }
    if (parts.length > 1) {
      ledger.note({
        what: say`Export of ${reader.label}`,
        outcome: 'info',
        why: say`The upload holds exports of ${joined(
          parts.map(part => part.reader.label),
          say` and `
        )}. Each was read on its own. These files were read as ${reader.label}: ${own.paths.join(', ')}.`
      });
    }
    for (const line of ledger.lines()) {
      report.push({
        ...line,
        assistant: keys.get(line.assistant) ?? line.assistant,
        assistantName: names.get(line.assistant) || ''
      });
    }
    const sums = ledger.totals();
    totals = totals
      ? {
          ...add({ ...totals, byOutcome: 0 }, { ...sums, byOutcome: 0 }),
          byOutcome: add(totals.byOutcome, sums.byOutcome)
        }
      : sums;
  }
  files.assertRoom();
  return {
    product: parts[0].reader.id,
    label: parts.map(({ reader }) => reader.label).join(' + '),
    assistants,
    report,
    totals
  };
}
