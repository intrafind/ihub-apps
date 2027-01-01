// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Finds shapes by their place. A drawn map or plan can have a hundred thousand shapes on one page:
 * each one is only compared with those that lie close to it.
 *
 * @module services/documents/accessibility/engine/touching
 */
import { gapsOf, join } from './boxes.js';

/**
 * Items by a number, such as an edge of their boxes.
 *
 * @param {Object[]} items
 * @param {(item: Object) => number[]} placesOf - One or more numbers of an item.
 * @returns {(from: number, to: number) => Object[]} The items with a number in between, or at one of
 *   the two, in the order of `items`.
 */
export function byPlace(items, placesOf) {
  const places = items
    .flatMap((item, at) => placesOf(item).map(place => ({ at, place })))
    .sort((a, b) => a.place - b.place);
  return (from, to) => {
    let [low, high] = [0, places.length];
    while (low < high) {
      const middle = (low + high) >> 1;
      if (places[middle].place < from) low = middle + 1;
      else high = middle;
    }
    const found = new Set();
    for (; places[low]?.place <= to; low += 1) found.add(places[low].at);
    return [...found].sort((a, b) => a - b).map(at => items[at]);
  };
}

/** Parts of a page along each side. */
const MOST_CELLS = 128;

/** The squares of a page that boxes lie in. */
class Grid {
  constructor(boxes) {
    this.area = boxes.reduce(join);
    this.count = Math.max(1, Math.min(MOST_CELLS, Math.ceil(Math.sqrt(boxes.length))));
    this.cells = Array.from({ length: this.count ** 2 }, () => []);
  }

  cellAt(value, axis) {
    const side = this.area[axis + 2] - this.area[axis];
    const at = Math.floor(((value - this.area[axis]) / side) * this.count) || 0;
    return Math.max(0, Math.min(this.count - 1, at));
  }

  /** The numbers of the squares a box lies in. */
  cellsOf(box, room) {
    const [left, right] = [this.cellAt(box[0] - room, 0), this.cellAt(box[2] + room, 0)];
    const [bottom, top] = [this.cellAt(box[1] - room, 1), this.cellAt(box[3] + room, 1)];
    const cells = [];
    for (let y = bottom; y <= top; y += 1) {
      for (let x = left; x <= right; x += 1) cells.push(y * this.count + x);
    }
    return cells;
  }

  /** How many squares a box lies in. */
  sizeOf(box, room) {
    return [0, 1].reduce(
      (size, axis) =>
        size * (this.cellAt(box[axis + 2] + room, axis) - this.cellAt(box[axis] - room, axis) + 1),
      1
    );
  }
}

/** One of so many items is found. */
const MANY_FOUND = 8;

/** An item in more squares than this is looked at each time. */
const MOST_OF_ONE = 256;

/**
 * Items by the place of their boxes.
 *
 * @param {Object[]} items
 * @param {(item: Object) => number[]} [boxOf]
 * @returns {(box: number[], room?: number) => Object[]} The items that touch a box or come as close as
 *   `room`, and others near it, in the order of `items`. The caller still has to compare.
 */
export function nearIn(items, boxOf = ({ box }) => box) {
  if (!items.length) return () => items;
  const boxes = items.map(boxOf);
  const grid = new Grid(boxes);
  const everywhere = [];
  boxes.forEach((box, at) => {
    if (grid.sizeOf(box, 0) > MOST_OF_ONE) everywhere.push(at);
    else for (const cell of grid.cellsOf(box, 0)) grid.cells[cell].push(at);
  });
  const seenIn = new Uint32Array(items.length);
  let search = 0;
  return (box, room = 0) => {
    if (grid.sizeOf(box, room + 0.01) > items.length) return items;
    search += 1;
    const found = [...everywhere];
    for (const at of everywhere) seenIn[at] = search;
    for (const cell of grid.cellsOf(box, room + 0.01)) {
      for (const at of grid.cells[cell]) {
        if (seenIn[at] === search) continue;
        seenIn[at] = search;
        found.push(at);
      }
    }
    // With many of them it is quicker to go through all items than to sort.
    if (found.length * MANY_FOUND > items.length) {
      return items.filter((_, at) => seenIn[at] === search);
    }
    return found.sort((a, b) => a - b).map(at => items[at]);
  };
}

