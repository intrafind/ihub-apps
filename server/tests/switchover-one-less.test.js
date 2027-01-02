// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Real exports lack things other parts of them name. Here each file, field and
 * element is taken away in turn: the import never fails, no part ends in an
 * error of the importer, and every value that is left has its line.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import './support/switchoverTexts.js';
import { convert } from './support/switchoverConvert.js';
import { withOneLess } from './support/switchoverFuzz.js';
import * as SAMPLES from './support/switchoverSamples.js';
import { ExportError } from '../../shared/switchover/exportFiles.js';
import { Ledger } from '../../shared/switchover/ledger.js';
import { convertExport } from '../../shared/switchover/index.js';
import JSZip from 'jszip';
import * as yaml from 'js-yaml';

for (const [name, sample] of Object.entries(SAMPLES)) {
  describe(`${name.toLowerCase().replaceAll('_', ' ')} with one thing less`, () => {
    it('is read without a value nobody knows', async () => {
      const { report } = await convert(sample);
      assert.deepEqual(
        report.filter(({ unknown }) => unknown).map(({ file, what }) => `${file}: ${what}`),
        []
      );
    });

    it('still imports, and every value has its line', async () => {
      let count = 0;
      for (const [what, contents] of withOneLess(sample)) {
        try {
          await convert(contents);
        } catch (error) {
          // Without its main file it can be no export at all. That is a reason, not a crash.
          if (error instanceof ExportError && error.code === 'unknownFormat') continue;
          error.message = `without ${what}: ${error.message}`;
          throw error;
        }
        count += 1;
      }
      assert.ok(count > 10, `${count} versions`);
    });
  });
}

describe('an error of the importer itself', () => {
  /** Lets `settle` fail where the test says so: a mistake in the code for this part. */
  async function convertWithMistake(contents, isWrong) {
    const { settle } = Ledger.prototype;
    const words = text => text?.in?.('en') ?? String(text);
    Ledger.prototype.settle = function settleOrFail(file, path, fate) {
      // What catches the error settles too, and nothing is wrong with that.
      if (!/error of its own/.test(words(fate.why)) && isWrong(words(fate.what))) {
        throw new TypeError('secret value of the export');
      }
      return settle.call(this, file, path, fate);
    };
    try {
      const uploads = Object.entries(contents).map(([file, value]) => ({
        name: file,
        bytes: new TextEncoder().encode(typeof value === 'string' ? value : JSON.stringify(value))
      }));
      return await convertExport(uploads, { JSZip, yaml });
    } finally {
      Ledger.prototype.settle = settle;
    }
  }

  it('costs one part, which says so, and nothing else', async () => {
    const { assistants, report, totals, failures } = await convertWithMistake(
      SAMPLES.COPILOT_SOLUTION,
      what => what.startsWith('Hook "')
    );
    assert.equal(totals.entered, totals.accounted);
    assert.match(assistants[0].app.system.en, /^Be brief\./);
    assert.equal(assistants[0].integrations.length, 2);
    const rows = report.filter(({ why }) => /error of its own/.test(why));
    assert.equal(rows.length, 1);
    assert.equal(rows[0].what, 'Hook "hook.Log"');
    assert.equal(failures.length, 1);
    assert.ok(!JSON.stringify(failures).includes('secret value'));
    assert.match(failures[0].where.join(' '), /switchover/);
  });

  for (const [name, sample] of Object.entries(SAMPLES)) {
    it(`never loses the whole report: ${name.toLowerCase().replaceAll('_', ' ')}`, async () => {
      const { assistants } = await convert(sample);
      let calls = 0;
      await convertWithMistake(sample, () => (calls += 1) === 0);
      assert.ok(calls > 5, `${calls} calls`);
      for (let wrong = 1; wrong <= calls; wrong += 1) {
        let count = 0;
        const result = await convertWithMistake(sample, () => (count += 1) === wrong);
        assert.equal(result.totals.entered, result.totals.accounted, `call ${wrong}`);
        assert.equal(result.assistants.length, assistants.length, `call ${wrong}`);
        assert.ok(
          result.report.some(({ why }) => /error of its own/.test(why)),
          `call ${wrong} is not said`
        );
        assert.equal(result.failures.length > 0, true);
      }
    });
  }
});
