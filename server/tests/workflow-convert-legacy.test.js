// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The converter from a legacy workflow (`nodes`, `edges`) to a draft of steps
 * (#3774, #3784):
 *
 * - each legacy node type maps to its step, or is named in the report with
 *   what is left to do;
 * - every legacy default converts to a draft the schema takes, and every node
 *   that is not carried over one to one says why;
 * - each note of the report has its English and German text;
 * - the converted "Research with Approval" runs on the new engine: the answer
 *   "approve" writes the summary, "reject" skips it;
 * - the route converts for a content admin only and saves nothing.
 *
 * Run: cd server && node --test tests/workflow-convert-legacy.test.js
 */
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  NODE_OUTCOMES,
  NOTE_TEXTS,
  convertLegacyWorkflow
} from '../services/workflow/v2/convertLegacy.js';
import { workflowConfigSchema } from '../validators/workflowConfigSchema.js';
import { FilesystemStorageProvider } from '../storage/providers/filesystem/index.js';
import { WorkflowStateRepository } from '../services/workflow/WorkflowStateRepository.js';
import { StateManager } from '../services/workflow/StateManager.js';
import { startControllerRun } from '../services/run/controllerRun.js';
import { WorkflowEngineV2 } from '../services/workflow/v2/engine.js';
import { DefinitionStore } from '../services/workflow/v2/DefinitionStore.js';
import { StepStateStore } from '../services/workflow/v2/stepState.js';
import { executorFor } from '../services/workflow/v2/steps/executors.js';
import { createAgentStep } from '../services/workflow/v2/steps/AgentStep.js';
import { registerStepAnswers } from '../services/workflow/v2/questions.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const DEFAULTS = path.join(here, 'fixtures', 'legacy-workflows');
const I18N = path.join(here, '..', '..', 'shared', 'i18n');

const START = {
  id: 'start',
  type: 'start',
  config: { inputVariables: [{ name: 'topic', type: 'string', required: true }] }
};

/** A legacy workflow of `nodes` (Start first) and `edges` given as `[from, to]`. */
function legacy(nodes, edges = []) {
  return {
    id: 'old',
    name: { en: 'Old' },
    nodes: [START, ...nodes],
    edges: edges.map(([source, target, condition], index) => ({
      id: `e${index}`,
      source,
      target,
      ...(condition ? { condition } : {})
    }))
  };
}

function convert(workflow, options) {
  const result = convertLegacyWorkflow(workflow, options);
  const parsed = workflowConfigSchema.safeParse(result.workflow);
  assert.ok(parsed.success, JSON.stringify(parsed.error?.issues?.slice(0, 3)));
  return {
    ...result,
    step: id => result.workflow.steps.find(step => step.id === id),
    entry: id => result.report.find(entry => entry.nodeId === id),
    codes: id => result.report.find(entry => entry.nodeId === id).notes.map(note => note.code)
  };
}

