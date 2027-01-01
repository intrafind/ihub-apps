// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { branchNotesOf } from '../steps/branchNotes';
import { holderOf, listOf, normalizeStepWorkflow, readsOf } from '../steps/stepListModel';

/**
 * The flow view of a version 2 workflow (#3774, #3784): the same definition
 * as the step list, drawn as nodes and connections.
 *
 * - Each step is a node; a For each is a frame that holds its body steps.
 * - A connection is an order: one for every step a step reads, waits for
 *   (`after`) or is routed to by a Branch arm. A top-level step that depends on
 *   nothing gets a connection from Start, which cannot be removed. A step that
 *   runs after a Branch arm whichever way the Branch goes also gets one from the
 *   Branch, so the drawing does not look as if it ran for that arm only.
 * - Drawing a connection writes `after`; removing one removes it. A read or a
 *   Branch arm is changed in the step's form, never on the canvas.
 * - Positions are kept in the workflow's `layout` (`{ <stepId>: { x, y } }`;
 *   a body step's position is inside its frame). A workflow without one is
 *   laid out top to bottom.
 *
 * Every function is pure. A refused change returns
 * `{ error: { key, fallback, params } }`; the params name steps by id.
 *
 * @module features/workflows/editor/flow/flowModel
 */

/** The size of a step node, in canvas units. */
export const NODE_WIDTH = 240;
export const NODE_HEIGHT = 72;
/** The space between two rows and two columns. */
const GAP_Y = 56;
const GAP_X = 40;
/** The inner margin of a For each frame; its header sits above the body. */
const FRAME_PAD = 24;
const FRAME_HEADER = 56;

/** A refusal the editor shows. */
const refuse = (key, fallback, params = {}) => ({ error: { key, fallback, params } });

/** Step id → the id of the Branch whose arm holds it, and which arm. */
function armsOf(steps) {
  const arms = new Map();
  for (const step of steps) {
    if (step.kind !== 'branch') continue;
    for (const id of step.ifTrue || []) arms.set(id, { branch: step.id, arm: 'true' });
    for (const id of step.ifFalse || []) arms.set(id, { branch: step.id, arm: 'false' });
  }
  return arms;
}

/**
 * The steps a step depends on directly, each with why: it reads it, waits for
 * it, or sits in its Branch arm. A read wins over the other two.
 *
 * @param {Object[]} steps
 * @param {Object} step
 * @returns {Map<string, {kind: 'reads'|'after'|'arm', arm?: 'true'|'false'}>}
 */
export function dependenciesOf(steps, step) {
  const ids = new Set(steps.map(entry => entry.id));
  const found = new Map();
  const arm = armsOf(steps).get(step.id);
  if (arm) found.set(arm.branch, { kind: 'arm', arm: arm.arm });
  for (const id of step.after || []) if (!found.has(id)) found.set(id, { kind: 'after' });
  for (const id of readsOf(step)) found.set(id, { kind: 'reads' });
  for (const id of found.keys()) if (!ids.has(id) || id === step.id) found.delete(id);
  // What a For each collects or stops on comes from its own body: no connection.
  if (step.kind === 'for-each') for (const { id } of bodyOf(steps, step.id)) found.delete(id);
  return found;
}

/** Every step of a For each body, at any depth. */
function bodyOf(steps, id) {
  return listOf(steps, id).flatMap(step => [
    step,
    ...(step.kind === 'for-each' ? bodyOf(steps, step.id) : [])
  ]);
}

/**
 * Whether `from` reaches `to` by following dependencies. A For each also
 * depends on what its body depends on, as on the server (`checkStepGraph`).
 */
function dependsOn(steps, from, to) {
  const byId = new Map(steps.map(step => [step.id, step]));
  const seen = new Set();
  const queue = [from];
  while (queue.length) {
    const id = queue.shift();
    if (id === to) return true;
    if (seen.has(id) || !byId.has(id)) continue;
    seen.add(id);
    const step = byId.get(id);
    const members = [step, ...(step.kind === 'for-each' ? bodyOf(steps, id) : [])];
    for (const member of members) {
      for (const dep of dependenciesOf(steps, member).keys()) {
        // A body step's dependency counts through its step in this list.
        queue.push(holderOf(byId, dep, step.parent ?? null) || dep);
      }
    }
  }
  return false;
}

