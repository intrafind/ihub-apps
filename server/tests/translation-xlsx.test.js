// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The Excel side of the document translation. The main point: a formula
 * calculates the same number before and after.
 *
 * Run: node --test server/tests/translation-xlsx.test.js
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { buildXlsx, readXlsx } from '../services/translation/engine/xlsxAdapter.js';
import { parseFormula } from '../services/translation/engine/excelFormula.js';
import { openPackage } from '../services/documents/ooxml/opcPackage.js';
import { workbook } from './helpers/xlsxFixture.js';

const WORDS = {
  Amount: 'Betrag',
  Closed: 'Geschlossen',
  Done: 'Erledigt',
  'North gate': 'Nordtor',
  Open: 'Offen',
  'Please check': 'Bitte prüfen',
  Station: 'Standort',
  Status: 'Zustand'
};
const partOf = async (bytes, name) => (await openPackage(bytes)).file(name).async('string');
const sourcesOf = ({ segments }) => segments.map(({ source }) => source);

async function translate(file, words = WORDS) {
  const document = await readXlsx(file);
  const translations = new Map(
    document.segments
      .filter(({ source }) => words[source])
      .map(({ id, source }) => [id, words[source]])
  );
  const { buffer, findings } = await buildXlsx(file, translations);
  const part = name => partOf(buffer, name);
  const sheet = await part('xl/worksheets/sheet1.xml');
  return {
    document,
    buffer,
    part,
    sheet,
    findings: findings.map(({ code, id }) => [code, document.segments[id - 1].source]),
    formulas: [...sheet.matchAll(/<f[^>]*>([^<]*)<\/f>/g)].map(([, text]) =>
      text.replaceAll('&lt;', '<').replaceAll('&gt;', '>').replaceAll('&amp;', '&')
    ),
    texts: sourcesOf(await readXlsx(buffer))
  };
}

const COLUMN = {
  A1: 'Station',
  B1: 'Status',
  A2: 'North gate',
  B2: 'Open',
  A3: 'North gate',
  B3: 'Done'
};
const withFormulas = (...formulas) =>
  workbook([
    {
      cells: {
        ...COLUMN,
        ...Object.fromEntries(formulas.map((f, at) => [`F${at + 5}`, { f, v: 0 }]))
      }
    }
  ]);
const formulaAfter = async (formula, words) =>
  (await translate(await withFormulas(formula), words)).formulas[0];