describe('each legacy node becomes its step', () => {
  it('Start keeps its inputs; a type it does not know becomes text', () => {
    const { step, codes } = convert({
      id: 'old',
      nodes: [
        {
          id: 'start',
          type: 'start',
          config: {
            inputVariables: [
              { name: 'topic', type: 'string', required: true },
              { name: 'odd', type: 'color' }
            ]
          }
        }
      ],
      edges: []
    });
    assert.equal(step('start').inputs.topic.type, 'text');
    assert.equal(step('start').inputs.topic.required, true);
    assert.equal(step('start').inputs.odd.type, 'text');
    assert.deepEqual(codes('start'), ['inputType']);
  });

  it('a prompt is an Agent step that reads the Start input by reference', () => {
    const { step, entry, workflow } = convert(
      legacy(
        [
          {
            id: 'write',
            type: 'prompt',
            config: { prompt: 'Write about {{topic}}', outputVariable: 'text' }
          },
          { id: 'end', type: 'end', config: { output: 'text' } }
        ],
        [
          ['start', 'write'],
          ['write', 'end']
        ]
      )
    );
    assert.equal(step('write').kind, 'agent-step');
    assert.equal(step('write').instructions, 'Write about {{topic}}');
    assert.deepEqual(step('write').variables, { topic: { ref: 'input.topic' } });
    assert.deepEqual(step('write').after, ['start']);
    assert.equal(entry('write').outcome, NODE_OUTCOMES.CONVERTED);
    assert.equal(workflow.results.text, 'steps.write.output.text');
    assert.equal(entry('end').outcome, NODE_OUTCOMES.MERGED);
  });

  it('a prompt that searched the web gets the web search tool and says so', () => {
    const { entry, codes, step } = convert(
      legacy(
        [{ id: 'write', type: 'prompt', config: { prompt: 'Hi', webSearch: true } }],
        [['start', 'write']]
      )
    );
    assert.equal(entry('write').outcome, NODE_OUTCOMES.CONVERTED);
    assert.deepEqual(codes('write'), ['webSearch']);
    assert.deepEqual(step('write').tools, ['web-search']);
  });

  it('a question with conditions on its edges asks with options, and each answer gets a Branch', () => {
    const { step, workflow } = convert(
      legacy(
        [
          {
            id: 'ask',
            type: 'human',
            config: {
              message: 'Go on?',
              options: [
                { value: 'yes', label: 'Yes' },
                { value: 'no', label: 'No' }
              ]
            }
          },
          { id: 'go', type: 'prompt', config: { prompt: 'Go' } },
          { id: 'stop', type: 'prompt', config: { prompt: 'Stop' } }
        ],
        [
          ['start', 'ask'],
          ['ask', 'go', { type: 'equals', field: 'response', value: 'yes' }],
          ['ask', 'stop', { type: 'equals', field: 'response', value: 'no' }]
        ]
      )
    );
    assert.equal(step('ask').kind, 'ask-person');
    assert.equal(step('ask').answer, 'choice');
    assert.deepEqual(
      step('ask').options.map(option => option.value),
      ['yes', 'no']
    );
    assert.deepEqual(step('if-go').when, {
      equals: [{ ref: 'steps.ask.output.answer' }, 'yes']
    });
    assert.deepEqual(step('if-go').ifTrue, ['go']);
    assert.deepEqual(step('if-stop').ifTrue, ['stop']);
    const order = workflow.steps.map(entry => entry.id);
    assert.ok(order.indexOf('if-go') < order.indexOf('go'), 'a Branch comes before its arm');
  });

  it('two answers that lead to one step make one Branch, and a type is kept', () => {
    const { step, workflow } = convert(
      legacy(
        [
          {
            id: 'ask',
            type: 'human',
            config: {
              message: 'Publish?',
              options: [
                { value: 'approve', label: 'Approve' },
                { value: 'approve-with-notes', label: 'Approve with notes' },
                { value: 'reject', label: 'Reject' }
              ]
            }
          },
          { id: 'publish', type: 'prompt', config: { prompt: 'Publish' } },
          { id: 'archive', type: 'prompt', config: { prompt: 'Archive' } }
        ],
        [
          ['start', 'ask'],
          ['ask', 'publish', { type: 'equals', field: 'response', value: 'approve' }],
          ['ask', 'publish', { type: 'equals', field: 'response', value: 'approve-with-notes' }],
          ['ask', 'archive', { type: 'contains', field: 'response', value: 'reject' }]
        ]
      )
    );
    const branches = workflow.steps.filter(entry => entry.kind === 'branch');
    assert.equal(branches.length, 2);
    assert.deepEqual(step('if-publish').when, {
      or: [
        { equals: [{ ref: 'steps.ask.output.answer' }, 'approve'] },
        { equals: [{ ref: 'steps.ask.output.answer' }, 'approve-with-notes'] }
      ]
    });
    assert.deepEqual(step('if-archive').when, {
      contains: [{ ref: 'steps.ask.output.answer' }, 'reject']
    });
  });

  it('an edge condition the steps cannot check is reported, not dropped', () => {
    const { step, entry, codes } = convert(
      legacy(
        [
          {
            id: 'ask',
            type: 'human',
            config: { message: 'Go on?', options: [{ value: 'yes', label: 'Yes' }] }
          },
          { id: 'go', type: 'prompt', config: { prompt: 'Go' } }
        ],
        [
          ['start', 'ask'],
          ['ask', 'go', { type: 'expression', expression: 'x > 1' }]
        ]
      )
    );
    assert.equal(step('if-go'), undefined);
    assert.ok(codes('ask').includes('conditionalEdges'));
    assert.equal(entry('ask').outcome, NODE_OUTCOMES.PARTIAL);
  });

  it('a query plan and the corpus search that reads it are one Find documents with refine rounds', () => {
    const { step, entry } = convert(
      legacy(
        [
          {
            id: 'plan',
            type: 'query-plan',
            config: { questionPath: 'topic', outputVar: 'queryPlan' }
          },
          {
            id: 'search',
            type: 'corpus-search',
            config: { planPath: 'queryPlan', maxTotalDocs: 50, corpusVar: 'docs' }
          }
        ],
        [
          ['start', 'plan'],
          ['plan', 'search']
        ]
      )
    );
    assert.equal(step('search').kind, 'find-documents');
    assert.deepEqual(step('search').queries, [{ ref: 'input.topic' }]);
    assert.equal(step('search').limit, 50);
    assert.equal(step('search').refine.maxRounds, 2);
    assert.equal(step('plan'), undefined);
    assert.equal(entry('plan').outcome, NODE_OUTCOMES.MERGED);
  });

  it('a forEach loop is a For each whose body reads the item; a while loop is not converted', () => {
    const { step, entry } = convert(
      legacy(
        [
          {
            id: 'search',
            type: 'corpus-search',
            config: { queryPath: 'topic', corpusVar: 'docs' }
          },
          {
            id: 'each',
            type: 'loop',
            config: { mode: 'forEach', array: 'docs', itemVariable: 'doc' }
          },
          {
            id: 'read',
            type: 'prompt',
            parentId: 'each',
            config: { prompt: 'Read {{doc}}' }
          }
        ],
        [
          ['start', 'search'],
          ['search', 'each']
        ]
      )
    );
    assert.equal(step('each').kind, 'for-each');
    assert.equal(step('each').items, 'steps.search.output.documents');
    assert.equal(step('read').parent, 'each');
    assert.deepEqual(step('read').variables, { doc: { ref: 'item' } });
    assert.equal(entry('each').outcome, NODE_OUTCOMES.CONVERTED);

    const loop = convert(
      legacy(
        [{ id: 'again', type: 'loop', config: { mode: 'while', condition: 'x < 3' } }],
        [['start', 'again']]
      )
    );
    assert.equal(loop.entry('again').outcome, NODE_OUTCOMES.NOT_CONVERTED);
    assert.deepEqual(loop.codes('again'), ['conditionLoop']);
  });

  it('a quote validator is a Check of the records, to review', () => {
    const { step, entry, codes } = convert(
      legacy(
        [
          { id: 'write', type: 'prompt', config: { prompt: 'Quote', outputVariable: 'records' } },
          { id: 'quotes', type: 'quote-validator', config: { recordsVar: 'records' } }
        ],
        [
          ['start', 'write'],
          ['write', 'quotes']
        ]
      )
    );
    assert.equal(step('quotes').kind, 'check');
    assert.equal(step('quotes').target, 'steps.write.output.text');
    assert.equal(entry('quotes').outcome, NODE_OUTCOMES.PARTIAL);
    assert.deepEqual(codes('quotes'), ['quoteCheck']);
  });

  it('a template render is a Write result with the values bound', () => {
    const { step, workflow } = convert(
      legacy(
        [
          { id: 'write', type: 'prompt', config: { prompt: 'Hi', outputVariable: 'text' } },
          {
            id: 'render',
            type: 'template-render',
            config: {
              template: '# {{topic}}\n\n{{text}}',
              artifactName: 'report.md',
              outputVariable: 'report'
            }
          },
          { id: 'end', type: 'end', config: { output: 'report' } }
        ],
        [
          ['start', 'write'],
          ['write', 'render'],
          ['render', 'end']
        ]
      )
    );
    assert.equal(step('render').kind, 'write-result');
    assert.equal(step('render').name, 'report.md');
    assert.deepEqual(step('render').variables, {
      topic: 'input.topic',
      text: 'steps.write.output.text'
    });
    assert.equal(workflow.results.report, 'steps.render.output.artifact.text');
  });

  it('a template reads data.x and a loop body value by the name that is bound', () => {
    const { step } = convert(
      legacy(
        [
          {
            id: 'search',
            type: 'corpus-search',
            config: { queryPath: 'topic', corpusVar: 'docs' }
          },
          {
            id: 'each',
            type: 'loop',
            config: { mode: 'forEach', array: 'docs', itemVariable: 'doc' }
          },
          {
            id: 'read',
            type: 'prompt',
            parentId: 'each',
            config: { prompt: 'Read {{doc}}', outputVariable: 'summary' }
          },
          {
            id: 'render',
            type: 'template-render',
            config: {
              template:
                '# {{data.topic}} ({{$.data.docs.length}})\n{{#each data.summary}}- {{this}}\n{{/each}}',
              artifactName: 'report.md',
              outputVariable: 'report'
            }
          }
        ],
        [
          ['start', 'search'],
          ['search', 'each'],
          ['each', 'render']
        ]
      )
    );
    const render = step('render');
    assert.equal(
      render.template,
      '# {{topic}} ({{docs.length}})\n{{#each summary}}- {{this}}\n{{/each}}'
    );
    assert.equal(render.variables.topic, 'input.topic');
    assert.equal(render.variables.summary, 'steps.each.output.items');
  });

  it('a tool is the Action an installed integration offers for it; an unknown one names the tool', () => {
    const nodes = [
      {
        id: 'draw',
        type: 'tool',
        config: { toolId: 'draw_flow', parameters: { title: '{{topic}}', size: 3 } }
      }
    ];
    const known = convert(legacy(nodes, [['start', 'draw']]), {
      actionOfTool: id => (id === 'draw_flow' ? 'diagrams:draw_flow' : null)
    });
    assert.equal(known.step('draw').kind, 'action');
    assert.equal(known.step('draw').action, 'diagrams:draw_flow');
    assert.deepEqual(known.step('draw').with, { title: { ref: 'input.topic' }, size: 3 });
    assert.equal(known.entry('draw').outcome, NODE_OUTCOMES.CONVERTED);

    const unknown = convert(legacy(nodes, [['start', 'draw']]));
    assert.equal(unknown.entry('draw').outcome, NODE_OUTCOMES.PARTIAL);
    assert.deepEqual(unknown.codes('draw'), ['toolAction']);
    assert.deepEqual(unknown.entry('draw').notes[0].values, { tool: 'draw_flow' });
  });

  it('a memory read is the Action that reads a section of the notes; a write is not converted', () => {
    const { step, entry } = convert(
      legacy(
        [
          { id: 'recall', type: 'memory', config: { operation: 'read', section: 'Style' } },
          { id: 'remember', type: 'memory', config: { operation: 'write' } }
        ],
        [
          ['start', 'recall'],
          ['recall', 'remember']
        ]
      )
    );
    assert.equal(step('recall').action, 'memory.read-section');
    assert.deepEqual(step('recall').with, { section: 'Style' });
    assert.equal(entry('remember').outcome, NODE_OUTCOMES.NOT_CONVERTED);
    assert.equal(step('remember'), undefined);
  });

  it('a decision, a progress message and a planned-mode node are reported, not steps', () => {
    const { entry, codes, workflow } = convert(
      legacy(
        [
          { id: 'decide', type: 'decision', config: { expression: 'x > 1' } },
          { id: 'tell', type: 'progress', config: { message: 'Working' } },
          { id: 'plan', type: 'planner', config: {} }
        ],
        [
          ['start', 'decide'],
          ['decide', 'tell'],
          ['tell', 'plan']
        ]
      )
    );
    assert.equal(entry('decide').outcome, NODE_OUTCOMES.NOT_CONVERTED);
    assert.deepEqual(entry('decide').notes[0].values, { expression: 'x > 1' });
    assert.equal(entry('tell').outcome, NODE_OUTCOMES.DROPPED);
    assert.deepEqual(codes('plan'), ['plannedMode']);
    assert.deepEqual(
      workflow.steps.map(step => step.id),
      ['start']
    );
  });

  it('an edge back to an earlier node is reported as a cycle; the steps run once', () => {
    const { codes, step } = convert(
      legacy(
        [
          { id: 'a', type: 'prompt', config: { prompt: 'A' } },
          { id: 'b', type: 'prompt', config: { prompt: 'B' } }
        ],
        [
          ['start', 'a'],
          ['a', 'b'],
          ['b', 'a']
        ]
      )
    );
    assert.deepEqual(codes('b'), ['cycle']);
    assert.deepEqual(step('b').after, ['a']);
    assert.deepEqual(step('a').after, ['start']);
  });

  it('the draft is a disabled new workflow; the legacy one is not changed', () => {
    const old = legacy([], []);
    const before = JSON.stringify(old);
    const { workflow } = convert(old);
    assert.equal(workflow.id, 'old-steps');
    assert.equal(workflow.enabled, false);
    assert.equal(workflow.schemaVersion, 2);
    assert.equal(JSON.stringify(old), before);
  });
});