/**
 * Rows of one list, top to bottom: a step sits one row below the lowest step
 * of its list it depends on.
 */
function rowsOf(steps, parent) {
  const byId = new Map(steps.map(step => [step.id, step]));
  const list = listOf(steps, parent);
  const row = new Map();
  // The row below the lowest step of this list that a step or its body depends on.
  const rowOf = step => {
    const members = [step, ...(step.kind === 'for-each' ? listOf(steps, step.id) : [])];
    const holders = members
      .flatMap(member => [...dependenciesOf(steps, member).keys()])
      .map(id => holderOf(byId, id, parent))
      .filter(holder => holder && holder !== step.id && row.has(holder));
    const first = step.kind === 'start' || parent !== null ? 0 : 1;
    return Math.max(first, ...holders.map(holder => row.get(holder) + 1));
  };
  for (const step of list) row.set(step.id, rowOf(step));
  const rows = [];
  for (const step of list) {
    const index = row.get(step.id);
    rows[index] ??= [];
    rows[index].push(step);
  }
  return rows.filter(Boolean);
}

/**
 * Positions and sizes of every step when nothing is stored: each list top to
 * bottom, the steps of one row side by side, a frame around each body.
 *
 * @param {Object[]} steps
 * @returns {Map<string, {x: number, y: number, width: number, height: number}>}
 */
export function autoLayout(steps) {
  const placed = new Map();
  const sizeOf = step => placed.get(step.id) || { width: NODE_WIDTH, height: NODE_HEIGHT };
  const layoutList = (parent, originX, originY) => {
    const rows = rowsOf(steps, parent);
    // Frames first, so a row knows how wide and tall they are.
    for (const row of rows) {
      for (const step of row) {
        if (step.kind === 'for-each') {
          const inner = layoutList(step.id, FRAME_PAD, FRAME_HEADER);
          placed.set(step.id, {
            x: 0,
            y: 0,
            width: Math.max(NODE_WIDTH + 2 * FRAME_PAD, inner.width + 2 * FRAME_PAD),
            height: Math.max(NODE_HEIGHT, inner.height) + FRAME_HEADER + FRAME_PAD
          });
        }
      }
    }
    const widths = rows.map(
      row => row.reduce((sum, step) => sum + sizeOf(step).width, 0) + GAP_X * (row.length - 1)
    );
    const width = Math.max(0, ...widths);
    let y = originY;
    rows.forEach((row, index) => {
      let x = originX + (width - widths[index]) / 2;
      let tallest = 0;
      for (const step of row) {
        const size = sizeOf(step);
        placed.set(step.id, { ...size, x, y });
        x += size.width + GAP_X;
        tallest = Math.max(tallest, size.height);
      }
      y += tallest + GAP_Y;
    });
    return { width, height: Math.max(0, y - originY - GAP_Y) };
  };
  layoutList(null, 0, 0);
  return placed;
}

/** The size of a frame that holds its body steps at their positions. */
function frameSize(bodyPositions) {
  let width = NODE_WIDTH + 2 * FRAME_PAD;
  let height = NODE_HEIGHT + FRAME_HEADER + FRAME_PAD;
  for (const { x, y } of bodyPositions) {
    width = Math.max(width, x + NODE_WIDTH + FRAME_PAD);
    height = Math.max(height, y + NODE_HEIGHT + FRAME_PAD);
  }
  return { width, height };
}

/**
 * The nodes and connections of a workflow, for React Flow. A frame comes
 * before its body steps, as React Flow needs.
 *
 * @param {Object} workflow
 * @returns {{nodes: Object[], edges: Object[]}}
 */
export function flowOf(workflow) {
  const steps = workflow?.steps || [];
  const positions = positionsOf(steps, workflow?.layout || {});
  // A body step is drawn only inside a For each; one whose parent is none is left out.
  const frames = new Set(steps.filter(step => step.kind === 'for-each').map(step => step.id));
  const nodes = steps
    .filter(step => !isBody(step) || frames.has(step.parent))
    .map(step => nodeOf(steps, step, positions));
  // React Flow draws a child only after its parent.
  nodes.sort((a, b) => (a.parentId ? 1 : 0) - (b.parentId ? 1 : 0));
  return { nodes, edges: steps.flatMap(step => edgesInto(steps, step)) };
}