describe('A workbook', () => {
  it('gives every text once, with the places it stands in', async () => {
    const file = await workbook([
      { name: 'Costs', cells: { ...COLUMN, C2: 1200 } },
      { name: 'More', cells: { A1: 'Open', A2: 'New' } }
    ]);
    const { segments, parts, words } = await readXlsx(file);
    assert.deepEqual(sourcesOf({ segments }), [
      'Station',
      'Status',
      'North gate',
      'Open',
      'Done',
      'New'
    ]);
    assert.deepEqual(segments[2], {
      id: 3,
      part: 1,
      kind: 'cell',
      source: 'North gate',
      cell: 'A2',
      cells: 2
    });
    assert.deepEqual(segments[3].alsoIn, [2]);
    assert.equal(parts, 2);
    assert.equal(words, 7);
  });

  it('shows the sheets as tables', async () => {
    const styles =
      '<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><cellXfs><xf numFmtId="0"/><xf numFmtId="9"/></cellXfs></styleSheet>';
    const file = await workbook(
      [
        {
          name: 'Costs',
          cells: { A1: 'Open', C1: { xml: '<f>1/2</f>', v: 0.5 }, C2: { f: 'A1', v: 'Open' } }
        }
      ],
      { extra: { 'xl/styles.xml': styles }, bookRels: [['st', 'styles', 'styles.xml']] }
    );
    const [sheet] = (await readXlsx(file)).sheets;
    assert.equal(sheet.name, 'Costs');
    assert.deepEqual(
      sheet.columns.map(({ name }) => name),
      ['A', 'C']
    );
    assert.deepEqual(sheet.rows, [
      {
        number: 1,
        cells: [
          { column: 1, id: 1 },
          { column: 3, text: '0.5', isNumber: true, isResult: true }
        ]
      },
      { number: 2, cells: [{ column: 3, id: 1, isResult: true }] }
    ]);
  });

  it('lists a text on every sheet that shows it, also as a result', async () => {
    const file = await workbook([
      { cells: { A1: 'Open', A2: 'Done' } },
      { cells: { A1: { f: 'Sheet1!A1', v: 'Open' }, A2: { f: 'Sheet1!A2&"x"', v: 'Done' } } }
    ]);
    const { segments, sheets } = await readXlsx(file);
    assert.deepEqual(
      segments.slice(0, 2).map(({ alsoIn }) => alsoIn),
      [[2], undefined]
    );
    assert.deepEqual(
      sheets[1].rows.map(({ cells }) => cells[0].id),
      [1, undefined]
    );
  });

  it('translates texts that stand in the cells themselves', async () => {
    const own = { xml: ' ', v: 'Open' };
    const { sheet, document } = await translate(await workbook([{ cells: { A1: own, A2: 5 } }]));
    assert.deepEqual(sourcesOf(document), ['Open']);
    assert.match(sheet, /<v>Offen<\/v>/);
  });

  it('keeps formatting, line ends and spaces', async () => {
    const file = await workbook([
      {
        cells: {
          A1: { si: '<r><t>Please </t></r><r><rPr><b/></rPr><t>check</t></r><r><t> it</t></r>' },
          A2: ' Open ',
          A3: 'one\ntwo'
        }
      }
    ]);
    const { document, part } = await translate(file, {
      'Please <g1>check</g1> it': 'Bitte <g1>prüfen</g1>',
      Open: 'Offen',
      'one<x1/>two': 'eins<x1/>zwei'
    });
    assert.deepEqual(sourcesOf(document), ['Please <g1>check</g1> it', 'Open', 'one<x1/>two']);
    const strings = await part('xl/sharedStrings.xml');
    assert.match(
      strings,
      /<r><t xml:space="preserve">Bitte <\/t><\/r><r><rPr><b\/><\/rPr><t xml:space="preserve">prüfen</
    );
    assert.match(strings, />\sOffen\s</);
    assert.match(strings, />eins\nzwei</);
  });

  it('leaves the sheet names and is calculated again when it is opened', async () => {
    const { part } = await translate(await workbook([{ name: 'Status', cells: { A1: 'Status' } }]));
    const book = await part('xl/workbook.xml');
    assert.match(book, /name="Status"/);
    assert.match(book, /<calcPr fullCalcOnLoad="1"\/>/);
  });

  it('is refused when it is no Excel file', async () => {
    const { presentation } = await import('./helpers/pptxFixture.js');
    await assert.rejects(readXlsx(await presentation([[]])), {
      code: 'TRANSLATION_FORMAT_UNSUPPORTED'
    });
  });
});

