// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Places the people and things of a file in three columns: people, companies, everything else. All
 * boxes have the same size, and the order only keeps lines short, so nothing looks more important.
 */

export const BOX = { width: 176, height: 30, gap: 14, left: 44, columnGap: 62, top: 34 };
const COLUMN = { person: 0, company: 1 };
const THINGS = ['phone', 'email', 'account', 'vehicle', 'address'];

/** A value as it is compared. Every character of an email address counts. */
const plain = ({ type, value }) => {
  const text = String(value).trim().toLowerCase();
  if (type === 'email') return text;
  const name =
    type === 'person' ? text.replace(/\b(herrn?|frau|dr|prof|mr|mrs|ms)\b\.?\s*/g, '') : text;
  return name.replace(/[^\p{L}\p{N}]/gu, '');
};

/** The entity a link end means: the same type and value, or a shorter form of the same name. */
function resolver(entities) {
  const exact = new Map(entities.map(e => [e.type + ':' + plain(e), e]));
  return end => {
    const found = exact.get(end.type + ':' + plain(end));
    if (found || end.type === 'email') return found;
    const same = entities.filter(e => e.type === end.type && plain(e).includes(plain(end)));
    return same.length === 1 ? same[0] : null;
  };
}

/**
 * @param {Array<{ id: string, type: string, value: string }>} entities
 * @param {Array<{ id: string, a: object, b: object, relation: string, sources: object[] }>} links
 */
export function layoutLinks(entities = [], links = []) {
  const known = [...entities];
  const find = resolver(entities);
  const extra = new Map();
  const node = end => {
    const hit = find(end);
    if (hit) return hit.id;
    const key = end.type + ':' + plain(end);
    if (!extra.has(key)) {
      extra.set(key, { id: 'X' + (extra.size + 1), type: end.type, value: end.value, sources: [] });
      known.push(extra.get(key));
    }
    return extra.get(key).id;
  };
  const edges = links
    .map(l => ({ ...l, from: node(l.a), to: node(l.b) }))
    .filter(e => e.from !== e.to);
  const linked = new Set(edges.flatMap(e => [e.from, e.to]));
  const nodes = known.filter(e => linked.has(e.id));

  const columns = [[], [], []];
  for (const n of nodes) columns[COLUMN[n.type] ?? 2].push(n);
  columns[2].sort((a, b) => THINGS.indexOf(a.type) - THINGS.indexOf(b.type));
  const used = columns.filter(c => c.length);

  const neighbours = new Map(nodes.map(n => [n.id, []]));
  for (const e of edges) {
    neighbours.get(e.from).push(e.to);
    neighbours.get(e.to).push(e.from);
  }
  const place = new Map();
  const spread = column =>
    column.forEach((n, i) => place.set(n.id, (i + 0.5) / Math.max(1, column.length)));
  used.forEach(spread);
  for (let round = 0; round < 12; round++) {
    for (const column of round % 2 ? [...used].reverse() : used) {
      const mean = new Map(
        column.map(n => {
          const near = neighbours.get(n.id);
          return [n.id, near.reduce((sum, id) => sum + place.get(id), 0) / near.length];
        })
      );
      column.sort((a, b) => mean.get(a.id) - mean.get(b.id) || a.id.localeCompare(b.id));
      spread(column);
    }
  }

  const rows = Math.max(0, ...used.map(c => c.length));
  const step = BOX.height + BOX.gap;
  const height = BOX.top + rows * step;
  const at = new Map();
  used.forEach((column, c) => {
    const free = (rows - column.length) * step;
    column.forEach((n, i) => {
      const share = column.length ? (free / column.length) * (i + 0.5) : 0;
      at.set(n.id, {
        x: BOX.left + c * (BOX.width + BOX.columnGap),
        y: BOX.top + i * step + share,
        column: c
      });
    });
  });
  const columnCount = Math.max(1, used.length);
  return {
    width: 2 * BOX.left + columnCount * BOX.width + (columnCount - 1) * BOX.columnGap,
    height,
    columns: used.map((column, c) => ({
      x: BOX.left + c * (BOX.width + BOX.columnGap),
      kind: column === columns[0] ? 'people' : column === columns[1] ? 'companies' : 'things'
    })),
    nodes: nodes.map(n => ({ ...n, ...at.get(n.id) })),
    edges: edges.map(e => ({ ...e, ...edgePath(at.get(e.from), at.get(e.to), used.length) }))
  };
}

/** A curve between two boxes and its middle. Lines inside one column bow out to its side. */
function edgePath(a, b, columns) {
  const middle = p => p.y + BOX.height / 2;
  const [y1, y2] = [middle(a), middle(b)];
  if (a.column === b.column) {
    const right = a.column === columns - 1 && columns > 1;
    const x = right ? a.x + BOX.width : a.x;
    const bow = (right ? 1 : -1) * Math.min(40, 16 + Math.abs(y2 - y1) / 8);
    return {
      path: `M${x},${y1} C${x + bow},${y1} ${x + bow},${y2} ${x},${y2}`,
      mid: { x: x + bow * 0.75, y: (y1 + y2) / 2 }
    };
  }
  const [l, r, ly, ry] = a.column < b.column ? [a, b, y1, y2] : [b, a, y2, y1];
  const x1 = l.x + BOX.width;
  const x2 = r.x;
  const pull = Math.min(BOX.columnGap, (x2 - x1) / 2);
  return {
    path: `M${x1},${ly} C${x1 + pull},${ly} ${x2 - pull},${ry} ${x2},${ry}`,
    mid: { x: (x1 + x2) / 2, y: (ly + ry) / 2 }
  };
}
