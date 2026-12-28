import { describe, it, expect } from '@jest/globals';
import fs from 'node:fs';
import path from 'node:path';
import { workflowConfigSchema } from '../../../../server/validators/workflowConfigSchema.js';

const WORKFLOW_DIR = path.resolve(process.cwd(), 'server/defaults/workflows');
const files = fs.readdirSync(WORKFLOW_DIR).filter(f => f.endsWith('.json'));
// The workflows on nodes and edges iHub shipped before 6.0; the old canvas still opens such files.
const LEGACY_DIR = path.resolve(process.cwd(), 'server/tests/fixtures/legacy-workflows');
const graphFiles = fs.readdirSync(LEGACY_DIR).filter(f => f.endsWith('.json'));
const read = file => JSON.parse(fs.readFileSync(file, 'utf-8'));
const load = f => read(path.join(LEGACY_DIR, f));

describe('shipped default workflows', () => {
  it.each(files)('%s satisfies the workflow schema', file => {
    const result = workflowConfigSchema.safeParse(read(path.join(WORKFLOW_DIR, file)));
    const problems = result.success
      ? []
      : result.error.issues.map(i => `${i.path.join('.') || '(root)'}: ${i.message}`);
    expect(problems).toEqual([]);
  });

  it.each(graphFiles)('%s keeps every container child inside a real container', file => {
    const wf = load(file);
    const containers = new Set(wf.nodes.filter(n => n.type === 'loop').map(n => n.id));
    const orphans = wf.nodes
      .filter(n => n.parentId && !containers.has(n.parentId))
      .map(n => `${n.id} -> ${n.parentId}`);
    expect(orphans).toEqual([]);
  });
});

describe('loop bookkeeping options', () => {
  const withLoops = graphFiles.filter(f => load(f).nodes.some(n => n.type === 'loop'));

  it.each(withLoops)('%s names its forEach items instead of leaning on _loopItem', file => {
    const wf = load(file);
    // A forEach container whose body is itself a container must name its item,
    // otherwise the inner loop shadows _loopItem for every step after it.
    const shadowed = wf.nodes
      .filter(n => n.type === 'loop' && (n.config?.mode || 'forEach') === 'forEach')
      .filter(n => wf.nodes.some(c => c.parentId === n.id && c.type === 'loop'))
      .filter(n => !n.config?.itemVariable)
      .map(n => n.id);
    expect(shadowed).toEqual([]);
  });

  it.each(withLoops)('%s has no counting step left inside a loop body', file => {
    const wf = load(file);
    const containers = new Set(wf.nodes.filter(n => n.type === 'loop').map(n => n.id));
    const counters = wf.nodes
      .filter(n => containers.has(n.parentId) && n.type === 'transform')
      .filter(n => {
        const ops = n.config?.operations || [];
        // A body step whose *only* work is bumping a counter is what `countInto`
        // replaces; a transform that also moves data is still real work.
        return ops.length > 0 && ops.every(op => op.increment !== undefined);
      })
      .map(n => n.id);
    expect(counters).toEqual([]);
  });
});

describe('progress notes', () => {
  it('are objects on ordinary steps and strings only on progress nodes', () => {
    const offenders = [];
    for (const file of graphFiles) {
      for (const node of load(file).nodes) {
        const progress = node.config?.progress;
        if (progress === undefined) continue;
        if (node.type === 'progress') continue;
        if (typeof progress !== 'object' || Array.isArray(progress) || !progress.message) {
          offenders.push(`${file}:${node.id}`);
        }
      }
    }
    expect(offenders).toEqual([]);
  });

  it('reference only variables something in the workflow provides', () => {
    const offenders = [];
    for (const file of graphFiles) {
      const wf = load(file);
      const byId = new Map(wf.nodes.map(n => [n.id, n]));

      // Every underscore-prefixed name some step writes, plus what the engine
      // provides inside a loop body. A note may reference any of them — the
      // loop's own item, a counter, or a sibling step's output.
      const written = new Set(['_loopItem', '_loopIndex', '_loopHuman', '_loopTotal']);
      for (const n of wf.nodes) {
        const c = n.config || {};
        for (const key of ['outputVariable', 'itemVariable', 'corpusVar', 'coverageVar']) {
          if (typeof c[key] === 'string') written.add(c[key].split('.')[0]);
        }
        if (typeof c.countInto === 'string') written.add(c.countInto.split('.')[0]);
        for (const op of c.operations || []) {
          for (const key of ['to', 'set', 'increment']) {
            if (typeof op?.[key] === 'string') written.add(op[key].split('.')[0]);
          }
        }
        for (const key of Object.keys(c.defaults || {})) written.add(key);
      }

      for (const node of wf.nodes) {
        const message = node.config?.progress?.message;
        if (typeof message !== 'string') continue;
        for (const [, name] of message.matchAll(/\{\{\s*(_[A-Za-z_$][\w$]*)/g)) {
          if (!written.has(name)) offenders.push(`${file}:${node.id} -> {{${name}}}`);
        }
        // A note inside a loop must not reach for an item name only an
        // enclosing loop defines — that is the shadowing mistake containers
        // used to make easy.
        if (node.parentId) {
          const inScope = new Set(['_loopItem', '_loopIndex', '_loopHuman', '_loopTotal']);
          let cursor = byId.get(node.parentId);
          while (cursor) {
            if (cursor.config?.itemVariable) inScope.add(cursor.config.itemVariable);
            cursor = byId.get(cursor.parentId);
          }
          for (const [, name] of message.matchAll(/\{\{\s*(_loop[A-Za-z]*)/g)) {
            if (!inScope.has(name))
              offenders.push(`${file}:${node.id} -> {{${name}}} out of scope`);
          }
        }
      }
    }
    expect(offenders).toEqual([]);
  });
});