describe('the legacy defaults', () => {
  const files = fs.readdirSync(DEFAULTS).filter(file => file.endsWith('.json'));
  const legacyFiles = files.filter(file =>
    Array.isArray(JSON.parse(fs.readFileSync(path.join(DEFAULTS, file))).nodes)
  );

  it('there are legacy defaults to convert', () => {
    assert.ok(legacyFiles.length >= 10, `${legacyFiles.length} legacy defaults`);
  });

  for (const file of legacyFiles) {
    it(`${file} converts to a valid draft and names what is left`, () => {
      const old = JSON.parse(fs.readFileSync(path.join(DEFAULTS, file)));
      for (const language of ['en', 'de']) {
        const { workflow, report } = convert(old, { language });
        assert.equal(workflow.id, `${old.id}-steps`);
        assert.deepEqual(
          report.map(entry => entry.nodeId),
          old.nodes.map(node => node.id),
          'one entry per node, in the order of the file'
        );
        for (const entry of report) {
          assert.ok(Object.values(NODE_OUTCOMES).includes(entry.outcome), entry.outcome);
          if (
            entry.outcome === NODE_OUTCOMES.PARTIAL ||
            entry.outcome === NODE_OUTCOMES.NOT_CONVERTED
          ) {
            assert.ok(entry.notes.length > 0, `${entry.nodeId} says what is left`);
          }
          for (const note of entry.notes) {
            assert.ok(NOTE_TEXTS[note.code], note.code);
            for (const [, name] of NOTE_TEXTS[note.code].matchAll(/\{\{(\w+)\}\}/g)) {
              assert.ok(Object.hasOwn(note.values, name), `${note.code} has its ${name}`);
            }
          }
        }
      }
    });
  }
});

