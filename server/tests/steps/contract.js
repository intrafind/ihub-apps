// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The contract every step kind of the new workflow engine keeps (#3774). A
 * kind's test file calls {@link stepContract} with how to run one step of
 * that kind; the suite then checks, for the kind:
 *
 * - **inputs**: the step validates against the step schema, and reads its
 *   inputs through references from the run (the scope), nothing else;
 * - **outputs**: the output has the fields the kind documents, and it is
 *   plain JSON (it is stored and read back after a restart);
 * - **options**: an option the kind documents changes the output as it says;
 * - **cancel**: a step whose run was stopped before or while it ran writes no
 *   output that the run keeps: it throws, or returns without one;
 * - **resume after a pause**: run again with the same scope (the run paused
 *   and came back, maybe in another process), the step gives the same output.
 *
 * Applied to Start, Find documents and Write result here; each later kind
 * adds its call.
 *
 * @module tests/steps/contract
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { stepSchemaV2 } from '../../validators/workflowStepSchemaV2.js';
import { isStepKind } from '../../services/workflow/v2/steps/index.js';

/** A copy through JSON: what storing the output and reading it back gives. */
const throughJson = value => JSON.parse(JSON.stringify(value));

/**
 * @param {string} kind
 * @param {Object} spec
 * @param {(params: Object) => Promise<Object>} spec.run - The kind's executor.
 * @param {Object} spec.step - A step of the kind.
 * @param {Object} spec.scope - The scope it runs in (`input`, `steps`).
 * @param {Object} [spec.params] - More executor params (`startData`, `user`, …).
 * @param {string[]} spec.outputFields - The fields its output has.
 * @param {Object} spec.inputChange - `{ scope?, params?, check(output) }`: another
 *   scope or params, and what the output shows of it (the step read its input).
 * @param {Object} spec.option - `{ step, check(output) }`: the step with an option
 *   set, and what that changes.
 * @param {((params: Object) => Object)|null} [spec.cancelParams] - Params of a run that was
 *   stopped (default: an aborted `signal`); `null` for a kind that finishes at once
 *   and has nothing to stop.
 */
export function stepContract(kind, spec) {
  const run = (overrides = {}) =>
    spec.run({
      step: spec.step,
      scope: spec.scope,
      executionId: 'wf-exec-contract',
      language: 'en',
      ...spec.params,
      ...overrides
    });

  describe(`step contract: ${kind}`, () => {
    it('inputs: the step is valid and reads its inputs through references', async () => {
      assert.ok(isStepKind(kind), `${kind} is a step kind`);
      assert.equal(spec.step.kind, kind);
      const parsed = stepSchemaV2.safeParse(spec.step);
      assert.ok(parsed.success, JSON.stringify(parsed.error?.issues));
      const changed = await run({
        ...(spec.inputChange.scope ? { scope: spec.inputChange.scope } : {}),
        ...spec.inputChange.params
      });
      spec.inputChange.check(changed.output);
    });

    it('outputs: the documented fields, as plain JSON', async () => {
      const result = await run();
      assert.ok(result && typeof result === 'object', 'the step returns a result');
      for (const field of spec.outputFields) {
        assert.ok(Object.hasOwn(result.output, field), `the output has "${field}"`);
      }
      assert.deepEqual(throughJson(result.output), result.output);
    });

    it('options: an option changes the output as documented', async () => {
      const parsed = stepSchemaV2.safeParse(spec.option.step);
      assert.ok(parsed.success, JSON.stringify(parsed.error?.issues));
      const result = await run({ step: spec.option.step });
      spec.option.check(result.output);
    });

    it('cancel: a stopped run keeps no output of the step', async t => {
      if (spec.cancelParams === null) {
        t.skip('the kind finishes at once; the engine drops an output that comes after a stop');
        return;
      }
      const controller = new AbortController();
      controller.abort();
      const params = spec.cancelParams
        ? spec.cancelParams({ signal: controller.signal })
        : { signal: controller.signal };
      let result;
      try {
        result = await run(params);
      } catch (error) {
        assert.ok(error.code, 'a stop ends the step with a code');
        return;
      }
      assert.equal(result?.output ?? undefined, undefined, 'no output after a stop');
    });

    it('resume after a pause: the same scope gives the same output', async () => {
      const first = await run();
      // Another process: the scope comes back from storage.
      const again = await run({ scope: throughJson(spec.scope) });
      assert.deepEqual(throughJson(again.output), throughJson(first.output));
    });
  });
}