describe('Texts in formulas', () => {
  it('get the same translation as the cells', async () => {
    for (const [before, after] of [
      ['SUMIF(B:B,"Open",C:C)', 'SUMIF(B:B,"Offen",C:C)'],
      ['SUMIFS(C:C,B:B,"<>Done",A:A,"North gate")', 'SUMIFS(C:C,B:B,"<>Erledigt",A:A,"Nordtor")'],
      ['IF(B2="open",1,2)', 'IF(B2="Offen",1,2)'],
      ['VLOOKUP("North gate",A1:C3,3,FALSE)', 'VLOOKUP("Nordtor",A1:C3,3,FALSE)'],
      ['IF(C2>5,"Please check","Done")', 'IF(C2>5,"Bitte prüfen","Erledigt")'],
      ['"Status: "&B2', '"Status: "&B2']
    ]) {
      assert.equal(await formulaAfter(before), after);
    }
  });

  it('stay with the cells when a formula looks at a part of a text', async () => {
    for (const formula of [
      'LEFT(B2,2)="Op"',
      'COUNTIF(B:B,"Op*")',
      'LEN(B2)',
      'SEARCH("pe",B2)',
      'B2&" "&A2="Open North gate"',
      'B2<B3',
      'EXACT(B2,"Open")',
      'UNKNOWN(B2)',
      'VLOOKUP("Open",B1:C3,2)'
    ]) {
      const { texts, formulas } = await translate(await withFormulas(formula));
      assert.equal(formulas[0], formula);
      assert.ok(!texts.includes('Offen'), formula);
      assert.ok(texts.includes('Standort'), formula);
    }
  });

  it('do not matter when a formula only counts or asks for an empty cell', async () => {
    for (const formula of [
      'COUNTA(B:B)',
      'IF(B2="",0,1)',
      'IF(LEN(B2)=0,1,2)',
      'IF(LEN(B2)>0,1,2)',
      'ISTEXT(B2)'
    ]) {
      const { texts } = await translate(await withFormulas(formula));
      assert.ok(texts.includes('Offen'), formula);
    }
  });

  it('follow a result into the cell that is taken apart', async () => {
    // F6 looks at a part of F5, which shows A2 or its own text.
    const file = await withFormulas('IF(C2>1,A2,"Please check")', 'LEFT(F5,2)="No"');
    const { texts, formulas, document } = await translate(file);
    assert.deepEqual(formulas, ['IF(C2>1,A2,"Please check")', 'LEFT(F5,2)="No"']);
    assert.ok(texts.includes('Offen'));
    assert.equal(document.leftOut.keptTexts, 2);
  });

  it('are found in formulas that several cells share', async () => {
    const shared = (address, f) => ({ xml: f, v: 0 });
    const file = await workbook([
      {
        cells: {
          ...COLUMN,
          F2: shared('F2', '<f t="shared" ref="F2:F3" si="0">IF(LEFT(B2,1)="O",1,2)</f>'),
          F3: shared('F3', '<f t="shared" si="0"/>')
        }
      }
    ]);
    const { texts } = await translate(file);
    assert.ok(!texts.includes('Offen'));
    assert.ok(!texts.includes('Erledigt'), 'the formula of F3 is for B3');
  });

  it('are found behind a name', async () => {
    const cells = { ...COLUMN, F5: { f: 'COUNTIF(B:B,Wanted)', v: 1 } };
    const { part } = await translate(await workbook([{ cells }], { names: { Wanted: '"Open"' } }));
    assert.match(await part('xl/workbook.xml'), />"Offen"</);
  });

  it('are found behind a name that is only a condition', async () => {
    const names = { IsOpen: 'Sheet1!$B$2="Open"' };
    for (const f of ['IF(IsOpen,1,0)', 'IF(AND(IsOpen,C2>1),1,0)', 'SOMETHING(IsOpen)']) {
      const { part, texts, document } = await translate(
        await workbook([{ cells: { ...COLUMN, F5: { f, v: 1 } } }], { names })
      );
      assert.match(await part('xl/workbook.xml'), /\$B\$2="Offen"</, f);
      assert.ok(texts.includes('Offen'), f);
      assert.equal(document.leftOut.comparedTexts, 1, f);
    }
  });

  it('are compared by SWITCH beside an empty text', async () => {
    const formula = 'SWITCH(B2,"","-","Open",1,"Done",2)';
    const { formulas, document } = await translate(await withFormulas(formula));
    assert.deepEqual(formulas, ['SWITCH(B2,"","-","Offen",1,"Erledigt",2)']);
    assert.equal(document.leftOut.comparedTexts, 1);
  });

  it('stay when they are the place a link leads to', async () => {
    const words = { ...WORDS, '#Overview!A1': '#Übersicht!A1' };
    const [alone, named] = (
      await translate(
        await withFormulas('HYPERLINK("#Overview!A1")', 'HYPERLINK("#Overview!A1","Open")'),
        words
      )
    ).formulas;
    assert.equal(alone, 'HYPERLINK("#Overview!A1")');
    assert.equal(named, 'HYPERLINK("#Overview!A1","Offen")');
  });

  it('are looked at once in ranges that grow from row to row', async () => {
    const rows = 20_000;
    const cells = {};
    for (let row = 1; row <= rows; row += 1) {
      cells[`A${row}`] = row === rows ? 'Open' : row;
      cells[`B${row}`] = { f: `A${row}`, v: 1 };
      cells[`C${row}`] = { f: `COUNTIF(B$1:B${row},B${row})`, v: 1 };
      cells[`D${row}`] = { f: `COUNTIF(A$1:A${row},A${row}&"*")`, v: 1 };
    }
    const file = await workbook([{ cells }]);
    const start = performance.now();
    const { leftOut } = await readXlsx(file);
    assert.equal(leftOut.keptTexts, 1);
    // Every pair of rows would take minutes.
    assert.ok(performance.now() - start < 30_000);
  });

  it('keep the saved result up to date, or have none', async () => {
    const cells = {
      ...COLUMN,
      F5: { f: 'B2', v: 'Open' },
      F6: { f: 'A2&" is "&B2', v: 'North gate is Open' }
    };
    const { sheet } = await translate(await workbook([{ cells }]));
    assert.match(sheet, /<f>B2<\/f><v>Offen<\/v>/);
    assert.match(sheet, /<f>A2&amp;" is "&amp;B2<\/f><\/c>/);
  });

  it('are left alone in a formula that cannot be read', async () => {
    const { formulas, texts } = await translate(await withFormulas('IF(B2="Open",1,2) ~ 3'));
    assert.deepEqual(formulas, ['IF(B2="Open",1,2) ~ 3']);
    assert.ok(!texts.includes('Offen'));
  });
});