describe('the notes of the report', () => {
  const en = JSON.parse(fs.readFileSync(path.join(I18N, 'en.json')));
  const de = JSON.parse(fs.readFileSync(path.join(I18N, 'de.json')));

  it('have the converter’s English text and a German one, with the same values', () => {
    const enNotes = en.admin.workflows.convertNotes;
    const deNotes = de.admin.workflows.convertNotes;
    assert.deepEqual(Object.keys(enNotes).sort(), Object.keys(NOTE_TEXTS).sort());
    assert.deepEqual(Object.keys(deNotes).sort(), Object.keys(NOTE_TEXTS).sort());
    const names = text => [...text.matchAll(/\{\{(\w+)\}\}/g)].map(match => match[1]).sort();
    for (const [code, text] of Object.entries(NOTE_TEXTS)) {
      assert.equal(enNotes[code], text, code);
      assert.deepEqual(names(deNotes[code]), names(text), code);
    }
  });
});

// ---- the converted "Research with Approval" runs ---------------------------

const USER = { id: 'ada', name: 'Ada', permissions: { models: ['*'] } };
const quiet = { debug() {}, info() {}, warn() {}, error() {} };

/** The interaction service, in memory. */
class FakeInteractions extends EventEmitter {
  constructor() {
    super();
    this.byId = new Map();
    this.raised = [];
  }