/** Whether a step sits in a For each body. */
const isBody = step => step.parent !== undefined && step.parent !== null;

/**
 * Where each step is drawn: its stored place; a step without one goes below
 * the lowest stored step of its list; a list with none is laid out anew.
 */
function positionsOf(steps, stored) {
  const auto = autoLayout(steps);
  const lowest = new Map();
  const below = parent => {
    const key = parent ?? '';
    if (!lowest.has(key)) {
      const ys = listOf(steps, parent)
        .filter(entry => stored[entry.id])
        .map(entry => stored[entry.id].y + (auto.get(entry.id)?.height || NODE_HEIGHT));
      lowest.set(key, Math.max(...ys) + GAP_Y);
    }
    const y = lowest.get(key);
    lowest.set(key, y + NODE_HEIGHT + GAP_Y);
    return { x: parent ? FRAME_PAD : 0, y };
  };
  const positionOf = step => {
    if (stored[step.id]) return stored[step.id];
    const parent = step.parent ?? null;
    if (!listOf(steps, parent).some(entry => stored[entry.id])) {
      // A step whose parent is no For each is not drawn; it has no place.
      const { x, y } = auto.get(step.id) || { x: 0, y: 0 };
      return { x, y };
    }
    return below(parent);
  };
  return new Map(steps.map(step => [step.id, positionOf(step)]));
}

/** The React Flow node of a step; a For each is a frame sized to its body. */
function nodeOf(steps, step, positions) {
  const { x, y } = positions.get(step.id);
  const node = {
    id: step.id,
    type: step.kind === 'for-each' ? 'forEachFrame' : 'step',
    position: { x, y },
    data: { step },
    // A step is removed in its panel, never by the delete key on the canvas.
    deletable: false,
    ...(isBody(step) ? { parentId: step.parent, extent: 'parent' } : {})
  };
  if (step.kind === 'for-each') {
    node.style = frameSize(listOf(steps, step.id).map(entry => positions.get(entry.id)));
  }
  return node;
}

/** The connections into a step: one per dependency, or one from Start. */
function edgesInto(steps, step) {
  if (step.kind === 'start') return [];
  const deps = dependenciesOf(steps, step);
  const start = steps.find(entry => entry.kind === 'start');
  if (deps.size === 0 && !isBody(step) && start) {
    return [
      {
        id: `${start.id}->${step.id}`,
        source: start.id,
        target: step.id,
        data: { kind: 'start' },
        deletable: false
      }
    ];
  }
  const edges = [...deps].map(([source, why]) => ({
    id: `${source}->${step.id}`,
    source,
    target: step.id,
    data: { kind: why.kind, ...(why.arm ? { arm: why.arm } : {}) },
    deletable: why.kind === 'after'
  }));
  // A step behind an arm that is in none also runs the other way: drawn from the Branch.
  const { either } = branchNotesOf(steps, step);
  if (either && !deps.has(either)) {
    edges.push({
      id: `${either}->${step.id}`,
      source: either,
      target: step.id,
      data: { kind: 'either' },
      deletable: false
    });
  }
  return edges;
}

/** The workflow with new steps, kept in dependency order, `after` as drawn. */
function withSteps(workflow, steps) {
  return normalizeStepWorkflow({ ...workflow, steps }, { keepAfter: true, chain: false });
}

/**
 * Draws a connection: `target` runs after `source`.
 *
 * @param {Object} workflow
 * @param {string} source
 * @param {string} target
 * @returns {{workflow: Object}|{error: Object}}
 */