describe('One translation for two texts', () => {
  const words = { ...WORDS, Closed: 'Erledigt' };
  const cells = { ...COLUMN, B4: 'Closed' };

  it('is taken back when formulas compare texts', async () => {
    const file = await workbook([{ cells: { ...cells, F5: { f: 'COUNTIF(B:B,"Done")', v: 1 } } }]);
    const { findings, texts } = await translate(file, words);
    assert.deepEqual(findings, [['sameAsAnother', 'Closed']]);
    assert.ok(texts.includes('Closed') && texts.includes('Erledigt'));
  });

  it('is taken back when a formula leaves out what is there twice', async () => {
    const unique = { F5: { f: 'COUNTA(UNIQUE(FILTER(B2:B9,B2:B9<>"")))', v: 3 } };
    const file = await workbook([{ cells: { ...cells, ...unique } }]);
    assert.deepEqual((await translate(file, words)).findings, [['sameAsAnother', 'Closed']]);
  });

  it('is fine without such formulas', async () => {
    const { findings, texts } = await translate(await workbook([{ cells }]), words);
    assert.deepEqual(findings, []);
    assert.ok(!texts.includes('Closed'));
  });

  it('is taken back when it is the same as a text that stays', async () => {
    const file = await withFormulas('COUNTIF(B:B,"Done")');
    const { findings } = await translate(file, { Open: 'Done' });
    assert.deepEqual(findings, [['sameAsAnother', 'Open']]);
  });
});

