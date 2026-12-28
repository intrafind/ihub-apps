// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The version 2 workflow format (#3774, slice F PR 58): exactly ten step
 * kinds, references and the comparison grammar instead of expressions, rules
 * across the step list, named results, and the refusal of a file this server
 * cannot run (`WORKFLOW_FORMAT_UNSUPPORTED`).
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { workflowConfigSchema, workflowFormatProblem } from '../validators/workflowConfigSchema.js';
import { stepSchemaV2, dependenciesOfStep } from '../validators/workflowStepSchemaV2.js';
import { STEP_KINDS, getStepKind, isStepKind } from '../services/workflow/v2/steps/index.js';
import { getExecutor } from '../services/workflow/executors/index.js';
import {
  isReference,
  parseReference,
  resolveReference,
  resolveValue
} from '../services/workflow/v2/references.js';
import {
  conditionSchema,
  evaluateCondition,
  referencesOfCondition
} from '../services/workflow/v2/conditions.js';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

const HEADER = {
  id: 'law-consultation-ifinder',
  name: { en: 'Law consultation (iFinder)' },
  description: { en: 'Statements on a draft law' },
  version: '1.0.0',
  schemaVersion: 2
};

/** The iFinder law consultation of #3774, written in the stored format. */
const LAW_CONSULTATION = {
  ...HEADER,
  steps: [
    {
      id: 'start',
      kind: 'start',
      inputs: {
        focus: { type: 'text', required: true },
        searchProfile: { type: 'text', required: true, default: 'searchprofile-standard' },
        agentProfile: { type: 'text', default: 'law-consultation-agent' },
        queryLanguage: { type: 'select', options: ['de', 'en'], default: 'de' },
        maxChars: { type: 'number', default: 50000 },
        filters: { type: 'lines', default: ['sourceLocations.label:bmg'] }
      }
    },
    {
      id: 'corpus-map',
      kind: 'action',
      action: 'memory.read-section',
      with: { profile: { ref: 'input.agentProfile' }, section: 'iFinder corpus map' },
      onError: 'empty'
    },
    {
      id: 'plan',
      kind: 'agent-step',
      instructions: 'Plan the queries for {{question}}.',
      variables: {
        question: { ref: 'input.focus' },
        seeds: { ref: 'steps.corpus-map.output.result.text' },
        language: { ref: 'input.queryLanguage' }
      },
      outputSchema: { type: 'object' },
      model: 'any-model',
      limits: { maxTokens: 4000 }
    },
    {
      id: 'find',
      kind: 'find-documents',
      source: 'ifinder',
      profile: { ref: 'input.searchProfile' },
      queries: [
        { ref: 'steps.plan.output.data.topics' },
        { ref: 'steps.plan.output.data.expansions' },
        { ref: 'input.focus' },
        '*'
      ],
      filters: { ref: 'input.filters' },
      limit: 500,
      perQueryLimit: 'none',
      content: 'none',
      refine: { maxRounds: 3, judge: 'Decide whether another round helps.' }
    },
    {
      id: 'analyse',
      kind: 'for-each',
      items: 'steps.find.output.documents',
      limit: 500,
      onItemError: 'skip',
      retries: 1,
      parallel: 4,
      collect: 'steps.extract.output.records'
    },
    {
      id: 'fetch',
      kind: 'action',
      parent: 'analyse',
      action: 'iFinder_getContent',
      with: {
        documentId: { ref: 'item.docId' },
        searchProfile: { ref: 'input.searchProfile' },
        maxLength: { ref: 'input.maxChars' }
      },
      limits: { timeoutSeconds: 90 },
      progress: 'Loading document {{number}} / {{total}}'
    },
    {
      id: 'extract',
      kind: 'extract',
      parent: 'analyse',
      documents: 'item',
      content: 'steps.fetch.output.result',
      instructions: 'Extract the demands.',
      variables: { focus: { ref: 'input.focus' } },
      schema: { type: 'object' },
      quotes: 'quotes[].text',
      onInvalidOutput: 'record',
      progress: {
        message: 'Full text truncated',
        when: { equals: [{ ref: 'steps.fetch.output.result.truncated' }, true] }
      }
    },
    {
      id: 'report',
      kind: 'write-result',
      name: 'report.md',
      template: '{{#each records}}…{{/each}}',
      variables: {
        records: 'steps.analyse.output.items',
        hits: 'steps.find.output.coverage.found',
        failed: 'steps.analyse.output.failed'
      }
    }
  ],
  results: { report: 'steps.report.output.artifact.text' }
};