export function connect(workflow, source, target) {
  const steps = workflow.steps || [];
  const from = steps.find(step => step.id === source);
  const to = steps.find(step => step.id === target);
  if (!from || !to || source === target)
    return refuse('cannotConnect', 'These steps cannot be connected');
  if (to.kind === 'start') return refuse('startFirst', 'Nothing runs before Start');
  if (from.kind === 'start') {
    return refuse('afterStart', 'Every step already runs after Start');
  }
  if ((from.parent ?? null) !== (to.parent ?? null)) {
    return refuse(
      'sameFrame',
      'A step inside a For each connects only to steps of the same For each',
      { step: source, other: target }
    );
  }
  if (dependenciesOf(steps, to).has(source)) return { workflow };
  if (dependsOn(steps, source, target)) {
    return refuse('circle', '“{{step}}” already runs after “{{other}}”', {
      step: source,
      other: target
    });
  }
  const next = steps.map(step =>
    step.id === target ? { ...step, after: [...(step.after || []), source] } : step
  );
  return { workflow: withSteps(workflow, next) };
}

/**
 * Removes a connection drawn as `after`. A read or a Branch arm stays: it is
 * changed in the step's form.
 *
 * @param {Object} workflow
 * @param {string} source
 * @param {string} target
 * @returns {{workflow: Object}|{error: Object}}
 */
export function disconnect(workflow, source, target) {
  const steps = workflow.steps || [];
  const to = steps.find(step => step.id === target);
  const why = to ? dependenciesOf(steps, to).get(source) : null;
  if (!why) {
    const from = steps.find(step => step.id === source);
    return from?.kind === 'start'
      ? refuse('startStays', 'Every step runs after Start')
      : refuse('cannotDisconnect', 'This connection cannot be removed');
  }
  if (why.kind === 'reads') {
    return refuse(
      'readStays',
      '“{{step}}” uses the result of “{{other}}”. Change that in its form.',
      {
        step: target,
        other: source
      }
    );
  }
  if (why.kind === 'arm') {
    return refuse('armStays', 'Change the arms of “{{other}}” in its form.', {
      step: target,
      other: source
    });
  }
  const next = steps.map(step => {
    if (step.id !== target) return step;
    const after = (step.after || []).filter(id => id !== source);
    const { after: _after, ...rest } = step;
    return after.length ? { ...rest, after } : rest;
  });
  return { workflow: withSteps(workflow, next) };
}

/**
 * Removes several connections at once, as when a selection is deleted. The
 * first refusal stops it, and nothing is removed.
 *
 * @param {Object} workflow
 * @param {Array<{source: string, target: string}>} connections
 * @returns {{workflow: Object}|{error: Object}}
 */
export function disconnectAll(workflow, connections) {
  let next = workflow;
  for (const { source, target } of connections) {
    const result = disconnect(next, source, target);
    if (result.error) return result;
    next = result.workflow;
  }
  return { workflow: next };
}

/**
 * The steps a step may run after on the canvas: the other steps of its list,
 * without those that already run after it. Each says whether it is drawn and
 * whether the connection can be removed here.
 *
 * @param {Object} workflow
 * @param {string} id
 * @returns {Array<{id: string, connected: boolean, fixed: boolean}>}
 */
export function runsAfterChoices(workflow, id) {
  const steps = workflow.steps || [];
  const step = steps.find(entry => entry.id === id);
  if (!step || step.kind === 'start') return [];
  const deps = dependenciesOf(steps, step);
  return listOf(steps, step.parent ?? null)
    .filter(entry => entry.id !== id && entry.kind !== 'start')
    .filter(entry => deps.has(entry.id) || !dependsOn(steps, entry.id, id))
    .map(entry => ({
      id: entry.id,
      connected: deps.has(entry.id),
      fixed: deps.has(entry.id) && deps.get(entry.id).kind !== 'after'
    }));
}

/**
 * Keeps where a step was dropped. A position is rounded to whole units.
 *
 * @param {Object} workflow
 * @param {string} id
 * @param {{x: number, y: number}} position
 * @returns {Object}
 */
export function placeStep(workflow, id, { x, y }) {
  return {
    ...workflow,
    layout: { ...workflow.layout, [id]: { x: Math.round(x), y: Math.round(y) } }
  };
}

/**
 * The workflow with every step placed where it is drawn now, so that later
 * moves keep the picture.
 *
 * @param {Object} workflow
 * @returns {Object}
 */
export function withFullLayout(workflow) {
  const { nodes } = flowOf(workflow);
  const layout = {};
  for (const node of nodes) {
    layout[node.id] = { x: Math.round(node.position.x), y: Math.round(node.position.y) };
  }
  return { ...workflow, layout };
}
