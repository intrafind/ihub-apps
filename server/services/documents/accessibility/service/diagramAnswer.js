// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The boxes of a diagram and what belongs together, as a text to listen to. The words of the boxes
 * come from the file, and so does what was measured in the drawing: which box a line leads to, which
 * one stands right under another, and which ones share a frame. What only the model saw is said as
 * not sure, and a person looks at it.
 *
 * @module services/documents/accessibility/service/diagramAnswer
 */

import { joinedLines } from '../engine/joinedBoxes.js';

/** Letters of the name of a box that was said in full before. */
const SHORT_NAME = 60;
const MOST_BOXES = 300;

const tidy = text =>
  typeof text === 'string' ? text.replace(/[\u0000-\u001f\u007f\s]+/g, ' ').trim() : '';
const lettersOf = text => text.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
const withoutPoint = text => text.replace(/[.;:,\s]+$/u, '');

const joined = lines => tidy(joinedLines(lines));

/** The full words of each box, and a short name that no other box has. */
function namesOf(boxes) {
  const full = boxes.map(({ lines }) => withoutPoint(joined(lines)));
  const startOf = ({ lines }, count) => withoutPoint(joined(lines.slice(0, count)));
  const short = boxes.map((box, at) => {
    for (let count = 1; count < box.lines.length; count += 1) {
      const name = startOf(box, count);
      if (name.length > SHORT_NAME) break;
      const isBroken = /-$/.test(box.lines[count - 1]);
      const isOwn = boxes.every((other, place) => place === at || !full[place].startsWith(name));
      if (!isBroken && isOwn && /\p{L}{2}/u.test(name)) return name;
    }
    return full[at];
  });
  return { full, short };
}

/** The boxes under each box: from the lines, and from the columns. */
function measuredLinks({ boxes, joints, columns }) {
  const under = boxes.map(() => []);
  const below = boxes.map(() => []);
  const parent = new Map();
  for (const { over, under: lower } of joints) {
    if (over.length !== 1) continue;
    for (const box of lower) {
      if (!under[over[0]].includes(box)) under[over[0]].push(box);
      parent.set(box, over[0]);
    }
  }
  const upperOf = new Map(columns.map(([upper, lower]) => [lower, upper]));
  for (const lower of upperOf.keys()) {
    let top = upperOf.get(lower);
    const seen = new Set([lower]);
    while (upperOf.has(top) && !seen.has(top)) {
      seen.add(top);
      top = upperOf.get(top);
    }
    below[top].push(lower);
    if (!parent.has(lower)) parent.set(lower, top);
  }
  const beside = joints
    .filter(({ over, under: ends }) => over.length !== 1 && ends.length > 1)
    .map(({ under: ends, isCrossed = false }) => ({ ends, isCrossed }));
  return { under, below, beside, parent };
}

/** `1.2` before `1.10`, and frames without numbers from the top of the page. */
function byNumber(one, other) {
  const isNumbered = [one, other].every(({ title }) => /^\d/.test(title));
  if (!isNumbered) return Math.min(...one.boxes) - Math.min(...other.boxes);
  return one.title.localeCompare(other.title, 'de', { numeric: true });
}

/** Frames with the boxes and the smaller frames that stand in them and in no smaller one. */
function framesOf(groups) {
  const isIn = (one, other) =>
    one !== other &&
    one.boxes.length < other.boxes.length &&
    one.boxes.every(box => other.boxes.includes(box));
  const frames = groups
    .filter(({ boxes }) => boxes.length)
    .map(frame => ({ ...frame, title: withoutPoint(tidy(frame.title)) }))
    .sort(byNumber);
  const innerOf = frame => {
    const inner = frames.filter(other => isIn(other, frame));
    return inner.filter(one => !inner.some(other => isIn(one, other)));
  };
  /** Each frame, and after it those that stand in it. */
  const inOrder = frame => {
    const inner = innerOf(frame);
    const boxes = frame.boxes.filter(box => !inner.some(other => other.boxes.includes(box)));
    const own = { title: frame.title, titles: inner.map(({ title }) => title), boxes };
    return [own, ...inner.flatMap(inOrder)];
  };
  return frames.filter(frame => !frames.some(other => isIn(frame, other))).flatMap(inOrder);
}

