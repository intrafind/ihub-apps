// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * iFinder converts a document to PDF before it answers, for up to 60 seconds:
 * iHub waits for a PDF at least that long, whatever the installation's timeout.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  PDF_DEADLINE_MS,
  downloadDeadlineMs
} from '../services/integrations/protocols/native/connectors/ifinder/files.js';

describe('The deadline of an iFinder download', () => {
  it('is longer than the 60 seconds iFinder converts for, when a PDF is asked for', () => {
    assert.ok(PDF_DEADLINE_MS > 60_000);
    assert.equal(downloadDeadlineMs(30_000, 'pdf'), PDF_DEADLINE_MS);
  });
  it('keeps a longer timeout of the installation, and its timeout for an original', () => {
    assert.equal(downloadDeadlineMs(120_000, 'pdf'), 120_000);
    assert.equal(downloadDeadlineMs(30_000, 'original'), 30_000);
  });
  it('sets none where the installation sets none', () => {
    assert.equal(downloadDeadlineMs(0, 'pdf'), null);
  });
});