describe('Tables, lists and rules', () => {
  const table = ['A1:C3', ['Station', 'Status', 'Amount']];
  const cells = { ...COLUMN, C1: 'Amount', C2: 5, C3: 6 };

  it('change the names of columns everywhere', async () => {
    const formulas = {
      F5: { f: 'SUM(Table1[Amount])', v: 11 },
      F6: { f: 'SUMIFS(Table1[[#Data],[Amount]],Table1[Status],"Open")', v: 5 }
    };
    const result = await translate(await workbook([{ cells: { ...cells, ...formulas }, table }]));
    assert.match(
      await result.part('xl/tables/table1.xml'),
      /name="Standort".*name="Zustand".*name="Betrag"/
    );
    assert.deepEqual(result.formulas, [
      'SUM(Table1[Betrag])',
      'SUMIFS(Table1[[#Data],[Betrag]],Table1[Zustand],"Offen")'
    ]);
    assert.equal(result.document.segments[0].kind, 'columnTitle');
  });

  it('write special signs in a column name as formulas need them', async () => {
    const file = await workbook([
      { cells: { ...cells, F5: { f: 'SUM(Table1[Amount])', v: 11 } }, table }
    ]);
    const { formulas } = await translate(file, { Amount: "Betrag [€] '27" });
    assert.deepEqual(formulas, ["SUM(Table1[Betrag '[€'] ''27])"]);
  });

  it('never get two columns with one name', async () => {
    const { findings } = await translate(await workbook([{ cells, table }]), {
      Station: 'Name',
      Status: 'Name'
    });
    assert.deepEqual(findings, [
      ['textDoesNotFit', 'Station'],
      ['textDoesNotFit', 'Status']
    ]);
  });

  const list = (items, more = '') =>
    `<dataValidations count="1"><dataValidation type="list" sqref="B2:B3"${more}><formula1>"${items}"</formula1></dataValidation></dataValidations>`;

  it('change a drop-down list with its cells', async () => {
    const rules = list('Open, Done', ' prompt="Please check"');
    const { sheet } = await translate(await workbook([{ cells: COLUMN, rules }]));
    assert.match(sheet, /<formula1>"Offen, Erledigt"<\/formula1>/);
    assert.match(sheet, /prompt="Bitte prüfen"/);
  });

  it('leave a list that gets too long with the spaces between its entries', async () => {
    const items = Array.from({ length: 30 }, (_, at) => `T${10 + at}`);
    // 30 texts of 7 letters: 239 characters with commas, 268 with the spaces.
    const longer = Object.fromEntries(items.map(item => [item, `${item}abcd`]));
    const rules = between => list(items.join(between));
    const tight = await translate(await workbook([{ rules: rules(',') }]), longer);
    assert.match(tight.sheet, /T10abcd/);
    const wide = await translate(await workbook([{ rules: rules(', ') }]), longer);
    assert.doesNotMatch(wide.sheet, /T10abcd/);
  });

  it('leave a list, and its cells, when an entry cannot stand in it', async () => {
    const file = await workbook([{ cells: COLUMN, rules: list('Open,Done') }]);
    const { sheet, findings, texts } = await translate(file, { ...WORDS, Open: 'Offen, neu' });
    assert.match(sheet, /<formula1>"Open,Erledigt"/);
    assert.deepEqual(findings, [['textDoesNotFit', 'Open']]);
    assert.ok(texts.includes('Open'));
  });

  const colour = text =>
    `<conditionalFormatting sqref="B2:B9"><cfRule type="containsText" operator="containsText" text="${text}"><formula>NOT(ISERROR(SEARCH("${text}",B2)))</formula></cfRule></conditionalFormatting>`;

  it('change a colour rule for a whole text, and keep the cells of one for a part', async () => {
    const whole = await translate(await workbook([{ cells: COLUMN, rules: colour('Open') }]));
    assert.match(whole.sheet, /text="Offen"><formula>NOT\(ISERROR\(SEARCH\("Offen",B2\)\)\)/);
    const part = await translate(await workbook([{ cells: COLUMN, rules: colour('Ope') }]));
    assert.match(part.sheet, /text="Ope"/);
    assert.ok(!part.texts.includes('Offen') && part.texts.includes('Erledigt'));
  });

  it('change the texts a filter lets through', async () => {
    const rules =
      '<autoFilter ref="A1:B3"><filterColumn colId="1"><filters><filter val="Open"/></filters></filterColumn></autoFilter>';
    const { sheet } = await translate(await workbook([{ cells: COLUMN, rules }]));
    assert.match(sheet, /<filter val="Offen"\/>/);
  });

  it('keep the source of a pivot table', async () => {
    const cache =
      '<pivotCacheDefinition><cacheSource type="worksheet"><worksheetSource ref="B1:B3" sheet="Sheet1"/></cacheSource></pivotCacheDefinition>';
    const file = await workbook([{ cells: COLUMN }], {
      extra: { 'xl/pivotCache/p1.xml': cache },
      bookRels: [['pc', 'pivotCacheDefinition', 'pivotCache/p1.xml']]
    });
    const { document } = await translate(file);
    assert.deepEqual(sourcesOf(document), ['Station', 'North gate']);
    assert.equal(document.leftOut.keptTexts, 3);
  });
});

