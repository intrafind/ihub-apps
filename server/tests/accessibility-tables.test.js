// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/** Steps for tables with few lines, and three odd files that broke a rule of PDF/UA-1. */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { PDFDocument, PDFName } from 'pdf-lib';
import { readCharacterMap } from '../services/documents/accessibility/engine/fonts/characterMaps.js';
import { keptMetadata } from '../services/documents/accessibility/engine/oldMetadata.js';
import { headOf } from '../services/documents/accessibility/engine/structure/nodes.js';
import { withRowsInGaps } from '../services/documents/accessibility/engine/structure/rowGaps.js';
import { fontProgram } from '../services/documents/accessibility/fontPrograms.js';
import { repairPdf } from '../services/documents/accessibility/repairPdf.js';

const TOWNS = ['Ahlen', 'Beckum', 'Coesfeld', 'Detmold', 'Emsdetten', 'Freren', 'Greven', 'Hamm'];
const valueOf = (row, column, page = 0) => ((page * 77 + row * 113 + column * 271) % 900) + 100;

describe('tables with few lines', () => {
  it('makes a row for a name between two rows of values', () => {
    const word = (text, base) =>
      [...text].map((char, at) => ({
        char,
        isSpace: false,
        u0: 64 + at * 5,
        u1: 69 + at * 5,
        base,
        size: 10,
        turn: 0,
        order: 700 - base
      }));
    // Rows of 20 points; between the second and the third there is a gap of the same height.
    const tops = [700, 680, 640, 620, 600];
    const values = tops.map((top, row) => ({
      row,
      rowSpan: 1,
      column: 1,
      colSpan: 1,
      box: [200, top - 20, 300, top],
      glyphs: word('12', top - 14)
    }));
    const names = [...tops, 660].flatMap(top => word(`row${top}`, top - 14));
    const long = { row: 0, rowSpan: 5, column: 0, colSpan: 1, box: [60, 580, 200, 700] };
    const table = { rows: 5, columns: 2, cells: [{ ...long, glyphs: names }, ...values] };
    const found = withRowsInGaps(table, []);
    assert.equal(found.rows, 6);
    assert.deepEqual(
      found.cells.filter(({ column }) => column === 1).map(({ row }) => row),
      [0, 1, 3, 4, 5, 2]
    );
    assert.equal(found.cells.find(({ column }) => column === 0).rowSpan, 6);
    assert.equal(withRowsInGaps({ ...table, cells: values }, []).rows, 5);
  });
});

describe('heads that were taken for values', () => {
  it('are the ends of names in a second row, where other names have ended', () => {
    const texts = [
      ['Town', 'Births', 'Deaths', 'Balance', 'People'],
      ['', '', '', 'of both', ''],
      ...TOWNS.map((town, row) => [town, ...[0, 1, 2, 3].map(at => String(valueOf(row, at)))])
    ];
    const cells = texts.flatMap((row, at) =>
      row.map((text, column) => {
        const line = {
          text,
          drawn: [],
          size: 10,
          u0: column * 80,
          u1: column * 80 + 40,
          base: -at
        };
        const blocks = [{ kind: 'text', lines: text ? [line] : [] }];
        return { row: at, column, rowSpan: 1, colSpan: 1, blocks };
      })
    );
    assert.equal(headOf({ cells, rows: texts.length, columns: 5 }).rows, 2);
  });
});

describe('files that broke a rule of PDF/UA-1', () => {
  it('repairs an entry of the metadata that makes all of it unreadable', () => {
    const { blocks } = keptMetadata(
      `<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF
        xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description rdf:about=""
        xmlns:a="http://example.com/a/" xmlns:b="http://example.com/b/">
        <a:From a:parseType="Resource"><b:id>1</b:id></a:From>
        <a:Odd a:mark="x"><b:id>2</b:id></a:Odd>
        <a:Note>kept</a:Note></rdf:Description></rdf:RDF></x:xmpmeta>`,
      () => false
    );
    assert.equal(blocks.length, 1);
    assert.match(blocks[0], /<a:From rdf:parseType="Resource"><b:id>1<\/b:id><\/a:From>/);
    assert.match(blocks[0], /<a:Note>kept<\/a:Note>/);
    assert.doesNotMatch(blocks[0], /a:Odd/);
  });

  it('finds a list of texts that counts further than one byte', () => {
    const mapOf = range =>
      readCharacterMap(
        new TextEncoder().encode(
          `1 begincodespacerange <0000> <FFFF> endcodespacerange 1 beginbfrange ${range} endbfrange`
        )
      );
    assert.equal(mapOf('<0000> <FFFF> <0000>').hasWideRange, true);
    assert.equal(mapOf('<0020> <00FF> <0020>').hasWideRange, false);
    assert.equal(mapOf('<0010> <0020> <00F8>').hasWideRange, true);
  });

  it('gives a code that shows nothing a sign that is allowed', async () => {
    const doc = await PDFDocument.create();
    const { context } = doc;
    const font = context.register(
      context.obj({
        Type: 'Font',
        Subtype: 'Type1',
        BaseFont: 'Helvetica',
        Encoding: {
          Type: 'Encoding',
          BaseEncoding: 'WinAnsiEncoding',
          Differences: [128, PDFName.of('.notdef')]
        }
      })
    );
    const page = doc.addPage([595, 842]);
    page.node.set(PDFName.of('Resources'), context.obj({ Font: { F1: font } }));
    const text = 'BT /F1 11 Tf 60 700 Td (The office is open\\200 on every working day) Tj ET';
    page.node.set(PDFName.of('Contents'), context.register(context.stream(text)));
    const { bytes } = await repairPdf(await doc.save(), { fileName: 'test.pdf', fontProgram });
    const repaired = await PDFDocument.load(bytes);
    const own = repaired.context.lookup(font);
    assert.ok(own.has(PDFName.of('FontDescriptor')));
    assert.doesNotMatch(String(own.lookup(PDFName.of('Encoding'))), /notdef/);
  });
});