/** The place of a box that the model names by its number or its words, or -1. */
function placeOf(named, { full, short }) {
  const text = tidy(named);
  const number = /^\[?(\d{1,3})\]?$/.exec(text);
  if (number) return full[number[1] - 1] ? number[1] - 1 : -1;
  const letters = lettersOf(text);
  if (!letters) return -1;
  const same = [full, short].map(list => list.findIndex(own => lettersOf(own) === letters));
  return same.find(at => at >= 0) ?? -1;
}

const entriesOf = ({ boxes }) =>
  (Array.isArray(boxes) ? boxes : [])
    .filter(entry => entry && typeof entry === 'object')
    .slice(0, MOST_BOXES);

/**
 * @param {Object} answer - Of the model: `boxes: [{ box, under, sure }]`.
 * @param {Object} diagram - Of the facts, from `diagramsIn`.
 * @param {Object} words - In the language of the document.
 * @returns {{ text: string, isSure: boolean }}
 */
export function measuredDiagram(answer, diagram, words) {
  const { boxes, joints, groups, others = [] } = diagram;
  const names = namesOf(boxes);
  const links = measuredLinks(diagram);
  const frames = framesOf(groups);
  const said = new Set();
  /** In full for the first time, then by its short name. */
  const say = at => {
    if (said.has(at)) return names.short[at];
    said.add(at);
    return names.full[at];
  };
  const listOf = places => places.map(say).join('; ');
  const parts = frames
    .filter(({ titles, boxes: own }) => titles.length || own.length)
    .map(({ title, titles, boxes: own }) =>
      words.inFrame(title, [...titles.map(words.quoted), ...own.map(say)].join('; '))
    );

  const tied = new Set([
    ...links.parent.keys(),
    ...links.parent.values(),
    ...links.beside.flatMap(({ ends }) => ends),
    ...frames.flatMap(({ boxes: own }) => own)
  ]);
  const visited = new Set();
  const visit = at => {
    if (visited.has(at)) return;
    visited.add(at);
    const [under, below] = [links.under[at], links.below[at]];
    // A line leads to the top of a column: all of it stands under this box.
    const column = under.length === 1 ? links.below[under[0]] : [];
    if (column.length) {
      parts.push(words.inColumn(say(at), listOf([...under, ...column])));
      visited.add(under[0]);
      const own = links.under[under[0]];
      if (own.length) parts.push(words.underLines(say(under[0]), listOf(own)));
    } else if (under.length) parts.push(words.underLines(say(at), listOf(under)));
    if (below.length) parts.push(words.rightBelow(say(at), listOf(below)));
    [...under, ...column, ...below].forEach(visit);
  };
  const roots = boxes
    .map((_, at) => at)
    .filter(
      at =>
        tied.has(at) && !links.parent.has(at) && (links.under[at].length || links.below[at].length)
    );
  roots.forEach(visit);
  boxes.forEach((_, at) => links.parent.has(at) && visit(at));
  for (const { ends, isCrossed } of links.beside) {
    const own = ends.map(at => words.quoted(say(at)));
    parts.push(isCrossed ? words.crossedLines(own) : words.joinedBoxes(own));
  }

  // What the model saw, where nothing was measured: single boxes, and the tops of further trees.
  const isOpen = at =>
    !tied.has(at) || (joints.length > 0 && roots.length > 1 && roots.includes(at));
  const guessed = new Map();
  const placed = new Set();
  for (const { box, under, sure } of entriesOf(answer)) {
    if (sure !== true) continue;
    const [at, over] = [placeOf(box, names), placeOf(under, names)];
    if (at < 0 || over < 0 || at === over || !isOpen(at) || placed.has(at)) continue;
    // Not in a circle.
    if (links.parent.get(over) === at) continue;
    placed.add(at);
    guessed.set(over, [...(guessed.get(over) || []), at]);
  }
  for (const [over, own] of guessed) parts.push(words.maybeUnder(say(over), listOf(own)));
  const left = boxes.map((_, at) => at).filter(at => !tied.has(at) && !said.has(at));
  if (left.length) parts.push(words.openBoxes(listOf(left)));
  const more = others
    .reduce((list, text) => {
      // A word that goes on in the next line.
      const isBroken = /\p{L}-$/u.test(list.at(-1) || '') && /^\p{Ll}/u.test(text);
      return isBroken ? [...list.slice(0, -1), joined([list.at(-1), text])] : [...list, text];
    }, [])
    .map(text => withoutPoint(tidy(text)))
    .filter(Boolean);
  if (more.length) parts.push(words.otherTexts(more.join('; ')));
  return {
    text: parts.join(' '),
    isSure: !guessed.size && !left.length && !links.beside.some(({ isCrossed }) => isCrossed)
  };
}