describe('A column', () => {
  const cells = { A1: 'North gate', B1: 5, A2: 'Open', B2: 6 };

  it('is reported once when translations are cut off in it', async () => {
    const file = await workbook([{ cells }]);
    const { segments } = await readXlsx(file);
    const { findings } = await buildXlsx(
      file,
      new Map([
        [segments[0].id, 'Nördlicher Eingangsbereich'],
        [segments[1].id, 'Noch immer nicht abgeschlossen']
      ])
    );
    assert.deepEqual(findings, [{ code: 'columnTooNarrow', part: 1, id: 2, cell: 'A2', count: 2 }]);
  });

  it('is named with its sheet when the text stands on another one first', async () => {
    const wide = '<cols><col min="1" max="1" width="60"/></cols>';
    const file = await workbook([
      { name: 'Costs', cells, cols: wide },
      { name: 'The sum', cells: { A7: 'Open', B7: 1 } }
    ]);
    const { segments } = await readXlsx(file);
    const { id } = segments.find(({ source }) => source === 'Open');
    const { findings } = await buildXlsx(file, new Map([[id, 'Noch immer nicht abgeschlossen']]));
    assert.deepEqual(
      findings.map(({ cell }) => cell),
      ["'The sum'!A7"]
    );
  });

  it('is wide enough when the next cell is empty', async () => {
    const { findings } = await translate(await workbook([{ cells: { A1: 'Open' } }]), {
      Open: 'Noch immer nicht abgeschlossen'
    });
    assert.deepEqual(findings, []);
  });
});

describe('A chart', () => {
  it('gets the texts of the cells, and a title of its own', async () => {
    const chart = `<c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><c:title><a:p><a:r><a:t>Please check</a:t></a:r></a:p></c:title><c:cat><c:strRef><c:f>Sheet1!$B$2</c:f><c:strCache><c:pt idx="0"><c:v>Open</c:v></c:pt></c:strCache></c:strRef></c:cat></c:chartSpace>`;
    const file = await workbook([{ cells: COLUMN, drawing: '<d/>' }], {
      extra: {
        'xl/charts/chart1.xml': chart,
        'xl/drawings/_rels/drawing1.xml.rels':
          '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="c1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/chart" Target="../charts/chart1.xml"/></Relationships>'
      }
    });
    const { part } = await translate(file);
    const after = await part('xl/charts/chart1.xml');
    assert.match(after, /<c:v>Offen<\/c:v>/);
    assert.match(after, /<a:t>Bitte prüfen<\/a:t>/);
  });
});

describe('A formula', () => {
  it('is read as Excel writes it', () => {
    for (const formula of [
      "SUM('My ''s'!$A$1:B$2,Sheet1:Sheet3!A:A,[1]X!A1)",
      '-A1%+{1,"a";2,"b"}',
      'A1:INDEX(B:B,3) C1:C9',
      'IF(A1,,)',
      "_xlfn.XLOOKUP(A1,T[[#This Row],[a]:[b'[x']]],T[#All],,0)",
      'A1#+1.5E+3',
      'SUM((A1,B2),2:3)'
    ]) {
      assert.ok(parseFormula(formula), formula);
    }
  });

  it('is not guessed when something is missing', () => {
    for (const formula of ['A1+', 'IF(A1', '"open', 'T[a', 'A1 ~ 2', '('.repeat(5000)]) {
      assert.equal(parseFormula(formula), null);
    }
  });
});
