// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/** Signs that are drawn and not written get a place in the structure of the author. */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { placeInCells } from '../services/documents/accessibility/engine/fieldsInCells.js';
import { putSignsIn } from '../services/documents/accessibility/engine/signsInOld.js';
import { allIn } from './helpers/repairedPdf.js';

describe('a structure of the author', () => {
  const text = key => ({ content: [{ page: 0, keys: [key] }] });
  const sign = key => ({ role: 'Span', isSign: true, actualText: 'geschwärzt ', ...text(key) });
  const row = (...children) => ({ role: 'TR', children });
  const cell = child => ({ role: 'TD', children: child ? [child] : [] });
  const keysOf = nodes =>
    new Map(
      nodes
        .flatMap(allIn)
        .flatMap(node =>
          (node.content || []).flatMap(({ keys }) => keys.map(key => [`0:${key}`, node]))
        )
    );

  it('gets the rows it has left empty, and those it does not have', () => {
    const names = () => row({ role: 'TH', ...text('a') }, { role: 'TH', ...text('b') });
    const children = [
      { role: 'Table', children: [names(), row(cell(), cell())] },
      { role: 'P', ...text('z') }
    ];
    const old = { children, keys: keysOf(children) };
    const plan = {
      children: [
        {
          role: 'Table',
          children: [
            names(),
            row(cell(sign('p1')), cell(sign('p2'))),
            row(cell(sign('p3')), cell(sign('p4')))
          ]
        },
        { role: 'P', ...text('z') }
      ]
    };
    assert.deepEqual(putSignsIn(plan, old), []);
    const rows = allIn(children[0]).filter(({ role }) => role === 'TR');
    assert.equal(rows.length, 3);
    assert.deepEqual(
      allIn(children[0])
        .filter(({ isSign }) => isSign)
        .map(({ content }) => content[0].keys[0]),
      ['p1', 'p2', 'p3', 'p4']
    );
  });

  it('gets the signs in a line with the same words', () => {
    const children = [
      { role: 'P', ...text('a') },
      { role: 'P', ...text('b') }
    ];
    const old = { children, keys: keysOf(children) };
    const line = [sign('p1'), { role: 'Span', ...text('a') }];
    assert.deepEqual(putSignsIn({ children: [{ role: 'P', children: line }] }, old), []);
    assert.deepEqual(children[0].children, line);
  });

  it('tells of a sign that has no place in it', () => {
    const children = [{ role: 'P', content: [{ page: 0, keys: ['a', 'b'] }] }];
    const old = { children, keys: keysOf(children) };
    const plan = {
      children: [{ role: 'P', children: [sign('p1'), { role: 'Span', ...text('a') }] }]
    };
    assert.deepEqual(putSignsIn(plan, old), [0]);
    assert.equal(
      allIn(plan.children[0]).some(({ isSign }) => isSign),
      false
    );
  });

  it('gets a forgotten field into the empty cell of its row', () => {
    const characters = [
      { key: 'a', box: [50, 700, 90, 710] },
      { key: 'b', box: [50, 680, 90, 690] }
    ].map(({ key, box }) => ({ box, code: 65, text: { key } }));
    const annotations = [
      { index: 0, subtype: 'Widget', box: [300, 700, 310, 710] },
      { index: 1, subtype: 'Widget', box: [300, 680, 310, 690] }
    ];
    const field = { role: 'Form', content: [{ page: 0, annotation: 1 }] };
    const first = row({ role: 'TH', ...text('a') }, cell());
    const children = [
      { role: 'Table', children: [first, row({ role: 'TH', ...text('b') }, cell(field))] }
    ];
    placeInCells({ children }, [{ index: 0, characters, annotations }]);
    assert.deepEqual(first.children[1].children[0].content, [{ page: 0, annotation: 0 }]);
  });
});
