// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The shipped workflow `parliamentary-answers` from the inquiry to its report
 * on the new engine. iFinder and the model are stand-ins; splitting, reading,
 * checking and the report are the real ones.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { workflowConfigSchema } from '../../validators/workflowConfigSchema.js';
import { createActionStep } from '../../services/workflow/v2/steps/ActionStep.js';
import { createAgentStep } from '../../services/workflow/v2/steps/AgentStep.js';
import { createTextLoader } from '../../services/workflow/v2/steps/FindDocumentsStep.js';
import { answerOfDocument } from '../../services/parliamentaryAnswers/answerDocument.js';
import { chosenDocuments } from '../../services/parliamentaryAnswers/parliamentActions.js';
import { keywordsOf, queriesOf } from '../../services/parliamentaryAnswers/searchQueries.js';
import { plain } from '../../services/parliamentaryAnswers/report.js';
import { runRebuilt, shippedWorkflow } from '../golden/surfaces/lawConsultationRebuilt.js';

const INQUIRY = `Kleine Anfrage
der Abgeordneten Erika Beispiel und der Fraktion Muster

Kontrollen in der Musterbranche

Wir fragen die Bundesregierung:
1. Wie viele Betriebe der Musterbranche wurden im Jahr 2023 kontrolliert?
2. Welche Bußgelder wurden im Jahr 2024 in der Musterbranche verhängt?
3. Wie bewertet die Bundesregierung die Lage der Musterbranche?
`;

const answerText = ({ drs, n, date, question, answer }) =>
  `Drucksache: ${drs}
Frage: ${n}
Datum: ${date}
Titel: Kontrollen in der Musterbranche
Ressort: Musterministerium
FRAGE:
${question}
ANTWORT:
${answer}`;

const DOCUMENTS = {
  'answer-1': answerText({
    drs: '20/90001',
    n: 4,
    date: '2024-02-12',
    question: 'Wie viele Betriebe der Musterbranche wurden im Jahr 2023 kontrolliert?',
    answer: 'Im Jahr 2023 wurden in der Musterbranche 1 234 Betriebe kontrolliert.'
  }),
  'answer-2': answerText({
    drs: '20/90002',
    n: 7,
    date: '2024-03-01',
    question: 'Welche Bußgelder wurden im Jahr 2023 in der Musterbranche verhängt?',
    answer:
      'Im Jahr 2023 wurden in der Musterbranche Bußgelder in Höhe von 5,6 Mio. Euro festgesetzt.'
  })
};

const draftOf = ({ sentences = [], ministry = [] }) =>
  JSON.stringify({
    status: sentences.length ? 'teilweise' : 'nur_ressort',
    sentences: sentences.map(([text, src, quote]) => ({ text, src: [src], quote: [quote] })),
    figures: [],
    ministry,
    conflicts: [],
    reuse: null
  });

/** The source the material gives a paper, such as `S2`. */
const idIn = (material, drs) => new RegExp(`id="(S\\d)" drucksache="${drs}"`).exec(material)?.[1];

/** A model that drafts from its material, with one wrong year on its first try. */
function model({ drafts = [] } = {}) {
  const calls = [];
  return {
    calls,
    async runSegment(runId, spec) {
      calls.push(spec);
      const ok = text => ({ status: 'ok', runId, text });
      if (spec.stepId === 'rank') return ok('{"best":["answer-2","no-such-document"]}');
      const { material, firstDraft } = spec.values;
      if (material.includes('1. Wie viele')) {
        const quote = 'Im Jahr 2023 wurden in der Musterbranche 1 234 Betriebe kontrolliert.';
        return ok(draftOf({ sentences: [[quote, idIn(material, '20/90001'), quote]] }));
      }
      if (material.includes('2. Welche Bußgelder')) {
        const quote =
          'Im Jahr 2023 wurden in der Musterbranche Bußgelder in Höhe von 5,6 Mio. Euro festgesetzt.';
        const text = firstDraft ? quote : quote.replace('2023', '2024');
        return ok(draftOf({ sentences: [[text, idIn(material, '20/90002'), quote]] }));
      }
      return ok(drafts[0] ?? draftOf({ ministry: [{ what: 'Bewertung der heutigen Lage' }] }));
    }
  };
}

function ifinder({ broken = [] } = {}) {
  const searches = [];
  return {
    searches,
    async search({ query, from = 0, profile, filters }) {
      searches.push({ query, profile, filters });
      const results = Object.keys(DOCUMENTS).map(id => ({
        id,
        title: `Treffer ${id}`,
        deepLink: `https://ifinder.invalid/${id}`,
        teasers: ['Musterbranche']
      }));
      return { results: from === 0 ? results : [], totalFound: results.length };
    },
    async content({ documentId, profile }) {
      assert.equal(profile, 'answers');
      if (broken.includes(documentId)) throw new Error('gone');
      return { text: DOCUMENTS[documentId] };
    }
  };
}

async function run({ runService = model(), source = ifinder(), inquiry = INQUIRY } = {}) {
  const result = await runRebuilt({
    workflow: shippedWorkflow('parliamentary-answers'),
    startData: {
      inquiry: [{ fileName: 'anfrage.txt', fileType: 'text/plain', content: inquiry }],
      profile: 'answers',
      filters: ['type:answer']
    },
    runService,
    source,
    executors: {
      'agent-step': createAgentStep({ runService }),
      action: createActionStep({ loadText: createTextLoader({ ifinder: source }) })
    }
  });
  return { ...result, runService, source };
}