/** A copy of the example with its steps changed. */
function withSteps(change, extra = {}) {
  const copy = structuredClone(LAW_CONSULTATION);
  copy.steps = change(copy.steps);
  return { ...copy, ...extra };
}

/** The messages of a failed parse. */
function problems(workflow) {
  const result = workflowConfigSchema.safeParse(workflow);
  return result.success ? [] : result.error.issues.map(issue => issue.message);
}

describe('the step registry', () => {
  it('holds exactly the ten kinds, separate from the legacy executors', () => {
    assert.deepEqual(STEP_KINDS, [
      'start',
      'agent-step',
      'find-documents',
      'extract',
      'for-each',
      'check',
      'ask-person',
      'branch',
      'action',
      'write-result'
    ]);
    for (const kind of STEP_KINDS) {
      assert.equal(isStepKind(kind), true);
      assert.ok(getStepKind(kind).title.en && getStepKind(kind).title.de, kind);
    }
    assert.equal(isStepKind('prompt'), false);
    assert.equal(isStepKind('transform'), false);
    assert.ok(getExecutor('prompt'), 'the legacy registry is untouched');
  });

  it('the step schema accepts exactly the registry kinds', () => {
    const minimal = {
      start: {},
      'agent-step': { instructions: 'x' },
      'find-documents': { source: 'ifinder', queries: ['x'] },
      extract: { documents: 'input.files', instructions: 'x', schema: {} },
      'for-each': { items: 'input.files' },
      check: { target: 'input.files', criteria: ['complete'] },
      'ask-person': { question: 'Go on?' },
      branch: { when: { exists: { ref: 'input.files' } }, ifTrue: ['b'] },
      action: { action: 'x_y' },
      'write-result': { name: 'r.md', template: 't' }
    };
    assert.deepEqual(Object.keys(minimal), STEP_KINDS);
    for (const [kind, fields] of Object.entries(minimal)) {
      const result = stepSchemaV2.safeParse({ id: 's', kind, ...fields });
      assert.equal(result.success, true, `${kind}: ${JSON.stringify(result.error?.issues)}`);
    }
    for (const kind of ['prompt', 'transform', 'loop', 'http', 'end']) {
      assert.equal(stepSchemaV2.safeParse({ id: 's', kind }).success, false, kind);
    }
  });
});

