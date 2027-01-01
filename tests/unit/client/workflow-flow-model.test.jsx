// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import fs from 'node:fs';
import path from 'node:path';

import {
  autoLayout,
  connect,
  dependenciesOf,
  disconnect,
  disconnectAll,
  flowOf,
  placeStep,
  runsAfterChoices,
  withFullLayout
} from '../../../client/src/features/workflows/editor/flow/flowModel';
import {
  addStep,
  moveStep,
  normalizeStepWorkflow,
  updateStep
} from '../../../client/src/features/workflows/editor/steps/stepListModel';

/** Find → For each (Extract, Write a note) → Check → Write result. */
function workflow() {
  return normalizeStepWorkflow({
    id: 'flow',
    schemaVersion: 2,
    name: { en: 'Flow' },
    steps: [
      { id: 'start', kind: 'start', inputs: { topic: { type: 'string' } } },
      { id: 'find', kind: 'find-documents', source: 'ifinder', queries: [{ ref: 'input.topic' }] },
      { id: 'each', kind: 'for-each', items: 'steps.find.output.documents' },
      {
        id: 'extract',
        kind: 'extract',
        parent: 'each',
        documents: 'item',
        instructions: 'x',
        schema: { type: 'object' }
      },
      {
        id: 'note',
        kind: 'write-result',
        parent: 'each',
        name: 'n.md',
        template: '{{r}}',
        variables: { r: 'steps.extract.output.records' }
      },
      { id: 'check', kind: 'check', target: 'steps.each.output.items', criteria: ['ok'] },
      { id: 'report', kind: 'write-result', name: 'r.md', template: 'done', after: ['check'] }
    ]
  });
}

const edgeIds = flow => flow.edges.map(edge => `${edge.source}->${edge.target}:${edge.data.kind}`);

