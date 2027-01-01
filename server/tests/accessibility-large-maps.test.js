// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * A city map has ninety thousand letters on one page. What compares each of them with every shape takes
 * minutes. These tests count how often a box is asked for, so they say the same on each machine.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { markHiddenText } from '../services/documents/accessibility/engine/hiddenText.js';
import { legendsIn } from '../services/documents/accessibility/engine/legends.js';
import { splitPanels } from '../services/documents/accessibility/engine/splitPanels.js';
import { nearIn } from '../services/documents/accessibility/engine/touching.js';

/** An item that counts how often somebody asks for its box. */
function counted(counter, box, rest) {
  return Object.defineProperty({ ...rest }, 'box', {
    enumerable: true,
    get() {
      counter.reads += 1;
      return box;
    }
  });
}

/** `count` squares in rows over a page, each as wide as `side`. */
const squares = (count, side, place) => {
  const wide = Math.ceil(Math.sqrt(count));
  return Array.from({ length: count }, (_, at) =>
    place([(at % wide) * side, Math.floor(at / wide) * side], at)
  );
};

/** Four times as many items may cost a bit more than four times as much, not sixteen times. */
function assertGrowsWithItems(costOf, count) {
  const [few, many] = [costOf(count), costOf(4 * count)];
  assert.ok(few > 0);
  assert.ok(many < 7 * few, `${few} looks at ${count} items, ${many} at ${4 * count}`);
}

describe('what lies near a box', () => {
  const items = squares(900, 10, ([x, y], at) => ({ at, box: [x, y, x + 8, y + 8] }));
  items.push({ at: 900, box: [0, 0, 300, 300] });
  const touches = (one, other, room) =>
    one[0] <= other[2] + room &&
    one[2] >= other[0] - room &&
    one[1] <= other[3] + room &&
    one[3] >= other[1] - room;

  it('is found like somebody who compares all', () => {
    const near = nearIn(items);
    for (const [box, room] of [
      [[41, 52, 47, 53], 0],
      [[41, 52, 47, 53], 12],
      [[-50, -50, -40, -40], 45],
      [[0, 0, 300, 300], 0]
    ]) {
      const own = near(box, room).filter(item => touches(item.box, box, room));
      assert.deepEqual(
        own,
        items.filter(item => touches(item.box, box, room))
      );
    }
  });

  it('is nothing where there is nothing', () => assert.deepEqual(nearIn([])([0, 0, 1, 1]), []));
});

describe('a map with very many letters and shapes', () => {
  it('asks each letter only for the grounds under it', () => {
    assertGrowsWithItems(count => {
      const counter = { reads: 0 };
      const side = Math.ceil(Math.sqrt(count)) * 10;
      const texts = squares(count, 10, (_, at) => ({
        key: `${at}`,
        order: at + count,
        matrix: [1, 0, 0, 1, 0, 0],
        fontSize: 6,
        color: [0, 0, 0]
      }));
      const page = {
        index: 0,
        pageBox: [0, 0, side, side],
        texts,
        annotations: [],
        characters: squares(count, 10, ([x, y], at) => ({
          code: 65,
          text: texts[at],
          box: [x + 2, y + 2, x + 6, y + 8]
        })),
        shapes: squares(count, 10, ([x, y], at) =>
          counted(counter, [x, y, x + 9, y + 9], {
            order: at,
            isFilled: true,
            color: [250, 240, 200]
          })
        )
      };
      markHiddenText(null, new Uint8Array(), [page]);
      return counter.reads;
    }, 400);
  });

  it('asks each name only for the signs and areas around it', () => {
    assertGrowsWithItems(count => {
      const counter = { reads: 0 };
      const lines = squares(count, 40, ([x, y]) => ({
        text: 'Teich',
        size: 6,
        box: [x + 12, y, x + 30, y + 6]
      }));
      const shapes = squares(count, 40, ([x, y]) =>
        counted(counter, [x + 1, y, x + 9, y + 6], { points: 12, isFilled: true, color: '1,2,3' })
      );
      legendsIn(lines, shapes);
      return counter.reads;
    }, 400);
  });

  it('asks each large area only for the shapes on it', () => {
    assertGrowsWithItems(count => {
      const counter = { reads: 0 };
      const shapes = squares(count, 200, ([x, y], at) => {
        const side = 50 * 1.2 ** (at % 7);
        return counted(counter, [x, y, x + side, y + side], {
          key: `s${at}`,
          points: 4,
          isFilled: true,
          color: [90, 90, 90]
        });
      });
      const page = { index: 0, shapes, area: 200 ** 2 * count, letters: new Map() };
      const node = {
        box: [0, 0, 1, 1],
        content: [{ page: 0, keys: shapes.map(({ key }) => key) }]
      };
      splitPanels([node], page, () => 1);
      return counter.reads;
    }, 400);
  });
});