describe('parliamentary-answers', () => {
  it('is a valid workflow', () => {
    const parsed = workflowConfigSchema.safeParse(shippedWorkflow('parliamentary-answers'));
    assert.equal(parsed.success, true, JSON.stringify(parsed.error?.issues));
  });

  it('drafts every question, with a source for each figure', async () => {
    const { state, report, runService, source } = await run();
    assert.equal(state.status, 'completed', JSON.stringify(state.error));
    assert.match(report, /^# Antwortentwurf: Kontrollen in der Musterbranche/);
    assert.match(report, /Entwurf, nicht abgestimmt/);
    assert.match(report, /## Frage 1[\s\S]*1 234 Betriebe kontrolliert/);
    assert.match(report, /\[Drucksache 20\/90001, Frage 4 \(12\. Februar 2024\)\]\(https:/);
    assert.match(report, /## Frage 3[\s\S]*Bewertung der heutigen Lage/);
    // The search runs in the profile and filters of the start.
    assert.ok(source.searches.every(({ profile }) => profile === 'answers'));
    assert.deepEqual(source.searches[0].filters, ['type:answer']);
    // The document the model chose comes first.
    const first = runService.calls.find(call => call.stepId === 'draft').values.material;
    assert.equal(idIn(first, '20/90002'), 'S1');
  });

  it('sends a sentence with the wrong year back once and keeps the corrected one', async () => {
    const { report, runService } = await run();
    const second = runService.calls.filter(
      call => call.stepId === 'draft' && call.values.material.includes('2. Welche Bußgelder')
    );
    assert.equal(second.length, 2);
    assert.match(second[1].values.objections, /Satz 1/);
    assert.match(report, /Im Jahr 2023 wurden in der Musterbranche Bußgelder/);
    assert.doesNotMatch(report, /Im Jahr 2024 wurden/);
    // The year that was asked for is left to the ministry.
    assert.match(report, /## Frage 2[\s\S]*### Nur das Haus kann ergänzen[\s\S]*2024/);
  });

  it('strikes a figure that stays wrong', async () => {
    const quote = 'Im Jahr 2023 wurden in der Musterbranche 1 234 Betriebe kontrolliert.';
    const wrong = draftOf({ sentences: [[quote.replace('1 234', '1 243'), 'S2', quote]] });
    const { report } = await run({ runService: model({ drafts: [wrong] }) });
    const part = report.slice(report.indexOf('## Frage 3'));
    assert.match(part, /### Gestrichene Sätze[\s\S]*~~.*1 243/);
    const draft = part.slice(part.indexOf('### Entwurf'), part.indexOf('### Nur das Haus'));
    assert.doesNotMatch(draft, /1 243/);
  });

  it('reports a question it could not draft and goes on with the others', async () => {
    const { state, report } = await run({ runService: model({ drafts: ['no draft'] }) });
    assert.equal(state.status, 'completed');
    assert.match(report, /\| 3 \| kein Entwurf \|/);
    assert.match(report, /1 234 Betriebe/);
  });

  it('passes over a document that cannot be read, and says so', async () => {
    const { report } = await run({ source: ifinder({ broken: ['answer-2'] }) });
    assert.match(report, /1 weitere Treffer konnten nicht gelesen werden/);
    assert.match(report, /1 234 Betriebe/);
  });

  it('does not take a failing iFinder for a question without earlier answers', async () => {
    const { report } = await run({ source: ifinder({ broken: ['answer-1', 'answer-2'] }) });
    assert.match(report, /\| 1 \| kein Entwurf \|/);
  });

  it('stops when the file holds no question', async () => {
    const { state } = await run({ inquiry: ' ' });
    assert.equal(state.status, 'failed');
    assert.equal(state.steps.split.error.code, 'STEP_INPUT_MISSING');
  });
});

describe('reading and searching', () => {
  it('reads a labelled answer, and any other document as a whole', () => {
    const labelled = answerOfDocument({ text: DOCUMENTS['answer-1'], title: 'x' });
    assert.deepEqual(
      { drs: labelled.drs, n: labelled.n, date: labelled.date, whole: labelled.whole },
      { drs: '20/90001', n: '4', date: '2024-02-12', whole: undefined }
    );
    const whole = answerOfDocument({
      title: 'Vermerk',
      text: 'Drucksache 20/90003 vom 3. Mai 2024\nEs wurden 12 Betriebe geprüft.'
    });
    assert.equal(whole.date, '2024-05-03');
    assert.equal(whole.drs, '20/90003');
    assert.equal(whole.whole, true);
    assert.equal(answerOfDocument({ title: 'Ohne Datum', text: 'Text' }), null);
  });

  it('finds the chosen ids in any form of answer', () => {
    const documents = [{ id: 'a' }, { id: 'ab' }, { id: 'c' }];
    const ids = answer => chosenDocuments(answer, documents).map(({ id }) => id);
    assert.deepEqual(ids('{"best":["c","a"]}'), ['c', 'a']);
    assert.deepEqual(ids('Hier: ["ab"]'), ['ab']);
    assert.deepEqual(ids('keine'), []);
  });

  it('leaves the query syntax out of the queries', () => {
    const queries = queriesOf(
      'Wie hoch waren (laut "BMF") die Bußgelder: -x* content:Zoll?',
      'Zoll'
    );
    assert.ok(queries.length > 0);
    for (const query of queries) assert.doesNotMatch(query, /["():*]|(?:^|\s)-/);
    assert.deepEqual(keywordsOf('Welche Bußgelder hat der Zoll verhängt?'), ['Bußgelder', 'Zoll']);
  });

  it('writes text of a document as plain words', () => {
    assert.equal(plain('a | b\n[x](javascript:y)'), 'a \\| b \\[x\\](javascript:y)');
  });
});