describe('the flow model', () => {
  it('draws a node per step, a frame per For each, a connection per dependency', () => {
    const flow = flowOf(workflow());
    expect(flow.nodes.map(node => [node.id, node.type, node.parentId || null])).toEqual([
      ['start', 'step', null],
      ['find', 'step', null],
      ['each', 'forEachFrame', null],
      ['check', 'step', null],
      ['report', 'step', null],
      ['extract', 'step', 'each'],
      ['note', 'step', 'each']
    ]);
    expect(edgeIds(flow)).toEqual([
      'start->find:start',
      'find->each:reads',
      'extract->note:reads',
      'each->check:reads',
      'check->report:after'
    ]);
    expect(flow.edges.filter(edge => edge.deletable).map(edge => edge.id)).toEqual([
      'check->report'
    ]);
  });

  it('labels the two arms of a Branch', () => {
    const steps = normalizeStepWorkflow({
      schemaVersion: 2,
      steps: [
        { id: 'start', kind: 'start' },
        { id: 'ask', kind: 'ask-person', question: 'Go?', answer: 'yesno' },
        {
          id: 'branch',
          kind: 'branch',
          when: { equals: [{ ref: 'steps.ask.output.answer' }, true] },
          ifTrue: ['yes'],
          ifFalse: ['no']
        },
        { id: 'yes', kind: 'write-result', name: 'y.md', template: 'y' },
        { id: 'no', kind: 'write-result', name: 'n.md', template: 'n' }
      ]
    });
    const arms = flowOf(steps).edges.filter(edge => edge.data.kind === 'arm');
    expect(arms.map(edge => [edge.target, edge.data.arm])).toEqual([
      ['yes', 'true'],
      ['no', 'false']
    ]);
  });

  it('draws the Branch to a step behind an arm that runs whichever way it goes', () => {
    const steps = [
      { id: 'start', kind: 'start' },
      { id: 'route', kind: 'branch', when: {}, ifTrue: ['a'] },
      { id: 'a', kind: 'write-result', name: 'a.md', template: 'a' },
      { id: 'b', kind: 'write-result', name: 'b.md', template: 'b', after: ['a'] }
    ];
    expect(edgeIds(flowOf({ steps }))).toContain('route->b:either');
    const inArm = steps.map(step => (step.id === 'route' ? { ...step, ifTrue: ['a', 'b'] } : step));
    expect(edgeIds(flowOf({ steps: inArm }))).not.toContain('route->b:either');
  });

  it('lays a workflow without layout out top to bottom, a body inside its frame', () => {
    const placed = autoLayout(workflow().steps);
    const y = id => placed.get(id).y;
    expect(y('start')).toBeLessThan(y('find'));
    expect(y('find')).toBeLessThan(y('each'));
    expect(y('each')).toBeLessThan(y('check'));
    expect(y('check')).toBeLessThan(y('report'));
    // Body positions are inside the frame, which is large enough to hold them.
    const frame = placed.get('each');
    for (const id of ['extract', 'note']) {
      const body = placed.get(id);
      expect(body.x + body.width).toBeLessThanOrEqual(frame.width);
      expect(body.y + body.height).toBeLessThanOrEqual(frame.height);
    }
    expect(y('extract')).toBeLessThan(y('note'));
  });

  it('keeps positions in layout, and the engine fields stay as they are', () => {
    const before = workflow();
    const placed = placeStep(withFullLayout(before), 'check', { x: 400.4, y: 12.6 });
    expect(placed.layout.check).toEqual({ x: 400, y: 13 });
    expect(Object.keys(placed.layout).sort()).toEqual(before.steps.map(step => step.id).sort());
    expect(placed.steps).toEqual(before.steps);
    expect(flowOf(placed).nodes.find(node => node.id === 'check').position).toEqual({
      x: 400,
      y: 13
    });
  });

  it('writes `after` when a connection is drawn, and removes it again', () => {
    const base = normalizeStepWorkflow({
      schemaVersion: 2,
      steps: [
        { id: 'start', kind: 'start' },
        { id: 'a', kind: 'agent-step', instructions: 'a' },
        { id: 'b', kind: 'agent-step', instructions: 'b' }
      ]
    });
    const { workflow: linked } = connect(base, 'b', 'a');
    // The steps follow the new order: b now runs first.
    expect(linked.steps.map(step => [step.id, step.after])).toEqual([
      ['start', undefined],
      ['b', undefined],
      ['a', ['b']]
    ]);
    const { workflow: unlinked } = disconnect(linked, 'b', 'a');
    expect(unlinked.steps.find(step => step.id === 'a').after).toBeUndefined();
  });

  it('refuses a circle, a connection out of a frame, and removing a read or an arm', () => {
    const base = workflow();
    expect(connect(base, 'report', 'find').error.key).toBe('circle');
    expect(connect(base, 'extract', 'check').error.key).toBe('sameFrame');
    expect(connect(base, 'start', 'check').error.key).toBe('afterStart');
    expect(connect(base, 'check', 'start').error.key).toBe('startFirst');
    expect(disconnect(base, 'find', 'each').error.key).toBe('readStays');
    expect(disconnect(base, 'start', 'find').error.key).toBe('startStays');
  });

  it('offers the steps of the same list to run after, without those that would close a circle', () => {
    const base = workflow();
    expect(runsAfterChoices(base, 'check')).toEqual([
      { id: 'find', connected: false, fixed: false },
      { id: 'each', connected: true, fixed: true }
      // report runs after check: offering it would close a circle.
    ]);
    expect(runsAfterChoices(base, 'note').map(choice => choice.id)).toEqual(['extract']);
  });

  it('counts what a For each body reads, so no circle can form through it', () => {
    const base = normalizeStepWorkflow({
      schemaVersion: 2,
      steps: [
        { id: 'start', kind: 'start' },
        { id: 'list', kind: 'agent-step', instructions: 'l' },
        { id: 'ask', kind: 'agent-step', instructions: 'a' },
        { id: 'each', kind: 'for-each', items: 'steps.list.output.items' },
        {
          id: 'use',
          kind: 'agent-step',
          parent: 'each',
          instructions: 'u',
          variables: { a: 'steps.ask.output.answer' }
        }
      ]
    });
    expect(runsAfterChoices(base, 'ask').map(choice => choice.id)).not.toContain('each');
    expect(connect(base, 'each', 'ask').error.key).toBe('circle');
  });

  it('removes several selected connections together, or none of them', () => {
    const base = normalizeStepWorkflow({
      schemaVersion: 2,
      steps: [
        { id: 'start', kind: 'start' },
        { id: 'a', kind: 'agent-step', instructions: 'a' },
        { id: 'b', kind: 'agent-step', instructions: 'b' },
        { id: 'c', kind: 'agent-step', instructions: 'c', after: ['a', 'b'] }
      ]
    });
    const both = [
      { source: 'a', target: 'c' },
      { source: 'b', target: 'c' }
    ];
    expect(disconnectAll(base, both).workflow.steps.find(step => step.id === 'c').after).toBe(
      undefined
    );
    const withStart = [...both, { source: 'start', target: 'a' }];
    expect(disconnectAll(base, withStart).error.key).toBe('startStays');
  });

  it('draws no step and no Start connection as deletable, and survives a step whose parent is no For each', () => {
    const flow = flowOf(workflow());
    expect(flow.nodes.every(node => node.deletable === false)).toBe(true);
    expect(
      flow.edges.filter(edge => edge.data.kind === 'start').every(e => e.deletable === false)
    ).toBe(true);
    const broken = {
      schemaVersion: 2,
      steps: [
        { id: 'start', kind: 'start' },
        { id: 'a', kind: 'agent-step', instructions: 'a' },
        { id: 'lost', kind: 'agent-step', instructions: 'x', parent: 'a' },
        { id: 'typo', kind: 'agent-step', instructions: 'y', parent: 'eahc' }
      ]
    };
    expect(flowOf(broken).nodes.map(node => node.id)).toEqual(['start', 'a']);
  });

  it('opens a list-built workflow with one connection per dependency, and back unchanged', () => {
    let built = normalizeStepWorkflow({
      schemaVersion: 2,
      steps: [{ id: 'start', kind: 'start' }]
    });
    for (const kind of ['find-documents', 'agent-step', 'write-result']) {
      built = addStep(built, kind).workflow;
    }
    const flow = flowOf(built);
    expect(edgeIds(flow)).toEqual([
      'start->find_documents:start',
      'find_documents->agent_step:after',
      'agent_step->write_result:after'
    ]);
    // Opening the flow view and placing a node changes nothing the list shows.
    const placed = placeStep(withFullLayout(built), 'agent_step', { x: 10, y: 10 });
    expect(normalizeStepWorkflow(placed).steps).toEqual(built.steps);
  });

  it('a list edit folds a connection drawn on the canvas into the list order', () => {
    let built = normalizeStepWorkflow({
      schemaVersion: 2,
      steps: [
        { id: 'start', kind: 'start' },
        { id: 'a', kind: 'agent-step', instructions: 'a' },
        { id: 'b', kind: 'agent-step', instructions: 'b' },
        { id: 'c', kind: 'agent-step', instructions: 'c' }
      ]
    });
    built = connect(built, 'a', 'c').workflow;
    const edited = updateStep(built, 'b', { ...built.steps[2], title: 'B' });
    const after = Object.fromEntries(edited.steps.map(step => [step.id, step.after]));
    // The list order is the run order: c still runs after a, through b.
    expect(edited.steps.map(step => step.id)).toEqual(['start', 'a', 'b', 'c']);
    expect(after).toEqual({ start: undefined, a: undefined, b: ['a'], c: ['b'] });
  });

  it('says when a move in the list takes away a connection drawn on the canvas', () => {
    const built = withFullLayout(
      normalizeStepWorkflow({
        schemaVersion: 2,
        steps: [
          { id: 'start', kind: 'start' },
          { id: 'a', kind: 'agent-step', instructions: 'a' },
          { id: 'b', kind: 'agent-step', instructions: 'b', after: ['a'] }
        ]
      })
    );
    const result = moveStep(built, 'b', -1);
    expect(result.removed).toEqual({ from: 'a', to: 'b' });
    expect(result.workflow.steps.map(step => step.id)).toEqual(['start', 'b', 'a']);
  });

  describe('every shipped version 2 workflow', () => {
    // The marketplace has no version 2 workflow yet; its fixtures join here when it does.
    const dir = path.join(__dirname, '../../../server/defaults/workflows');
    const files = fs
      .readdirSync(dir)
      .map(name => path.join(dir, name))
      .filter(file => file.endsWith('.json'))
      .map(file => [path.basename(file), JSON.parse(fs.readFileSync(file, 'utf8'))])
      .filter(([, data]) => data.schemaVersion === 2);

    it('finds some', () => {
      expect(files.length).toBeGreaterThan(0);
    });

    it.each(files)('%s: one connection per dependency, and the steps unchanged', (_, data) => {
      const loaded = normalizeStepWorkflow(data);
      const flow = flowOf(loaded);
      const ids = new Set(loaded.steps.map(step => step.id));
      expect(flow.nodes.map(node => node.id).sort()).toEqual([...ids].sort());
      for (const step of loaded.steps) {
        for (const dependency of dependenciesOf(loaded.steps, step).keys()) {
          expect(
            flow.edges.some(edge => edge.source === dependency && edge.target === step.id)
          ).toBe(true);
        }
      }
      expect(normalizeStepWorkflow(withFullLayout(loaded)).steps).toEqual(loaded.steps);
    });
  });

  it('draws no connection from a step inside a For each to that For each', () => {
    const steps = [
      { id: 'start', kind: 'start', inputs: { topic: { type: 'text' } } },
      {
        id: 'loop',
        kind: 'for-each',
        items: { ref: 'input.topic' },
        collect: { ref: 'steps.check.output.answer' },
        repeat: { maxRounds: 3, until: { equals: [{ ref: 'steps.check.output.answer' }, 'yes'] } }
      },
      { id: 'check', kind: 'agent-step', parent: 'loop', instructions: 'Check it.' }
    ];
    expect([...dependenciesOf(steps, steps[1]).keys()]).toEqual([]);
    expect(
      flowOf({ schemaVersion: 2, steps }).edges.map(({ source, target }) => [source, target])
    ).toEqual([['start', 'loop']]);
  });
});