describe('a version 2 workflow', () => {
  it('accepts the iFinder law consultation and defaults delegation to normal', () => {
    const result = workflowConfigSchema.safeParse(LAW_CONSULTATION);
    assert.equal(result.success, true, JSON.stringify(result.error?.issues));
    assert.equal(result.data.delegation, 'normal');
    assert.equal(workflowFormatProblem(LAW_CONSULTATION), null);
  });

  it('refuses select options that differ only in type, such as 3 and "3"', () => {
    const select = options =>
      stepSchemaV2.safeParse({
        id: 'start',
        kind: 'start',
        inputs: { size: { type: 'select', options } }
      }).success;
    assert.equal(select([3, '3']), false);
    assert.equal(select(['a', 'a']), false);
    assert.equal(select([3, '4', 'five']), true);
  });

  it('takes delegation off, normal or extensive and nothing else', () => {
    for (const level of ['off', 'normal', 'extensive']) {
      assert.deepEqual(problems({ ...LAW_CONSULTATION, delegation: level }), []);
    }
    assert.notDeepEqual(problems({ ...LAW_CONSULTATION, delegation: 'all' }), []);
  });

  it('takes a layout for the flow editor: a position per step, capped', () => {
    const layout = { start: { x: 0, y: 0 }, fetch: { x: 10.5, y: -40 } };
    assert.deepEqual(problems({ ...LAW_CONSULTATION, layout }), []);
    assert.notDeepEqual(problems({ ...LAW_CONSULTATION, layout: { start: { x: 'a', y: 0 } } }), []);
    assert.notDeepEqual(
      problems({ ...LAW_CONSULTATION, layout: { start: { x: 0, y: 0, z: 1 } } }),
      []
    );
    assert.notDeepEqual(problems({ ...LAW_CONSULTATION, layout: { start: { x: 1e9, y: 0 } } }), []);
    const many = Object.fromEntries(
      Array.from({ length: 101 }, (_, index) => [`s${index}`, { x: index, y: index }])
    );
    assert.notDeepEqual(problems({ ...LAW_CONSULTATION, layout: many }), []);
  });

  it('stores no edges, no assign and no credentials', () => {
    assert.notDeepEqual(problems({ ...LAW_CONSULTATION, edges: [] }), []);
    assert.notDeepEqual(
      problems(
        withSteps(steps => [
          ...steps.slice(0, 1),
          { ...steps[1], assign: { x: 1 } },
          ...steps.slice(2)
        ])
      ),
      []
    );
    assert.notDeepEqual(
      problems(withSteps(steps => steps.map(s => (s.id === 'fetch' ? { ...s, apiKey: 'k' } : s)))),
      []
    );
  });

  it('refuses a raw expression where a condition belongs', () => {
    const raw = withSteps(steps =>
      steps.map(s =>
        s.id === 'extract'
          ? {
              ...s,
              progress: { message: 'x', when: 'steps.fetch.output.result.truncated == true' }
            }
          : s
      )
    );
    assert.notDeepEqual(problems(raw), []);
    assert.equal(conditionSchema.safeParse('a == b').success, false);
    assert.equal(conditionSchema.safeParse({ equals: ['process.exit()', 1] }).success, true);
    assert.equal(
      conditionSchema.safeParse({ equals: [{ ref: 'process.exit()' }, 1] }).success,
      false
    );
    assert.equal(conditionSchema.safeParse({ matches: ['a', 'b'] }).success, false);
  });

  it('checks the rules across the step list', () => {
    const cases = [
      [steps => [...steps, { ...steps[1] }], 'is used twice'],
      [steps => steps.filter(s => s.kind !== 'start'), 'exactly one Start step'],
      [steps => [...steps, { id: 'start2', kind: 'start' }], 'exactly one Start step'],
      [
        steps => steps.map(s => (s.id === 'find' ? { ...s, queries: [{ ref: 'input.nope' }] } : s)),
        'no input "nope"'
      ],
      [
        steps => steps.map(s => (s.id === 'find' ? { ...s, search: { ref: 'input.gone' } } : s)),
        'no input "gone"'
      ],
      [
        steps => steps.map(s => (s.id === 'find' ? { ...s, queries: undefined } : s)),
        'a search to run in or at least one query'
      ],
      [
        steps =>
          steps.map(s => (s.id === 'plan' ? { ...s, variables: { x: { ref: 'item.name' } } } : s)),
        'only inside a For each'
      ],
      [
        steps =>
          steps.map(s =>
            s.id === 'report' ? { ...s, variables: { r: 'steps.extract.output.records' } } : s
          ),
        "read the For each's output instead"
      ],
      [steps => steps.map(s => (s.id === 'plan' ? { ...s, after: ['report'] } : s)), 'in a circle'],
      // A body step that reads its own For each: the For each ends after its body.
      [
        steps => [
          ...steps,
          {
            id: 'note',
            kind: 'agent-step',
            parent: 'analyse',
            instructions: 'x',
            variables: { n: { ref: 'steps.analyse.output.count' } }
          }
        ],
        'in a circle'
      ],
      [
        steps => [
          ...steps,
          {
            id: 'note',
            kind: 'agent-step',
            parent: 'analyse',
            instructions: 'x',
            after: ['analyse']
          }
        ],
        'in a circle'
      ],
      // A step outside a body cannot wait for a step that runs once per item.
      [
        steps => steps.map(s => (s.id === 'report' ? { ...s, after: ['fetch'] } : s)),
        'wait for the For each instead'
      ],
      [
        steps => steps.map(s => (s.id === 'fetch' ? { ...s, parent: 'plan' } : s)),
        'names no For each'
      ],
      [
        steps => [
          ...steps,
          { id: 'inner', kind: 'for-each', parent: 'analyse', items: 'item.pages' }
        ],
        'cannot sit inside a For each'
      ],
      [
        steps =>
          steps.map(s =>
            s.id === 'plan' ? { ...s, variables: { x: { ref: 'steps.ghost.output' } } } : s
          ),
        'No step "ghost"'
      ],
      [
        steps => steps.map(s => (s.id === 'fetch' ? { ...s, with: { r: { ref: 'round' } } } : s)),
        'repeat mode'
      ],
      [
        steps => [
          ...steps,
          { id: 'b', kind: 'branch', when: { exists: { ref: 'input.focus' } }, ifTrue: ['nowhere'] }
        ],
        'does not exist'
      ]
    ];
    for (const [change, expected] of cases) {
      const found = problems(withSteps(change));
      assert.ok(
        found.some(message => message.includes(expected)),
        `expected "${expected}", got ${JSON.stringify(found)}`
      );
    }
  });

  it('waits for the step a picked search comes from', () => {
    const find = {
      id: 'find',
      kind: 'find-documents',
      source: 'ifinder',
      search: { ref: 'steps.pick.output.search' }
    };
    assert.deepEqual([...dependenciesOfStep(find)], ['pick']);
  });

  it('checks the named results', () => {
    assert.ok(
      problems({ ...LAW_CONSULTATION, results: { report: 'input.focus' } }).some(m =>
        m.includes('reads a step output')
      )
    );
    assert.ok(
      problems({ ...LAW_CONSULTATION, results: { r: 'steps.fetch.output.result' } }).some(m =>
        m.includes('inside a For each')
      )
    );
    assert.deepEqual(
      problems({
        ...LAW_CONSULTATION,
        results: { report: 'steps.report.output.artifact.text', hits: 'steps.find.output.coverage' }
      }),
      []
    );
  });

  it('accepts a Branch, a Check, an Ask a person and repeat mode', () => {
    const workflow = {
      ...HEADER,
      steps: [
        { id: 'start', kind: 'start', inputs: { topic: { type: 'text' } } },
        {
          id: 'draft',
          kind: 'agent-step',
          instructions: 'Write about {{t}}',
          variables: { t: { ref: 'input.topic' } }
        },
        {
          id: 'grade',
          kind: 'check',
          target: 'steps.draft.output.text',
          criteria: ['cites sources'],
          rounds: 2
        },
        {
          id: 'route',
          kind: 'branch',
          when: { equals: [{ ref: 'steps.grade.output.verdict' }, 'pass'] },
          ifTrue: ['publish'],
          ifFalse: ['ask']
        },
        { id: 'ask', kind: 'ask-person', question: 'Publish anyway?', answer: 'confirm' },
        {
          id: 'publish',
          kind: 'write-result',
          name: 'out.md',
          template: '{{text}}',
          variables: { text: 'steps.draft.output.text' }
        },
        {
          id: 'polish',
          kind: 'for-each',
          items: 'steps.draft.output.data.sections',
          repeat: {
            maxRounds: 3,
            until: { equals: [{ ref: 'previous.improve.output.text' }, 'done'] }
          }
        },
        {
          id: 'improve',
          kind: 'agent-step',
          parent: 'polish',
          instructions: 'Round {{r}}',
          variables: { r: { ref: 'round' }, last: { ref: 'previous.improve.output.text' } }
        }
      ],
      results: { report: 'steps.publish.output.artifact.text' }
    };
    assert.deepEqual(problems(workflow), []);
    const route = workflow.steps.find(s => s.id === 'route');
    assert.deepEqual([...dependenciesOfStep(route)], ['grade']);
    assert.deepEqual(
      [
        ...dependenciesOfStep(
          workflow.steps.find(s => s.id === 'publish'),
          new Map([['publish', 'route']])
        )
      ].sort(),
      ['draft', 'route']
    );
    // The check rounds have a ceiling of 2.
    workflow.steps[2].rounds = 3;
    assert.notDeepEqual(problems(workflow), []);
  });
});

