// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * What the actions of the workflow `money-finder` calculate (`moneyActions.js`):
 * plain data in, plain data out, so it can run on a thread of its own.
 *
 * Names, amounts and texts of documents go only into the result. Errors name
 * a column or a line, never what stands there.
 *
 * @module services/moneyFinder/calculations
 */
import { add, cents } from '../../../shared/moneyFinder/decimal.js';
import { findMoney } from '../../../shared/moneyFinder/findMoney.js';
import { readIndexes } from '../../../shared/moneyFinder/indexFile.js';
import {
  caseFiles,
  claimsOf,
  investigateText,
  reviewText,
  settleClaims,
  stillOpen
} from '../../../shared/moneyFinder/investigate.js';
import { matchTasks } from '../../../shared/moneyFinder/match.js';
import { readPayments } from '../../../shared/moneyFinder/paymentFile.js';
import { OTHER_KIND } from '../../../shared/moneyFinder/readingSchema.js';
import {
  approvalOf,
  describeCase,
  describeFinding,
  writeReport
} from '../../../shared/moneyFinder/report.js';
import { explain } from '../../../shared/moneyFinder/texts.js';
import { TableError } from '../../../shared/moneyFinder/table.js';
import { verifyFinding } from '../../../shared/moneyFinder/verify.js';

const languageOf = args => (args.language === 'en' ? 'en' : 'de');
const listOf = value => (Array.isArray(value) ? value : value ? [value] : []);
const sumOf = (findings, field) => cents(add(...findings.map(({ amount }) => amount[field])));

/** The uploaded files as the readers take them. */
const filesOf = value =>
  listOf(value).map(file => ({
    name: file.fileName || file.name || 'file',
    content: file.content ?? file.text ?? ''
  }));

/** Run a reader, and turn its error into one in the language of the run. */
function readFile(read, language) {
  try {
    return read();
  } catch (error) {
    if (!(error instanceof TableError)) throw error;
    throw Object.assign(new Error(error.messages[language]), { code: 'STEP_INPUT_INVALID' });
  }
}

const readTables = args => ({
  payments: readFile(() => readPayments(filesOf(args.payments)), languageOf(args)),
  indexes: readFile(() => readIndexes(filesOf(args.indexes)), languageOf(args))
});

function checkFiles(args) {
  const { payments, indexes } = readTables(args);
  return {
    payments: payments.rows.length,
    first: payments.first,
    last: payments.last,
    linesNotRead: payments.unreadable.reduce((sum, file) => sum + file.lines.length, 0),
    indexes: indexes.length
  };
}

/** A document as the report names it. */
const nameOf = (byId, id) => ({ id, title: byId.get(id)?.title ?? id, url: byId.get(id)?.url });

/**
 * The readings of one search and what became of its documents.
 *
 * @param {Object} found - The output of its Find documents step.
 * @param {Object} read - The output of its For each: one Extract data output per document.
 */
function searchResult(found, read) {
  const documents = listOf(found?.documents);
  const byId = new Map(documents.map(document => [document.id, document]));
  const readings = [];
  const cut = [];
  const answered = new Set();
  let other = 0;
  for (const { document, data, cut: part } of listOf(read?.items).flatMap(output =>
    listOf(output?.records)
  )) {
    answered.add(document.id);
    if (data?.kind === OTHER_KIND) {
      other += 1;
      continue;
    }
    readings.push({ ...data, doc: document.id, title: document.title });
    if (part) cut.push({ ...nameOf(byId, document.id), read: part.read, of: part.of });
  }
  const { limit, truncated, perQuery = [] } = found?.coverage ?? {};
  const known = Math.max(0, ...perQuery.map(query => query.total ?? 0));
  return {
    byId,
    readings,
    coverage: {
      found: documents.length,
      // The search says that it was cut, and mostly how many hits there are.
      leftOut: truncated ? Math.max(1, known - limit) : 0,
      other,
      notRead: documents.filter(({ id }) => !answered.has(id)).map(({ id }) => nameOf(byId, id)),
      cut
    }
  };
}

/** Both searches. Every step that asks for them gets the same readings in the same order. */
export function readArchive(args) {
  const agreements = searchResult(args.agreements, args.agreementReadings);
  const billing = searchResult(args.billing, args.billingReadings);
  // A paper both searches found was read twice. When both readings claim it,
  // one is wrong and nobody knows which, so neither counts.
  const billed = new Set(billing.readings.map(({ doc }) => doc));
  const unclear = new Set(agreements.readings.map(({ doc }) => doc).filter(doc => billed.has(doc)));
  const documents = new Map();
  for (const search of [agreements, billing]) {
    search.readings = search.readings.filter(({ doc }) => !unclear.has(doc));
    for (const { doc } of search.readings) documents.set(doc, search.byId.get(doc));
  }
  return {
    agreements,
    billing,
    documents,
    readings: [...agreements.readings, ...billing.readings],
    unclear: [...unclear].map(id => nameOf(agreements.byId, id))
  };
}

/** The input of the matching step: one text per supplier, all of it data for the model. */
function openMatches(args) {
  return {
    tasks: matchTasks(readArchive(args).readings).map(({ id, supplier, papers, bills }) => ({
      id,
      title: supplier ?? id,
      text: JSON.stringify({ papers, bills }, null, 1)
    }))
  };
}

/** The tasks of an Extract data step with the documents' titles as names. */
const recordsOf = output =>
  listOf(output?.records).map(({ document, data, cut }) => ({ ...data, id: document.id, cut }));

