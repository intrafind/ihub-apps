// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/** Spaces that have a code of their own. What is read on pages with columns is a golden case. */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { PDFDocument } from 'pdf-lib';
import { readDrawing } from '../services/documents/accessibility/engine/markContent.js';
import { markSpaces } from '../services/documents/accessibility/engine/spaceCodes.js';

describe('a space with a code of its own', () => {
  it('belongs to the words around it', async () => {
    const { context } = await PDFDocument.create();
    const resources = context.obj({
      Font: {
        F1: { Type: 'Font', Subtype: 'Type1', Encoding: { Differences: [65, 'A', 'B', 'space'] } },
        F2: { Type: 'Font', Subtype: 'Type1', Encoding: { Differences: [65, 'A', 'B', 'C'] } }
      }
    });
    const bytes = Buffer.from('BT /F1 9 Tf (AB) Tj [(C)10] TJ (BA) Tj /F2 9 Tf (C) Tj ET');
    const { atoms } = readDrawing(bytes, () => null);
    markSpaces(bytes, atoms, resources);
    assert.deepEqual(
      atoms.map(({ isBlank }) => isBlank),
      [false, true, false, false]
    );
  });
});