describe('formats this server cannot run', () => {
  const legacy = JSON.parse(
    fs.readFileSync(
      path.join(REPO_ROOT, 'server/tests/fixtures/legacy-workflows/approval-workflow.json'),
      'utf8'
    )
  );

  it('names a mixed file, an unknown version and an unknown step kind', () => {
    assert.match(
      workflowFormatProblem({ ...LAW_CONSULTATION, nodes: [] }),
      /cannot also have nodes/
    );
    assert.match(workflowFormatProblem({ ...legacy, steps: [] }), /not steps/);
    assert.match(workflowFormatProblem({ ...LAW_CONSULTATION, schemaVersion: 3 }), /version 3/);
    assert.match(
      workflowFormatProblem(withSteps(steps => [...steps, { id: 'p', kind: 'prompt' }])),
      /Unknown step kind: "prompt"/
    );
    assert.equal(workflowFormatProblem(legacy), null);
  });

  it('a legacy workflow still saves with an old node added', () => {
    const copy = structuredClone(legacy);
    const end = copy.nodes.find(node => node.type === 'end');
    copy.nodes.push({
      id: 'added-transform',
      type: 'transform',
      name: { en: 'Added' },
      position: { x: 0, y: 0 },
      config: { operations: [] }
    });
    copy.edges.push({ id: 'e-added', source: 'added-transform', target: end.id });
    copy.edges.push({ id: 'e-added-in', source: copy.nodes[0].id, target: 'added-transform' });
    const result = workflowConfigSchema.safeParse(copy);
    assert.equal(result.success, true, JSON.stringify(result.error?.issues));
  });
});