/** Everything the rules find, and one file per supplier for the model that looks further. */
function calculate(args, documents) {
  const { payments, indexes } = readTables(args);
  const readArchives = readArchive(args);
  const archive = { documents, payments, indexes };
  const result = findMoney({
    ...archive,
    readings: readArchives.readings,
    matches: recordsOf(args.matches)
  });
  const found = result.findings.length;
  result.findings = result.findings.filter(finding => verifyFinding(finding, archive).ok);
  return {
    ...readArchives,
    archive,
    result,
    unproven: found - result.findings.length,
    ...caseFiles(archive, result.readings, result)
  };
}

const openCases = (args, documents) => ({
  tasks: calculate(args, documents).files.map(file => ({
    id: file.id,
    title: file.supplier ?? file.id,
    text: investigateText(file)
  }))
});

const claimsIn = ({ files, result, archive }, args) =>
  claimsOf(files, result, recordsOf(args.proposals), archive);

/** The input of the second model: every supplier that has at least one claim. */
function openReviews(args, documents) {
  const work = calculate(args, documents);
  const { claims } = claimsIn(work, args);
  return {
    tasks: work.files.flatMap(file => {
      const mine = claims.filter(claim => claim.file === file.id);
      if (!mine.length) return [];
      return [
        { id: file.id, title: file.supplier ?? file.id, text: reviewText(file, mine, explain) }
      ];
    })
  };
}

function find(args, documents) {
  const language = languageOf(args);
  const company = String(args.company ?? '').trim();
  const work = calculate(args, documents);
  const { agreements, billing, unclear, result } = work;
  const { payments } = work.archive;
  const byId = new Map(documents.map(document => [document.id, document]));
  for (const search of [agreements, billing]) {
    const lost = search.readings.filter(({ doc }) => !byId.has(doc));
    search.coverage.read = search.readings.length - lost.length;
    search.coverage.notRead.push(...lost.map(({ doc }) => nameOf(search.byId, doc)));
  }

  const { claims, questions, dropped } = claimsIn(work, args);
  const reviews = recordsOf(args.reviews).flatMap(({ reviews: list }) => listOf(list));
  const settled = settleClaims(claims, reviews, { payments });
  const answers = recordsOf(args.matches);
  const looked = new Set(recordsOf(args.proposals).map(({ id }) => id));
  const notInvestigated = new Set([
    ...work.leftOut,
    ...work.files.filter(({ id }) => !looked.has(id)).map(({ supplier }) => supplier)
  ]);
  // Cut to fit into the file, or cut by the step that asked the model.
  const cutTasks = new Set(
    [...recordsOf(args.proposals), ...recordsOf(args.reviews)]
      .filter(task => task.cut)
      .map(({ id }) => id)
  );
  const seenInPart = new Set(
    work.files.filter(file => file.cut || cutTasks.has(file.id)).map(file => file.supplier)
  );
  const investigated = supplier => !notInvestigated.has(supplier) && !seenInPart.has(supplier);
  const fromRules = stillOpen(result.questions, settled.findings);
  const known = {
    company,
    lang: language,
    documents: byId,
    payments: new Map(payments.rows.map(row => [row.row, row]))
  };
  const problems = new Map();
  for (const { doc } of result.problems) problems.set(doc, (problems.get(doc) ?? 0) + 1);
  const findings = settled.findings.map(finding => describeFinding(finding, known));
  const described = {
    language,
    company,
    findings,
    questions: [
      ...settled.questions,
      ...questions,
      ...fromRules.filter(({ supplier }) => supplier && !investigated(supplier))
    ].map(entry => describeCase(entry, known)),
    // A model saw these notes with the whole file and neither claimed nor asked.
    hints: fromRules
      .filter(({ supplier }) => !supplier || investigated(supplier))
      .map(entry => describeCase(entry, known)),
    cleared: [...settled.cleared, ...result.cleared].map(entry => describeCase(entry, known)),
    opportunities: result.opportunities.map(entry => describeCase(entry, known)),
    totals: { gross: sumOf(findings, 'gross'), worth: sumOf(findings, 'worth') },
    coverage: {
      agreements: agreements.coverage,
      billing: billing.coverage,
      unclear,
      dropped: work.unproven + dropped.length,
      notInvestigated: notInvestigated.size,
      cutFiles: seenInPart.size,
      notMatched: (args.matches?.coverage?.documents ?? 0) - answers.length,
      problemDocuments: [...problems].map(([id, count]) => ({
        ...nameOf(byId, id),
        problems: count
      })),
      payments: {
        rows: payments.rows.length,
        first: payments.first,
        last: payments.last,
        total: payments.total,
        moneyBack: payments.rows.filter(row => row.direction === 'in').length,
        unreadable: payments.unreadable,
        otherCurrency: payments.otherCurrency,
        repeated: payments.repeated,
        withoutSupplier: result.coverage.paymentsWithoutSupplier.length
      }
    }
  };
  return { ...described, ...approvalOf(described) };
}

/** Each takes the values of the step's `with`; those of {@link NEEDS_DOCUMENTS} also the loaded documents. */
export const CALCULATIONS = Object.freeze({
  'money.check-files': checkFiles,
  'money.match-tasks': openMatches,
  'money.open-cases': openCases,
  'money.open-reviews': openReviews,
  'money.find': find,
  'money.report': ({ result, approval }) => writeReport(result, approval)
});

export const NEEDS_DOCUMENTS = Object.freeze([
  'money.open-cases',
  'money.open-reviews',
  'money.find'
]);