  async raise(params) {
    const interaction = { ...params, status: 'pending', createdAt: new Date().toISOString() };
    this.byId.set(params.id, interaction);
    this.raised.push(interaction);
    return interaction;
  }

  async get(id) {
    return this.byId.get(id) || null;
  }

  answer(id, value) {
    const interaction = this.byId.get(id);
    interaction.status = 'answered';
    interaction.answer = { value, by: 'ada', at: new Date().toISOString(), channel: 'run_page' };
    this.emit('answered', interaction);
  }

  async listPending() {
    return [...this.byId.values()].filter(entry => entry.status === 'pending');
  }

  async cancel(id) {
    const interaction = this.byId.get(id);
    if (interaction) interaction.status = 'cancelled';
    return interaction || null;
  }
}

async function until(check) {
  for (let i = 0; i < 3000; i += 1) {
    if (await check()) return;
    await new Promise(resolve => setTimeout(resolve, 2));
  }
  throw new Error('timed out');
}

describe('the converted "Research with Approval" runs on the new engine', () => {
  const old = JSON.parse(fs.readFileSync(path.join(DEFAULTS, 'approval-workflow.json')));

  for (const [answer, summarized] of [
    ['approve', true],
    ['reject', false]
  ]) {
    it(`"${answer}" ${summarized ? 'writes' : 'skips'} the summary`, async t => {
      const { workflow } = convert(old);
      const baseDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'ihub-wf-convert-'));
      const provider = new FilesystemStorageProvider({ baseDir, flushIntervalMs: 25 });
      await provider.initialize();
      t.after(async () => {
        await provider.shutdown();
        await fsp.rm(baseDir, { recursive: true, force: true });
      });
      // The model answers with the step it was asked for.
      const segments = [];
      const runService = {
        async runSegment(runId, params) {
          segments.push(params.segment);
          return { status: 'ok', runId, text: `Answer of ${params.segment}`, sources: [] };
        }
      };
      const repository = new WorkflowStateRepository({
        documents: provider.documents,
        locks: provider.locks,
        logger: quiet
      });
      const interactions = new FakeInteractions();
      const agent = createAgentStep({ runService });
      const engine = new WorkflowEngineV2({
        stateManager: new StateManager({ repository }),
        definitions: new DefinitionStore({ documents: () => provider.documents }),
        stepStates: new StepStateStore({ documents: () => provider.documents }),
        jobs: async () => null,
        events: { emit: () => {} },
        ledger: {
          startRun: async () => null,
          endRun: () => null,
          append: () => null,
          flushRun: async () => null,
          resumeRun: async () => null,
          resumeAfterRestart: async () => null,
          getRunMeta: () => ({ principalId: 'ada', identityMode: 'clear' })
        },
        registry: () => ({ updateStatus: () => {} }),
        controller: async () => ({ startControllerRun }),
        executorFor: kind => (kind === 'agent-step' ? agent : executorFor(kind)),
        evidence: async () => null,
        interactions: async () => interactions
      });
      const unregister = registerStepAnswers(interactions, () => engine, { settleMs: 3000 });
      t.after(() => unregister?.());

      const started = await engine.start(
        { ...workflow, enabled: true },
        { topic: 'rivers' },
        { user: USER }
      );
      await until(async () => (await repository.read(started.executionId))?.status === 'paused');
      await engine.settled(started.executionId);
      const [question] = interactions.raised;
      assert.equal(question.prompt.inputType, 'single_select');
      interactions.answer(question.id, answer);
      await until(async () => (await repository.read(started.executionId))?.status === 'completed');
      await engine.settled(started.executionId);
      const done = await repository.read(started.executionId);

      assert.equal(done.steps.approval.output.answer, answer);
      assert.ok(done.results.research_results.startsWith('Answer of'));
      if (summarized) {
        assert.equal(done.steps.summarize.status, 'completed');
        assert.ok(done.results.summary.startsWith('Answer of'));
        assert.equal(segments.length, 2, 'research and summary, one model call each');
      } else {
        assert.equal(done.steps.summarize.status, 'skipped');
        assert.equal(done.results.summary ?? null, null);
        assert.equal(segments.length, 1, 'research only');
      }
    });
  }
});
