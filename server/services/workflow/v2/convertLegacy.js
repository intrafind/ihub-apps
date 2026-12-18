// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Turn a legacy workflow (`nodes`, `edges`) into a draft of a version 2
 * workflow (`steps`), with a report that says for each node what it became
 * and what could not be carried over (#3774, #3784).
 *
 * The draft is for an admin to review in the step editor, never saved by
 * itself: a legacy workflow keeps state in free variables, templates and
 * JavaScript expressions, and the new steps read named references only. What
 * maps one to one is mapped; everything else is named in the report.
 *
 * | Legacy node | Becomes |
 * |---|---|
 * | `start` | Start, with `inputVariables` as `inputs` |
 * | `prompt` | Agent step (with `outputSchema` when the node has one) |
 * | `human` | Ask a person; its conditional edges become Branch steps |
 * | `decision` | nothing: its expression is reported, its targets follow in order |
 * | `loop` (forEach) | For each; a `while` loop is reported and its body runs once |
 * | `query-plan` + `corpus-search` | one Find documents |
 * | `structured-record` | nothing: its schema becomes the output schema of the prompt it reads |
 * | `quote-validator` | Check |
 * | `template-render` | Write result |
 * | `tool`, `memory` | Action |
 * | `end` | the workflow's `results` |
 * | `transform` | references where it only copies; otherwise reported |
 * | `progress` | dropped, reported |
 * | `inbox-load`, `planner`, `verifier`, `inbox-finalize` | not converted (planned mode) |
 *
 * Edges become `after`. An edge back to an earlier node (a cycle) is reported.
 *
 * @module services/workflow/v2/convertLegacy
 */

/** What became of a node. */
export const NODE_OUTCOMES = Object.freeze({
  /** One step does what the node did. */
  CONVERTED: 'converted',
  /** A step, but something of the node is left to do by hand. */
  PARTIAL: 'partial',
  /** Folded into another step, or into the workflow's results. */
  MERGED: 'merged',
  /** Nothing: what the node did is not needed, or is named in the notes. */
  DROPPED: 'dropped',
  /** Nothing, and the workflow needs a person to rebuild it. */
  NOT_CONVERTED: 'not-converted'
});

/**
 * What the report can say about a node, by code, in English. A note carries
 * its code and values, so a page can show it in its own language
 * (`admin.workflows.convertNotes.<code>`), and this text as the fallback.
 */
export const NOTE_TEXTS = Object.freeze({
  cycle:
    'Goes back to "{{target}}" (a cycle): the steps run once. A For each in repeat mode can redo work.',
  answerFields: 'Reads {{names}}: a question returns one answer, not fields.',
  engineOnly: 'Leaves out what only the old engine knew: {{names}}.',
  unknownValues: 'Reads values no earlier step provides: {{names}}. Bind them by hand.',
  selfRead: 'Read its own earlier answer ({{names}}): a step reads it only in repeat mode.',
  oneLanguage: 'Keeps only the "{{language}}" text; a step takes one language.',
  webSearch: 'Searched the web: the step does too, with the platform’s web search (web-search).',
  inputFiles: 'Read uploaded files: pass them as a value of a Start input of type files.',
  systemTools: 'Used platform tools ({{names}}), which steps do not offer.',
  thinking: 'Its thinking setting is left out.',
  moreFields: 'Asked for more fields (such as feedback): a question takes one answer.',
  showData: 'Showed data next to the question: name it in the question with a value.',
  queryPlanMerged: 'Its query plan is the refine rounds of "{{step}}".',
  extraQueries: 'Its extra queries are left out.',
  nestedLoop: 'A loop inside a loop: its steps run once per item of the outer For each.',
  conditionLoop:
    'A "{{mode}}" loop with a condition: not converted. Its steps run once; rebuild it as a For each in repeat mode.',
  unknownItems: 'Goes through "{{name}}", which no step provides. Set its items by hand.',
  checkWithoutRecords: 'Checked records that no step provides: not converted.',
  quoteCheck:
    'Checked every quote character by character; a Check grades with a model. Review the criterion.',
  toolAction:
    'Called the tool "{{tool}}": name the integration action it is now (integration:action).',
  unboundArguments: 'Some arguments read values no step provides. Bind them by hand.',
  memoryWrite: 'A memory "{{operation}}": not converted. A workflow writes no memory.',
  memoryRead:
    'Read the notes of an agent profile; the Action reads the notes of the person the run acts for.',
  schemaMerged: 'Its schema is the output schema of "{{step}}".',
  recordWithoutPrompt: 'Its input is not the answer of a prompt: not converted.',
  copyOnly: 'Only copied values: the steps read them where they come from.',
  transformChanges:
    'Changed values (counted, pushed or computed them): not converted. A step reads values as they are.',
  decision:
    'Decided with "{{expression}}": not converted. Rebuild it as a Branch with a condition.',
  progress: 'A progress message: dropped. A step can show one in its progress field.',
  endText: 'Ended with the text "{{text}}": a Write result can write it.',
  endStatus: 'Ended with the status "{{status}}"; a run ends done.',
  plannedMode: 'Part of an agent that plans its own tasks: not converted.',
  unknownType: 'A node of type "{{type}}": not converted.',
  queryPlanUnused: 'A query plan no corpus search reads: not converted.',
  conditionalEdges: 'Its edges have conditions, which are left out: the next steps always run.',
  severalEnds: 'One of several ends: the draft returns the results of all of them.',
  inputType: 'The input "{{name}}" of type "{{type}}" became text.',
  selectWithoutOptions: 'The select input "{{name}}" has no options: it became text.',
  optionLabels: 'The option labels of "{{name}}" are left out: the start dialog shows the values.'
});

/** A note of the report: `{ code, values, text }`, `text` in English. */
function noteOf(code, values) {
  const text = NOTE_TEXTS[code].replace(/\{\{(\w+)\}\}/g, (_, name) => String(values[name] ?? ''));
  return { code, values, text };
}

const PLANNED_MODE_NODES = new Set(['inbox-load', 'planner', 'verifier', 'inbox-finalize']);

/** Variables the legacy engine sets by itself: nothing in the new steps reads them. */
const ENGINE_VARIABLE =
  /^_(?:currentStep|totalNodes|currentNodeIteration|loopHuman|loopTotal|loopIndex|workflow|nodeIteration)/;

/** A text of a language map, in `language`, else English, else the first one. */
function localized(value, language) {
  if (typeof value === 'string') return value;
  if (!value || typeof value !== 'object') return '';
  return value[language] ?? value.en ?? Object.values(value)[0] ?? '';
}

/** Whether a language map holds texts that the draft (one language) drops. */
function hasOtherLanguages(value, language) {
  return value && typeof value === 'object' && Object.keys(value).some(key => key !== language);
}

/** A title of the draft from a node's name: the map as it is, else nothing. */
function titleOf(node) {
  const name = node?.name;
  if (typeof name === 'string' && name.trim()) return name.slice(0, 500);
  if (name && typeof name === 'object') {
    const entries = Object.entries(name).filter(
      ([key, text]) => /^[a-z]{2}(?:-[A-Z]{2})?$/.test(key) && typeof text === 'string' && text
    );
    if (entries.length) return Object.fromEntries(entries.map(([k, v]) => [k, v.slice(0, 500)]));
  }
  return undefined;
}

/**
 * A legacy path (`$.data.a.b`, `data.a.b` or `a.b`) as its variable and the
 * rest: `{ name: 'a', rest: ['b'] }`.
 */
export function pathOf(text) {
  const clean = String(text ?? '')
    .trim()
    .replace(/^\$\.?/, '')
    .replace(/^data\./, '')
    .replace(/\[(\d+)\]/g, '.$1');
  const parts = clean.split('.').filter(Boolean);
  if (!parts.length || !/^[A-Za-z_][\w-]*$/.test(parts[0])) return null;
  return { name: parts[0], rest: parts.slice(1) };
}

/** An edge condition that always holds: the edge is followed as if it had none. */
const ALWAYS = Symbol('always');

/**
 * The condition of a Branch for a legacy edge after a question: on the
 * person's answer, as the legacy engine checked it. `ALWAYS` for an edge that
 * is always followed; null for one the new steps cannot check (`never`,
 * `expression`, `llm`, or no value to compare).
 *
 * @param {Object} condition - The edge's `condition`.
 * @param {string} answer - The reference of the question's answer.
 * @returns {Object|symbol|null}
 */
export function answerConditionOf(condition, answer) {
  const type = condition?.type || (condition?.value !== undefined ? 'equals' : 'always');
  if (type === 'always') return ALWAYS;
  if (type === 'exists') return { exists: { ref: answer } };
  if (condition.value === undefined) return null;
  if (type === 'equals') return { equals: [{ ref: answer }, condition.value] };
  if (type === 'contains') return { contains: [{ ref: answer }, condition.value] };
  return null;
}

/** How a Branch's title names one condition on the answer. */
function conditionLabelOf(condition) {
  if (condition.exists) return 'given';
  const [, value] = condition.equals || condition.contains;
  return condition.contains ? `containing "${value}"` : `"${value}"`;
}

/**
 * Convert one legacy workflow.
 *
 * @param {Object} legacy - The legacy workflow file.
 * @param {Object} [options]
 * @param {string} [options.language='en'] - The language of the texts the draft keeps.
 * @param {string} [options.id] - The draft's id (default `<id>-steps`).
 * @param {(toolId: string) => string|null} [options.actionOfTool] - The `integration:action`
 *   of a legacy tool id, when an installed integration offers it.
 * @returns {{workflow: Object, report: Array<Object>}}
 */
export function convertLegacyWorkflow(legacy, options = {}) {
  const language = options.language || 'en';
  const nodes = Array.isArray(legacy?.nodes) ? legacy.nodes : [];
  const edges = Array.isArray(legacy?.edges) ? legacy.edges : [];
  const byId = new Map(nodes.map(node => [node.id, node]));
  const report = [];
  const notesOf = new Map();
  const outcomeOf = new Map();
  const note = (nodeId, code, values = {}) => {
    if (!notesOf.has(nodeId)) notesOf.set(nodeId, []);
    notesOf.get(nodeId).push(noteOf(code, values));
  };

  // ---- step ids: unique, valid names --------------------------------------
  const used = new Set();
  const stepIdOf = new Map();
  for (const node of nodes) {
    let base = String(node.id ?? 'step')
      .replace(/[^A-Za-z0-9_-]/g, '-')
      .replace(/^[^A-Za-z_]+/, '');
    if (!base) base = `step-${node.type || 'node'}`;
    base = base.slice(0, 56);
    let id = base;
    for (let i = 2; used.has(id); i += 1) id = `${base}-${i}`;
    used.add(id);
    stepIdOf.set(node.id, id);
  }
  const freshId = base => {
    let id = base.slice(0, 56);
    for (let i = 2; used.has(id); i += 1) id = `${base.slice(0, 56)}-${i}`;
    used.add(id);
    return id;
  };

  // ---- the order: a walk along the edges from the start --------------------
  const outgoing = new Map();
  const incoming = new Map();
  for (const edge of edges) {
    if (!byId.has(edge.source) || !byId.has(edge.target)) continue;
    if (!outgoing.has(edge.source)) outgoing.set(edge.source, []);
    outgoing.get(edge.source).push(edge);
    if (!incoming.has(edge.target)) incoming.set(edge.target, []);
    incoming.get(edge.target).push(edge);
  }
  // Reverse post-order of a walk along the edges from the start: every edge
  // that is not a cycle points forward. An edge to a node still being walked
  // goes back (a cycle).
  const backEdges = new Set();
  const finished = [];
  const state = new Map(); // id → 'open' | 'done'
  const walk = id => {
    state.set(id, 'open');
    for (const edge of outgoing.get(id) || []) {
      const next = state.get(edge.target);
      if (next === 'open') backEdges.add(edge);
      else if (!next) walk(edge.target);
    }
    // A loop's body comes right after the loop, before what follows it.
    for (const child of nodes) {
      if (child.parentId === id && !state.has(child.id) && !incomingInBody(child)) walk(child.id);
    }
    state.set(id, 'done');
    finished.push(id);
  };
  /** Whether a node of a body is reached from another node of the same body. */
  function incomingInBody(child) {
    return (incoming.get(child.id) || []).some(
      edge => byId.get(edge.source)?.parentId === child.parentId
    );
  }
  const roots = [
    ...nodes.filter(node => node.type === 'start'),
    // A body's first node is reached through its loop.
    ...nodes.filter(node => node.type !== 'start' && !incoming.has(node.id) && !node.parentId)
  ];
  // Walked last, listed first: the Start's walk comes first, then the nodes
  // no edge leads to, in the order of the file.
  for (const node of [...roots].reverse()) if (!state.has(node.id)) walk(node.id);
  for (const node of nodes) if (!state.has(node.id)) walk(node.id);
  const order = finished.reverse();
  const position = new Map(order.map((id, index) => [id, index]));
  // A loop comes before the nodes of its body.
  for (let i = 0; i < order.length; i += 1) {
    const parentId = byId.get(order[i])?.parentId;
    const at = parentId ? order.indexOf(parentId) : -1;
    if (at > i) {
      const [loopId] = order.splice(at, 1);
      order.splice(i, 0, loopId);
      i = -1;
      order.forEach((id, index) => position.set(id, index));
    }
  }

  for (const edge of edges) {
    if (!byId.has(edge.source) || !byId.has(edge.target)) continue;
    if (backEdges.has(edge)) {
      note(edge.source, 'cycle', { target: edge.target });
    }
  }

  // ---- variables → references ---------------------------------------------
  /** Legacy variable → { ref, loop? } (loop: only inside that For each). */
  const variables = new Map();
  const loops = new Map(); // node id → { stepId, forEach }
  let setter = null; // the node whose variables are being set
  const setVariable = (name, ref, loop = null, body = null) => {
    if (typeof name === 'string' && name) variables.set(name, { ref, loop, body, owner: setter });
  };
  /** The converted For each a node sits in, by the loop's node id, or null. */
  const bodyOf = node => {
    for (let at = node?.parentId; at; at = byId.get(at)?.parentId) {
      if (loops.get(at)?.forEach) return at;
    }
    return null;
  };

  // ---- first pass: what each node will be, and the variables it sets -------
  const plans = new Map();
  const planOf = id => plans.get(id);
  // A query plan folds into the corpus search that reads it.
  const queryPlans = new Map(); // outputVar → node
  for (const id of order) {
    const node = byId.get(id);
    const config = node.config || {};
    const stepId = stepIdOf.get(id);
    setter = id;
    const body = bodyOf(node);
    switch (node.type) {
      case 'start':
        for (const input of config.inputVariables || []) {
          if (input?.name) setVariable(input.name, `input.${input.name}`);
        }
        plans.set(id, { kind: 'start' });
        break;
      case 'prompt':
        setVariable(
          config.outputVariable,
          `steps.${stepId}.output.${config.outputSchema ? 'data' : 'text'}`,
          null,
          body
        );
        plans.set(id, { kind: 'agent-step' });
        break;
      case 'human':
        setVariable(config.outputVariable, `steps.${stepId}.output.answer`, null, body);
        setVariable(`humanResponse_${id}`, `steps.${stepId}.output.answer`, null, body);
        plans.set(id, { kind: 'ask-person' });
        break;
      case 'tool':
        setVariable(config.outputVariable, `steps.${stepId}.output.result`, null, body);
        plans.set(id, { kind: 'action' });
        break;
      case 'memory':
        setVariable(config.outputVariable, `steps.${stepId}.output.text`, null, body);
        plans.set(id, { kind: config.operation === 'read' ? 'action' : null });
        break;
      case 'query-plan':
        if (config.outputVar) queryPlans.set(config.outputVar, node);
        plans.set(id, { kind: null, mergedInto: 'find-documents' });
        break;
      case 'corpus-search':
        setVariable(config.corpusVar, `steps.${stepId}.output.documents`, null, body);
        setVariable(config.coverageVar, `steps.${stepId}.output.coverage`, null, body);
        plans.set(id, { kind: 'find-documents' });
        break;
      case 'loop': {
        // A For each holds no For each: an inner loop's steps join the outer one.
        const forEach = (config.mode || 'forEach') === 'forEach' && Boolean(config.array) && !body;
        loops.set(id, { stepId, forEach });
        if (forEach) setVariable(config.itemVariable, 'item', id);
        if (forEach) setVariable(config.outputVariable, `steps.${stepId}.output.items`);
        plans.set(id, { kind: forEach ? 'for-each' : null });
        break;
      }
      case 'structured-record':
        plans.set(id, { kind: null, mergedInto: 'agent-step' });
        break;
      case 'quote-validator':
        plans.set(id, { kind: 'check' });
        break;
      case 'template-render':
        setVariable(config.outputVariable, `steps.${stepId}.output.artifact`, null, body);
        plans.set(id, { kind: 'write-result' });
        break;
      default:
        plans.set(id, { kind: null });
    }
  }

  // A structured record names the output of a prompt: that prompt answers in
  // its schema, and its records are what the For each collects.
  const recordSchemas = new Map(); // prompt node id → schema
  for (const id of order) {
    const node = byId.get(id);
    if (node.type !== 'structured-record') continue;
    const config = node.config || {};
    const input = pathOf(config.inputPath);
    const prompt = nodes.find(
      candidate => candidate.type === 'prompt' && candidate.config?.outputVariable === input?.name
    );
    const loop = node.parentId ? loops.get(node.parentId) : null;
    setter = node.parentId || id;
    if (prompt && config.schema) {
      recordSchemas.set(prompt.id, config.schema);
      setVariable(prompt.config.outputVariable, `steps.${stepIdOf.get(prompt.id)}.output.data`);
      planOf(id).mergedInto = stepIdOf.get(prompt.id);
      if (loop?.forEach && config.recordsVar) {
        setVariable(config.recordsVar, `steps.${loop.stepId}.output.items`);
        planOf(node.parentId).collect = `steps.${stepIdOf.get(prompt.id)}.output.data`;
      }
    } else {
      planOf(id).mergedInto = null;
    }
  }
  // A transform that only copies one variable into another is a reference.
  for (const id of order) {
    const node = byId.get(id);
    if (node.type !== 'transform') continue;
    const operations = Array.isArray(node.config?.operations) ? node.config.operations : [];
    setter = id;
    const copies = operations.filter(
      op => typeof op?.copy === 'string' && typeof op?.to === 'string'
    );
    for (const op of copies) {
      const from = pathOf(op.copy);
      const to = pathOf(op.to);
      const known = from && variables.get(from.name);
      if (known && to && to.rest.length === 0) {
        setVariable(to.name, [known.ref, ...from.rest].join('.'), known.loop);
      }
    }
    planOf(id).copiesOnly = copies.length === operations.length && operations.length > 0;
  }

  /** The reference of a legacy path, as the node `reader` reads it, or null. */
  const refOf = (text, loopId = null, reader = null) => {
    const path = pathOf(text);
    if (!path) return null;
    if (path.name === 'item' && loopId) return ['item', ...path.rest].join('.');
    const known = variables.get(path.name);
    if (!known) return null;
    if (known.loop && known.loop !== loopId) return null;
    // A value a later step sets (along a cycle) is not there yet.
    if (reader && known.owner && position.get(known.owner) >= position.get(reader)) {
      return known.owner === reader ? `steps.${stepIdOf.get(reader)}.self` : null;
    }
    // A step outside a For each reads its body through the For each's output.
    if (known.body && known.body !== loopId)
      return `steps.${loops.get(known.body).stepId}.output.items`;
    return [known.ref, ...path.rest].join('.');
  };

  /**
   * A legacy template as a template of the new steps: every `{{a.b}}` and
   * `${$.data.a.b}` of a known variable reads a value of the same name, bound
   * to its reference. What it cannot bind is noted.
   */
  const templateOf = (nodeId, text, loopId, extra = {}) => {
    const bound = {};
    const unknown = new Set();
    const engineOnly = new Set();
    const selfRead = new Set();
    const answerFields = new Set();
    let out = String(text ?? '').replace(/\$\{\s*\$\.data\.([\w.[\]-]+)\s*\}/g, '{{$1}}');
    out = out.replace(/\{\{\s*([#/]?)([^{}]*?)\s*\}\}/g, (whole, sigil, inner) => {
      // Block helpers keep their shape; their argument is bound like a value.
      const parts = inner.split(/\s+/);
      const target = sigil === '#' ? parts[1] : sigil === '/' ? null : parts[0];
      if (!target || target === 'this' || target.startsWith('this.') || target.startsWith('@')) {
        return whole;
      }
      const path = pathOf(target);
      if (!path) return whole;
      if (ENGINE_VARIABLE.test(path.name)) {
        engineOnly.add(path.name);
        return sigil ? whole : '';
      }
      const ref = Object.hasOwn(extra, path.name)
        ? extra[path.name]
        : refOf(target, loopId, nodeId);
      if (!ref) {
        unknown.add(path.name);
        return whole;
      }
      if (ref.endsWith('.self')) {
        selfRead.add(path.name);
        return whole;
      }
      // The name reads its variable; the rest of the path stays in the template.
      const known = Object.hasOwn(extra, path.name)
        ? { ref: extra[path.name] }
        : variables.get(path.name);
      // A body's value read after its For each is the For each's list.
      bound[path.name] =
        known?.body && known.body !== loopId
          ? `steps.${loops.get(known.body).stepId}.output.items`
          : (known?.ref ?? 'item');
      if (path.rest.length && known?.ref.endsWith('.output.answer')) {
        answerFields.add(target);
      }
      // `data.x`, `$.data.x` and `x[0]` become the name that is bound, as
      // the template of the new steps reads it.
      const normalised = [path.name, ...path.rest].join('.');
      return normalised === target ? whole : whole.replace(target, normalised);
    });
    // What is left of a marker that only showed the engine's counters, such
    // as "[Step /, iteration ]", goes too.
    if (engineOnly.size) {
      out = out.replace(/\[[A-Za-z\s]*[/,][A-Za-z\s/,]*\]\s*/g, '');
    }
    if (answerFields.size) {
      note(nodeId, 'answerFields', { names: [...answerFields].join(', ') });
    }
    if (engineOnly.size) {
      note(nodeId, 'engineOnly', { names: [...engineOnly].join(', ') });
    }
    if (unknown.size) {
      note(nodeId, 'unknownValues', { names: [...unknown].join(', ') });
    }
    if (selfRead.size) {
      note(nodeId, 'selfRead', { names: [...selfRead].join(', ') });
    }
    return {
      text: out.trim(),
      bound,
      complete: unknown.size === 0 && selfRead.size === 0 && answerFields.size === 0
    };
  };

  // ---- second pass: the steps ---------------------------------------------
  const steps = [];
  const stepOfNode = new Map();
  const results = {};

  /** The steps a node runs after: the steps its incoming edges come from. */
  const predecessorSteps = (id, seen = new Set()) => {
    const out = new Set();
    for (const edge of incoming.get(id) || []) {
      const source = edge.source;
      if (seen.has(source)) continue;
      if (position.get(source) >= position.get(id) && byId.get(id)?.parentId !== source) continue;
      seen.add(source);
      // A step of another For each body is read through its For each.
      const sourceNode = byId.get(source);
      const node = byId.get(id);
      if (stepOfNode.has(source) && (sourceNode.parentId || null) === (node.parentId || null)) {
        out.add(stepOfNode.get(source));
      } else if (
        stepOfNode.has(sourceNode.parentId) &&
        sourceNode.parentId !== node.parentId &&
        sourceNode.parentId !== id
      ) {
        out.add(stepOfNode.get(sourceNode.parentId));
      } else if (!stepOfNode.has(source)) {
        for (const earlier of predecessorSteps(source, seen)) out.add(earlier);
      }
    }
    return out;
  };

  const parentOf = node => {
    const body = bodyOf(node);
    return body ? loops.get(body).stepId : undefined;
  };

  const push = (node, step, outcome) => {
    const parent = parentOf(node);
    const after = [...predecessorSteps(node.id)].filter(id => id !== step.id && id !== parent);
    const title = titleOf(node);
    const full = {
      id: step.id,
      kind: step.kind,
      ...(title ? { title } : {}),
      ...(parent ? { parent } : {}),
      ...step.fields,
      ...(after.length ? { after } : {})
    };
    steps.push(full);
    stepOfNode.set(node.id, step.id);
    outcomeOf.set(node.id, outcome);
    return full;
  };

  for (const id of order) {
    const node = byId.get(id);
    const config = node.config || {};
    const stepId = stepIdOf.get(id);
    const loopId = bodyOf(node);
    switch (node.type) {
      case 'start': {
        const inputs = {};
        for (const input of config.inputVariables || []) {
          if (!input?.name || !/^[A-Za-z_][\w-]{0,63}$/.test(input.name)) continue;
          inputs[input.name] = startInputOf(input, language, (code, values) =>
            note(id, code, values)
          );
        }
        push(node, { id: stepId, kind: 'start', fields: { inputs } }, NODE_OUTCOMES.CONVERTED);
        break;
      }
      case 'prompt': {
        const instructions = templateOf(id, localized(config.prompt, language), loopId);
        const system = localized(config.system, language);
        const schema = config.outputSchema || recordSchemas.get(id) || null;
        const fields = {
          instructions: instructions.text || 'Describe what this step should do.',
          ...(system ? { system: templateOf(id, system, loopId).text } : {}),
          ...(Object.keys(instructions.bound).length
            ? {
                variables: Object.fromEntries(
                  Object.entries(instructions.bound).map(([name, ref]) => [name, { ref }])
                )
              }
            : {}),
          ...(schema && typeof schema === 'object' ? { outputSchema: schema } : {}),
          ...(toolsOf(config).length || config.webSearch
            ? { tools: [...toolsOf(config), ...(config.webSearch ? [WEB_SEARCH] : [])] }
            : {}),
          ...(Number.isInteger(config.maxTokens) && config.maxTokens > 0
            ? { limits: { maxTokens: config.maxTokens } }
            : {})
        };
        let partial = !instructions.complete;
        if (hasOtherLanguages(config.prompt, language)) {
          note(id, 'oneLanguage', { language });
        }
        if (config.webSearch) note(id, 'webSearch');
        if (config.inputFiles) {
          note(id, 'inputFiles');
          partial = true;
        }
        if (Array.isArray(config.systemTools) && config.systemTools.length) {
          note(id, 'systemTools', { names: config.systemTools.join(', ') });
          partial = true;
        }
        if (config.thinking) note(id, 'thinking');
        push(
          node,
          { id: stepId, kind: 'agent-step', fields },
          partial ? NODE_OUTCOMES.PARTIAL : NODE_OUTCOMES.CONVERTED
        );
        break;
      }
      case 'human': {
        const message = templateOf(id, localized(config.message, language), loopId);
        const options = (Array.isArray(config.options) ? config.options : [])
          .filter(option => option && option.value !== undefined && option.value !== null)
          .map(option => ({
            value: String(option.value).slice(0, 200),
            label:
              option.label && typeof option.label === 'object'
                ? option.label
                : String(option.label ?? option.value)
          }));
        const fields = {
          question: message.text || 'How should the workflow go on?',
          ...(Object.keys(message.bound).length
            ? {
                variables: Object.fromEntries(
                  Object.entries(message.bound).map(([name, ref]) => [name, { ref }])
                )
              }
            : {}),
          answer: options.length ? 'choice' : 'text',
          ...(options.length ? { options } : {})
        };
        let partial = !message.complete;
        if (config.inputSchema) {
          note(id, 'moreFields');
          partial = true;
        }
        if (Array.isArray(config.showData) && config.showData.length) {
          note(id, 'showData');
        }
        push(
          node,
          { id: stepId, kind: 'ask-person', fields },
          partial ? NODE_OUTCOMES.PARTIAL : NODE_OUTCOMES.CONVERTED
        );
        break;
      }
      case 'corpus-search': {
        const plan = queryPlans.get(pathOf(config.planPath)?.name ?? '') || null;
        const question = plan ? refOf(plan.config?.questionPath, loopId, id) : null;
        const query = refOf(config.queryPath, loopId, id);
        const queries = [question, query].filter(Boolean).map(ref => ({ ref }));
        if (!queries.length) queries.push({ ref: firstInputRef(variables) ?? 'input.query' });
        const fields = {
          source: 'ifinder',
          queries,
          ...(config.maxTotalDocs ? { limit: clampInt(config.maxTotalDocs, 1, 10000) } : {}),
          ...(config.maxPerTopic ? { perQueryLimit: clampInt(config.maxPerTopic, 1, 10000) } : {}),
          content: config.fetchFulltext ? 'full' : 'snippet',
          ...(config.searchProfile ? { profile: config.searchProfile } : {}),
          ...(plan
            ? {
                refine: {
                  maxRounds: 2,
                  judge:
                    'Do the documents found so far cover every aspect of the question? If not, which searches would find the missing ones?'
                }
              }
            : {})
        };
        if (plan) {
          outcomeOf.set(plan.id, NODE_OUTCOMES.MERGED);
          note(plan.id, 'queryPlanMerged', { step: stepId });
        }
        if (config.extraQueries) note(id, 'extraQueries');
        push(node, { id: stepId, kind: 'find-documents', fields }, NODE_OUTCOMES.CONVERTED);
        break;
      }
      case 'loop': {
        const loop = loops.get(id);
        if (!loop.forEach && bodyOf(node)) {
          note(id, 'nestedLoop');
          outcomeOf.set(id, NODE_OUTCOMES.NOT_CONVERTED);
          break;
        }
        if (!loop.forEach) {
          note(id, 'conditionLoop', { mode: config.mode || 'while' });
          outcomeOf.set(id, NODE_OUTCOMES.NOT_CONVERTED);
          break;
        }
        const items = refOf(config.array, null, id) ?? firstInputRef(variables) ?? 'input.items';
        const fields = {
          items,
          ...(planOf(id).collect ? { collect: planOf(id).collect } : {}),
          ...(Number.isInteger(config.maxIterations)
            ? { limit: clampInt(config.maxIterations, 1, 1000) }
            : {}),
          ...(Number.isInteger(config.concurrency)
            ? { parallel: clampInt(config.concurrency, 1, 8) }
            : {}),
          ...(config.onItemError === 'skip' ? { onItemError: 'skip' } : {})
        };
        if (!refOf(config.array, null, id)) {
          note(id, 'unknownItems', { name: String(config.array) });
        }
        push(
          node,
          { id: stepId, kind: 'for-each', fields },
          refOf(config.array, null, id) ? NODE_OUTCOMES.CONVERTED : NODE_OUTCOMES.PARTIAL
        );
        break;
      }
      case 'quote-validator': {
        const target = refOf(config.recordsVar, null, id) ?? refOf(config.corpusVar, null, id);
        if (!target) {
          note(id, 'checkWithoutRecords');
          outcomeOf.set(id, NODE_OUTCOMES.NOT_CONVERTED);
          break;
        }
        note(id, 'quoteCheck');
        push(
          node,
          {
            id: stepId,
            kind: 'check',
            fields: {
              target,
              criteria: [
                'Every quote appears word for word in the document it names.',
                'Every statement is backed by a quote.'
              ]
            }
          },
          NODE_OUTCOMES.PARTIAL
        );
        break;
      }
      case 'template-render': {
        // The node's own names for its records, coverage and synthesis.
        const own = Object.fromEntries(
          [
            ['records', refOf(config.recordsVar, loopId, id)],
            ['coverage', refOf(config.coverageVar, loopId, id)],
            ['synthesis', refOf(config.synthesisVar, loopId, id)]
          ].filter(([, ref]) => ref)
        );
        const rendered = templateOf(id, localized(config.template, language), loopId, own);
        const bound = { ...rendered.bound };
        const missing = [];
        const name = String(config.artifactName || `${stepId}.md`).slice(0, 200);
        push(
          node,
          {
            id: stepId,
            kind: 'write-result',
            fields: {
              name,
              template: rendered.text || ' ',
              ...(Object.keys(bound).length ? { variables: bound } : {}),
              ...(/\.json$/i.test(name) ? { format: 'json' } : {})
            }
          },
          rendered.complete && !missing.length ? NODE_OUTCOMES.CONVERTED : NODE_OUTCOMES.PARTIAL
        );
        break;
      }
      case 'tool': {
        const action = options.actionOfTool?.(config.toolId) ?? null;
        const withValues = {};
        let unbound = false;
        for (const [name, value] of Object.entries(config.parameters || {})) {
          if (!/^[A-Za-z_][\w-]{0,63}$/.test(name)) continue;
          if (typeof value === 'string' && /^\$\.|^\{\{/.test(value.trim())) {
            const ref = refOf(value.replace(/^\{\{\s*|\s*\}\}$/g, ''), loopId, id);
            if (ref) withValues[name] = { ref };
            else unbound = true;
          } else if (value === null || ['string', 'number', 'boolean'].includes(typeof value)) {
            withValues[name] = value;
          }
        }
        if (!action) {
          note(id, 'toolAction', { tool: String(config.toolId) });
        }
        if (unbound) note(id, 'unboundArguments');
        push(
          node,
          {
            id: stepId,
            kind: 'action',
            fields: {
              action: action || String(config.toolId || 'integration:action').slice(0, 200),
              ...(Object.keys(withValues).length ? { with: withValues } : {}),
              ...(config.optional ? { onError: 'empty' } : {})
            }
          },
          action && !unbound ? NODE_OUTCOMES.CONVERTED : NODE_OUTCOMES.PARTIAL
        );
        break;
      }
      case 'memory': {
        if (config.operation !== 'read') {
          note(id, 'memoryWrite', { operation: String(config.operation) });
          outcomeOf.set(id, NODE_OUTCOMES.NOT_CONVERTED);
          break;
        }
        note(id, 'memoryRead');
        push(
          node,
          {
            id: stepId,
            kind: 'action',
            fields: {
              action: 'memory.read-section',
              ...(config.section ? { with: { section: String(config.section) } } : {})
            }
          },
          NODE_OUTCOMES.PARTIAL
        );
        break;
      }
      case 'query-plan':
        // Folded into the Find documents that reads it; see below.
        break;
      case 'structured-record':
        if (planOf(id).mergedInto) {
          note(id, 'schemaMerged', { step: planOf(id).mergedInto });
          outcomeOf.set(id, NODE_OUTCOMES.MERGED);
        } else {
          note(id, 'recordWithoutPrompt');
          outcomeOf.set(id, NODE_OUTCOMES.NOT_CONVERTED);
        }
        break;
      case 'transform':
        if (planOf(id).copiesOnly) {
          note(id, 'copyOnly');
          outcomeOf.set(id, NODE_OUTCOMES.DROPPED);
        } else {
          note(id, 'transformChanges');
          outcomeOf.set(id, NODE_OUTCOMES.NOT_CONVERTED);
        }
        break;
      case 'decision':
        note(id, 'decision', { expression: String(config.expression ?? '').slice(0, 200) });
        outcomeOf.set(id, NODE_OUTCOMES.NOT_CONVERTED);
        break;
      case 'progress':
        note(id, 'progress');
        outcomeOf.set(id, NODE_OUTCOMES.DROPPED);
        break;
      case 'end': {
        const outputs = [
          ...(typeof config.output === 'string' ? [config.output] : []),
          ...(Array.isArray(config.outputVariables) ? config.outputVariables : [])
        ];
        for (const name of new Set(outputs)) {
          const ref = refOf(name);
          const key = String(pathOf(name)?.name ?? '').replace(/[^\w-]/g, '_');
          if (ref && key && /^[A-Za-z_]/.test(key) && ref.startsWith('steps.')) {
            results[key] = /\.output\.artifact$/.test(ref) ? `${ref}.text` : ref;
          } else if (/\{\{/.test(name)) {
            note(id, 'endText', { text: name.slice(0, 120) });
          }
        }
        if (config.status) note(id, 'endStatus', { status: String(config.status) });
        outcomeOf.set(id, NODE_OUTCOMES.MERGED);
        break;
      }
      default:
        if (PLANNED_MODE_NODES.has(node.type)) {
          note(id, 'plannedMode');
        } else {
          note(id, 'unknownType', { type: String(node.type) });
        }
        outcomeOf.set(id, NODE_OUTCOMES.NOT_CONVERTED);
    }
  }

  for (const node of nodes) {
    if (node.type === 'query-plan' && outcomeOf.get(node.id) !== NODE_OUTCOMES.MERGED) {
      note(node.id, 'queryPlanUnused');
      outcomeOf.set(node.id, NODE_OUTCOMES.NOT_CONVERTED);
    }
  }

  // ---- conditional edges of a question → Branch steps ----------------------
  const routes = new Map();
  for (const id of order) {
    const node = byId.get(id);
    const conditional = (outgoing.get(id) || []).filter(
      edge => edge.condition && stepOfNode.has(edge.target)
    );
    if (!conditional.length) continue;
    if (node.type !== 'human') {
      if (node.type !== 'decision') {
        note(id, 'conditionalEdges');
      }
      continue;
    }
    const answer = `steps.${stepOfNode.get(id)}.output.answer`;
    let dropped = false;
    for (const edge of conditional) {
      const condition = answerConditionOf(edge.condition, answer);
      if (condition === ALWAYS) continue;
      if (!condition) {
        dropped = true;
        continue;
      }
      if (position.get(edge.target) <= position.get(id)) continue;
      const target = stepOfNode.get(edge.target);
      if (!routes.has(target)) routes.set(target, []);
      routes.get(target).push(condition);
    }
    if (dropped) {
      note(id, 'conditionalEdges');
      if (outcomeOf.get(id) === NODE_OUTCOMES.CONVERTED) outcomeOf.set(id, NODE_OUTCOMES.PARTIAL);
    }
  }
  // One Branch per step: a step in the arm of two Branches is not valid, and
  // would be skipped when either is false. Several answers that lead to it
  // are joined with `or`.
  for (const [target, conditions] of routes) {
    const index = steps.findIndex(step => step.id === target);
    const values = conditions.map(conditionLabelOf);
    const branch = {
      id: freshId(`if-${target}`.slice(0, 56)),
      kind: 'branch',
      title: { en: `If the answer is ${values.join(' or ')}` },
      ...(steps[index]?.parent ? { parent: steps[index].parent } : {}),
      when: conditions.length === 1 ? conditions[0] : { or: conditions },
      ifTrue: [target]
    };
    steps.splice(index, 0, branch);
  }
  // An end that only some answers reach is reported.
  const ends = nodes.filter(node => node.type === 'end');
  if (ends.length > 1) {
    for (const end of ends) {
      note(end.id, 'severalEnds');
    }
  }

  // ---- the list in the order the steps run: what a step reads comes first ----
  {
    const ids = new Set(steps.map(step => step.id));
    const depsOf = step => {
      const deps = new Set([...(step.after || []), ...(step.parent ? [step.parent] : [])]);
      for (const match of JSON.stringify(step).matchAll(/steps\.([A-Za-z_][\w-]*)\./g)) {
        if (match[1] !== step.id) deps.add(match[1]);
      }
      // A Branch comes before the steps it routes.
      for (const other of steps) {
        if (other.kind === 'branch' && (other.ifTrue || []).includes(step.id)) deps.add(other.id);
      }
      return [...deps].filter(id => ids.has(id));
    };
    const sorted = [];
    const placed = new Set();
    let remaining = [...steps];
    while (remaining.length) {
      const next = remaining.find(step => depsOf(step).every(id => placed.has(id))) ?? remaining[0];
      sorted.push(next);
      placed.add(next.id);
      remaining = remaining.filter(step => step !== next);
    }
    steps.splice(0, steps.length, ...sorted);
  }

  // ---- results: what the last Write result wrote, when no end named one -----
  if (!Object.keys(results).length) {
    const last = [...steps].reverse().find(step => step.kind === 'write-result' && !step.parent);
    const answer = [...steps].reverse().find(step => step.kind === 'agent-step' && !step.parent);
    if (last) results.result = `steps.${last.id}.output.artifact.text`;
    else if (answer) results.result = `steps.${answer.id}.output.text`;
  }
  // A result must not read inside a For each.
  for (const [key, ref] of Object.entries(results)) {
    const stepId = ref.split('.')[1];
    if (steps.find(step => step.id === stepId)?.parent) delete results[key];
  }

  for (const node of nodes) {
    report.push({
      nodeId: node.id,
      type: node.type,
      step: stepOfNode.get(node.id) ?? null,
      outcome: outcomeOf.get(node.id) ?? NODE_OUTCOMES.DROPPED,
      notes: notesOf.get(node.id) ?? []
    });
  }

  const draftId = options.id || `${String(legacy?.id || 'workflow')}-steps`.slice(0, 100);
  const workflow = {
    id: draftId,
    name: legacy?.name ?? { en: draftId },
    // A workflow needs a description: one the legacy file lacks is its name.
    description: hasText(legacy?.description)
      ? legacy.description
      : (legacy?.name ?? { en: draftId }),
    version: '1.0.0',
    schemaVersion: 2,
    enabled: false,
    ...(Array.isArray(legacy?.allowedGroups) ? { allowedGroups: legacy.allowedGroups } : {}),
    steps,
    results
  };
  return { workflow, report };
}

/** The first input of the Start, as a reference: a stand-in that keeps the draft valid. */
function firstInputRef(variables) {
  for (const { ref } of variables.values()) if (ref.startsWith('input.')) return ref;
  return null;
}

function clampInt(value, min, max) {
  const number = Math.round(Number(value));
  if (!Number.isFinite(number)) return min;
  return Math.min(max, Math.max(min, number));
}

/** The integrations of a prompt node, as an Agent step names them. */
function toolsOf(config) {
  const integrations = config.integrations;
  const ids = Array.isArray(integrations)
    ? integrations
    : integrations && typeof integrations === 'object'
      ? Object.keys(integrations)
      : [];
  return ids.filter(id => typeof id === 'string' && STEP_ID_LIKE.test(id)).slice(0, 100);
}

const STEP_ID_LIKE = /^[A-Za-z0-9_.:-]{1,200}$/;

/** The step tool for the platform's web search (`WEB_SEARCH_TOOL` of `run/assemble/fromStep.js`). */
const WEB_SEARCH = 'web-search';

/** A legacy Start input as an input of the new Start. */
function startInputOf(input, language, report) {
  const typeOf = {
    string: 'text',
    textarea: 'text',
    text: 'text',
    number: 'number',
    boolean: 'boolean',
    select: 'select',
    file: 'files',
    files: 'files'
  };
  const type = typeOf[input.type] || 'text';
  if (!typeOf[input.type])
    report('inputType', { name: String(input.name), type: String(input.type) });
  const out = { type };
  if (input.label) out.label = shortText(input.label);
  if (input.description) out.description = shortText(input.description);
  if (input.required) out.required = true;
  if (type === 'select') {
    const values = (Array.isArray(input.options) ? input.options : [])
      .map(option => (option && typeof option === 'object' ? option.value : option))
      .filter(value => typeof value === 'string' || typeof value === 'number')
      .map(value => (typeof value === 'string' ? value.slice(0, 200) : value));
    const unique = [...new Map(values.map(value => [String(value), value])).values()];
    if (unique.length) out.options = unique;
    else {
      out.type = 'text';
      report('selectWithoutOptions', { name: String(input.name) });
    }
    if (
      (input.options || []).some(option => option && typeof option === 'object' && option.label)
    ) {
      report('optionLabels', { name: String(input.name) });
    }
  }
  if (type === 'files') {
    if (Array.isArray(input.accept)) {
      const accept = input.accept
        .map(entry => String(entry).replace(/^\./, '').replace(/^.*\//, ''))
        .filter(entry => entry && entry.length <= 20);
      if (accept.length) out.accept = [...new Set(accept)].slice(0, 50);
    }
    if (typeof input.maxSizeMB === 'number' && input.maxSizeMB > 0) {
      out.maxSizeMB = Math.min(1024, input.maxSizeMB);
    }
  }
  if (
    input.default !== undefined &&
    ['string', 'number', 'boolean'].includes(typeof input.default)
  ) {
    out.default = input.default;
  }
  void language;
  return out;
}

/** A label or description within the length a step allows. */
function shortText(value) {
  if (typeof value === 'string') return value.slice(0, 500) || undefined;
  if (value && typeof value === 'object') {
    const entries = Object.entries(value).filter(
      ([key, text]) => /^[a-z]{2}(?:-[A-Z]{2})?$/.test(key) && typeof text === 'string' && text
    );
    return entries.length
      ? Object.fromEntries(entries.map(([key, text]) => [key, text.slice(0, 500)]))
      : undefined;
  }
  return undefined;
}

export default convertLegacyWorkflow;

/** Whether a text or language map holds any text. */
function hasText(value) {
  if (typeof value === 'string') return value.trim().length > 0;
  return Boolean(value) && typeof value === 'object' && Object.values(value).some(hasText);
}