/**
 * The same for a diagram whose boxes were not measured, as in a picture without letters of its own:
 * only what the model says, and as not sure. Words that are not among the labels are left out.
 *
 * @param {Object} answer
 * @param {{ labels?: Object[] }} facts
 * @param {Object} words
 * @returns {{ text: string, isSure: boolean }|null} Null for a picture that is no diagram of boxes.
 */
export function seenDiagram(answer, { labels = [] }, words) {
  const known = lettersOf(labels.map(({ text }) => text).join(' '));
  const isKnown = text =>
    Boolean(text) &&
    (!labels.length ||
      (text.match(/[\p{L}\d]+/gu) || []).every(word => known.includes(lettersOf(word))));
  const links = entriesOf(answer)
    .map(({ box, under, sure }) => ({
      box: withoutPoint(tidy(box)),
      under: withoutPoint(tidy(under)),
      isSeen: sure === true
    }))
    .filter(({ box, under }) => isKnown(box) && isKnown(under) && !isSameBox(box, under));
  if (!links.length) return null;
  const byUpper = Map.groupBy(
    links.filter(({ isSeen }) => isSeen),
    ({ under }) => under
  );
  const open = [...new Set(links.filter(({ isSeen }) => !isSeen).map(({ box }) => box))];
  const parts = [...byUpper].map(([under, own]) =>
    words.maybeUnder(under, [...new Set(own.map(({ box }) => box))].join('; '))
  );
  if (open.length) parts.push(words.openBoxes(open.join('; ')));
  return { text: parts.join(' '), isSure: false };
}
const isSameBox = (one, other) => lettersOf(one) === lettersOf(other);

/** What the model reads about the boxes: their numbers and words, and what was measured. */
export function diagramText({ boxes, joints, columns, groups, others = [] }) {
  const links = measuredLinks({ boxes, joints, columns });
  const numbers = own => own.map(at => at + 1).join(', ');
  const perBox = (lists, say) =>
    lists.flatMap((own, at) => (own.length ? [say(at + 1, numbers(own))] : []));
  const facts = [
    ...framesOf(groups).map(
      ({ title, titles, boxes: own }) =>
        `in the frame "${title}": ${[numbers(own), ...titles.map(name => `the frame "${name}"`)].filter(Boolean).join(', ')}`
    ),
    ...perBox(links.under, (at, own) => `lines from ${at} down to ${own}`),
    ...perBox(links.below, (at, own) => `right under ${at}: ${own}`),
    ...links.beside.map(({ ends, isCrossed }) =>
      isCrossed ? `lines that cross join some of ${numbers(ends)}` : `a line joins ${numbers(ends)}`
    )
  ];
  const tied = new Set([
    ...links.parent.keys(),
    ...links.parent.values(),
    ...links.beside.flatMap(({ ends }) => ends),
    ...groups.flatMap(({ boxes: own }) => own)
  ]);
  const open = boxes.map((_, at) => at).filter(at => !tied.has(at));
  return [
    'A diagram of boxes. Its boxes with their numbers:',
    ...boxes.map(({ lines }, at) => `[${at + 1}] ${joined(lines)}`),
    ...(facts.length ? [`Measured in the drawing: ${facts.join('; ')}`] : []),
    ...(open.length ? [`Nothing was measured for the boxes ${numbers(open)}`] : []),
    ...(others.length ? [`Words outside of the boxes: ${others.join('; ')}`] : [])
  ].join('\n');
}