describe('references', () => {
  it('parses the roots and refuses anything else', () => {
    assert.deepEqual(parseReference('steps.find.output.coverage.found'), {
      root: 'steps',
      name: 'find',
      path: ['coverage', 'found']
    });
    assert.deepEqual(parseReference('input.focus'), { root: 'input', name: 'focus', path: [] });
    assert.deepEqual(parseReference('item.source.0'), {
      root: 'item',
      name: null,
      path: ['source', '0']
    });
    for (const bad of [
      'steps.find.coverage',
      'steps.find',
      'input',
      'input.a b',
      'input.x[0]',
      'steps.a.output.__proto__',
      'input.constructor',
      'globalThis.process',
      'item.01',
      'x'.repeat(301),
      42
    ]) {
      assert.equal(isReference(bad), false, String(bad).slice(0, 40));
    }
  });

  it('looks values up without evaluating anything', () => {
    const scope = {
      input: { focus: 'tax' },
      steps: {
        find: { output: { documents: [{ id: 'd1' }, { id: 'd2' }], coverage: { found: 2 } } }
      },
      item: { name: 'a.pdf' },
      index: 1,
      total: 3,
      round: 2,
      previous: { improve: { output: { text: 'draft' } } }
    };
    assert.equal(resolveReference('input.focus', scope), 'tax');
    assert.equal(resolveReference('steps.find.output.documents.1.id', scope), 'd2');
    assert.equal(resolveReference('steps.find.output.coverage.found', scope), 2);
    assert.equal(resolveReference('steps.find.output.missing.deep', scope), undefined);
    assert.equal(resolveReference('steps.ghost.output', scope), undefined);
    assert.equal(resolveReference('item.name', scope), 'a.pdf');
    assert.equal(resolveReference('number', scope), 2);
    assert.equal(resolveReference('total', scope), 3);
    assert.equal(resolveReference('round', scope), 2);
    assert.equal(resolveReference('previous.improve.output.text', scope), 'draft');
    assert.equal(resolveReference('input.toString', scope), undefined, 'own properties only');
    assert.deepEqual(resolveValue([{ ref: 'input.focus' }, '*'], scope), ['tax', '*']);
    assert.deepEqual(resolveValue({ fixed: 1 }, scope), { fixed: 1 });
  });
});