/**
 * Items by where they begin and end along one axis, whatever their place along the other one.
 *
 * @param {Array<{ box: number[] }>} items
 * @param {0|1} axis
 * @returns {(item: { box: number[] }, room: number) => Object[]} The items with an edge or the middle
 *   as close as `room` to that of another one, and others near it, in the order of `items`.
 */
export function nearAlong(items, axis) {
  const spanOf = ({ box }) => {
    const ends = [box[axis], box[axis + 2]];
    return [Math.min(...ends), Math.min(...ends), Math.max(...ends), Math.max(...ends)];
  };
  const near = nearIn(items, spanOf);
  return (item, room) => near(spanOf(item), room);
}

/** The shapes nobody has taken yet, by the parts of the page they lie in. */
class Remaining extends Grid {
  constructor(boxes, room) {
    super(boxes);
    this.boxes = boxes;
    this.room = room;
    this.isTaken = new Uint8Array(boxes.length);
    boxes.forEach((box, at) => {
      for (const cell of this.cellsOf(box, 0)) this.cells[cell].push(at);
    });
  }

  take(at) {
    this.isTaken[at] = 1;
  }

  /** Takes all that touch a box. */
  takeAt(box) {
    const found = [];
    // A bit more room: rounding must not hide a neighbor behind the edge of a part.
    for (const cell of this.cellsOf(box, this.room + 0.01)) {
      const left = [];
      for (const at of this.cells[cell]) {
        if (this.isTaken[at]) continue;
        const [across, up] = gapsOf(this.boxes[at], box);
        if (across <= this.room && up <= this.room) {
          this.take(at);
          found.push(at);
        } else left.push(at);
      }
      this.cells[cell] = left;
    }
    return found;
  }
}

/** Numbers, of which the smallest one comes out first. */
class Queue {
  constructor() {
    this.items = [];
  }

  get size() {
    return this.items.length;
  }

  add(value) {
    const { items } = this;
    let at = items.length;
    while (at > 0) {
      const above = (at - 1) >> 1;
      if (items[above] <= value) break;
      items[at] = items[above];
      at = above;
    }
    items[at] = value;
  }

  next() {
    const { items } = this;
    const [first] = items;
    const last = items.pop();
    if (!items.length) return first;
    let at = 0;
    for (;;) {
      let below = 2 * at + 1;
      if (below + 1 < items.length && items[below + 1] < items[below]) below += 1;
      if (below >= items.length || items[below] >= last) break;
      items[at] = items[below];
      at = below;
    }
    items[at] = last;
    return first;
  }
}

/**
 * @param {Object[]} shapes - Each with a `box`.
 * @param {number} room - Points between two shapes that still touch, across and up.
 * @returns {Array<{ box: number[], shapes: Object[] }>} From the left to the right. A group begins
 *   with its leftmost shape. The others follow as somebody finds them who goes through the page from
 *   the left to the right again and again.
 */
export function touchingIn(shapes, room) {
  if (!shapes.length) return [];
  const sorted = [...shapes].sort((a, b) => a.box[0] - b.box[0]);
  const remaining = new Remaining(
    sorted.map(({ box }) => box),
    room
  );
  const groups = [];
  sorted.forEach((first, start) => {
    if (remaining.isTaken[start]) return;
    remaining.take(start);
    const own = [];
    let { box } = first;
    let [now, later] = [new Queue(), new Queue()];
    now.add(start);
    while (now.size) {
      const at = now.next();
      own.push(sorted[at]);
      box = join(box, sorted[at].box);
      for (const other of remaining.takeAt(sorted[at].box)) (other > at ? now : later).add(other);
      if (!now.size) [now, later] = [later, now];
    }
    groups.push({ box, shapes: own });
  });
  return groups;
}
