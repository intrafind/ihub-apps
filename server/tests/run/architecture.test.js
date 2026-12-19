// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * A step of the new workflow engine reaches a model or a tool only through
 * the run service (`RunService.runSegment`, #3772): no code under
 * `server/services/workflow/v2/` imports the LLM client, a model adapter, the
 * tool runner or `runTool`. The run service is where the principal, the tool
 * grant, approval, the ledger and the budget apply; a direct call would skip
 * all of them.
 *
 * Run: node --test server/tests/run/architecture.test.js
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const ENGINE_ROOT = path.join(REPO_ROOT, 'server/services/workflow/v2');

/** What a step must not import, statically or with `import()`. */
const FORBIDDEN = [
  { name: 'the LLM client', pattern: /LLMClient(\.js)?['"]/ },
  { name: 'a model adapter', pattern: /\/adapters\/[^'"]*['"]/ },
  { name: 'the tool runner', pattern: /ToolRunner(\.js)?['"]/ },
  { name: 'runTool', pattern: /\brunTool\b/ }
];

/** The imports of a source text: `from '…'` and `import('…')`. */
const importsOf = source =>
  [...source.matchAll(/(?:\bfrom\s*|\bimport\s*\(\s*)(['"][^'"]+['"])/g)].map(match => match[1]);

/** The forbidden uses of one source text. */
export function forbiddenUses(source) {
  const found = [];
  const imports = importsOf(source);
  for (const rule of FORBIDDEN) {
    const hit =
      rule.name === 'runTool'
        ? rule.pattern.test(source.replace(/\/\/.*$|\/\*[\s\S]*?\*\//gm, ''))
        : imports.some(spec => rule.pattern.test(spec));
    if (hit) found.push(rule.name);
  }
  return found;
}

function sourcesUnder(dir) {
  const files = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) files.push(...sourcesUnder(full));
    else if (entry.name.endsWith('.js')) files.push(full);
  }
  return files;
}

describe('a workflow step reaches a model only through the run service', () => {
  it('no code of the new engine imports the LLM client, an adapter, the tool runner or runTool', () => {
    const offenders = [];
    for (const file of sourcesUnder(ENGINE_ROOT)) {
      const uses = forbiddenUses(fs.readFileSync(file, 'utf8'));
      if (uses.length > 0) offenders.push(`${path.relative(REPO_ROOT, file)}: ${uses.join(', ')}`);
    }
    assert.deepEqual(offenders, [], 'call RunService.runSegment instead');
  });

  it('the guard finds a direct call', () => {
    assert.deepEqual(forbiddenUses("import llmClient from '../../loop/LLMClient.js';"), [
      'the LLM client'
    ]);
    assert.deepEqual(
      forbiddenUses("const { default: c } = await import('../../loop/LLMClient.js');"),
      ['the LLM client']
    );
    assert.deepEqual(forbiddenUses("import { x } from '../../../adapters/openai.js';"), [
      'a model adapter'
    ]);
    assert.deepEqual(forbiddenUses("import { ToolRunner } from '../../run/ToolRunner.js';"), [
      'the tool runner'
    ]);
    assert.deepEqual(forbiddenUses('await toolRunner.runTool(id, args);'), ['runTool']);
    assert.deepEqual(
      forbiddenUses(
        "// runTool is not used here\nimport { runService } from '../../run/RunService.js';"
      ),
      []
    );
  });
});