describe('conditions', () => {
  const scope = {
    input: { n: 5, tags: ['a', 'b'], text: 'hello world', empty: null },
    steps: { grade: { output: { verdict: 'pass' } } }
  };
  const ref = text => ({ ref: text });

  it('evaluates the comparison grammar', () => {
    const cases = [
      [{ equals: [ref('steps.grade.output.verdict'), 'pass'] }, true],
      [{ notEquals: [ref('steps.grade.output.verdict'), 'pass'] }, false],
      [{ greater: [ref('input.n'), 3] }, true],
      [{ less: [ref('input.n'), 3] }, false],
      [{ greater: [ref('input.text'), 3] }, false],
      [{ contains: [ref('input.tags'), 'b'] }, true],
      [{ contains: [ref('input.text'), 'world'] }, true],
      [{ contains: [ref('input.n'), 5] }, false],
      [{ exists: ref('input.empty') }, false],
      [{ exists: ref('input.missing') }, false],
      [{ exists: ref('input.n') }, true],
      [{ and: [{ exists: ref('input.n') }, { equals: [ref('input.n'), 5] }] }, true],
      [{ or: [{ exists: ref('input.missing') }, { equals: [ref('input.n'), 5] }] }, true],
      [{ not: { exists: ref('input.n') } }, false],
      [{ equals: [ref('input.tags'), ref('input.tags')] }, false],
      [{ equals: [ref('input.n'), ref('input.n')] }, true]
    ];
    for (const [condition, expected] of cases) {
      assert.equal(conditionSchema.safeParse(condition).success, true, JSON.stringify(condition));
      assert.equal(evaluateCondition(condition, scope), expected, JSON.stringify(condition));
    }
    assert.deepEqual(
      referencesOfCondition({
        and: [{ equals: [ref('input.n'), 1] }, { not: { exists: ref('input.x') } }]
      }),
      ['input.n', 'input.x']
    );
  });

  it('refuses conditions that nest too deep', () => {
    let condition = { exists: ref('input.n') };
    for (let i = 0; i < 8; i += 1) condition = { not: condition };
    assert.equal(conditionSchema.safeParse(condition).success, false);
  });
});

describe('the new code evaluates nothing', () => {
  it('has no vm, eval or new Function', () => {
    const files = [
      'server/validators/workflowStepSchemaV2.js',
      ...fs
        .readdirSync(path.join(REPO_ROOT, 'server/services/workflow/v2'), { recursive: true })
        .filter(file => String(file).endsWith('.js'))
        .map(file => `server/services/workflow/v2/${String(file).split(path.sep).join('/')}`)
    ];
    const offenders = [];
    for (const file of files) {
      const text = fs.readFileSync(path.join(REPO_ROOT, file), 'utf8');
      if (
        /\bfrom ['"](?:node:)?vm['"]|\beval\s*\(|new\s+Function\s*\(|\bFunction\s*\(/.test(text)
      ) {
        offenders.push(file);
      }
    }
    assert.deepEqual(offenders, []);
  });
});
