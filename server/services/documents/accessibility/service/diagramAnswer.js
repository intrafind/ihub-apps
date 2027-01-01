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
const SHORT_NAME = 90;
const MOST_BOXES = 300;
/** Letters for the sentence that says what is left out. */
const ROOM_FOR_REST = 160;
/** `Referat 11`, `Abteilung T 1`, `N 5`: the sign of an office, which needs no more words. */
const OFFICE = /^(?:\p{L}{3,}\s)?\p{L}{0,2}\s?\d{1,3}$/u;
/** A name does not end here: `Gewässerqualität/`, `Digitalisierung und`, `FORSCHUNGS-`. */
const GOES_ON = /[-/&+,\u00AD]$|(?<!\p{L})(?:und|oder|für|der|des|die|and|or|of|for|the)$/iu;
/** What is left out first of a text that is too long. */
const PHONE =
  /[,;]?\s*(?:Tel(?:efon)?|Fon|Fax|Phone|Raum|Zimmer|Zi|Room)\b[.:]*\s*\+?[\d(][\d\s()/–-]*/giu;
const ONLY_NUMBER = /^[\d\s()/–-]{4,}$/;

const tidy = text =>
  typeof text === 'string' ? text.replace(/[\u0000-\u001f\u007f\s]+/g, ' ').trim() : '';
const lettersOf = text => text.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
const withoutPoint = text => text.replace(/[.;:,\s]+$/u, '');

const joined = lines => tidy(joinedLines(lines));

/** The full words of each box, and a short name that no other box has. */
function namesOf(boxes) {
  const full = boxes.map(({ lines }) => withoutPoint(joined(lines)));
  const startOf = ({ lines }, count) => withoutPoint(joined(lines.slice(0, count)));
  const starts = boxes.map(
    box => new Set(box.lines.map((_, count) => lettersOf(startOf(box, count + 1))))
  );
  const short = boxes.map((box, at) => {
    const { lines } = box;
    // Nothing shows where the name ends when all lines look the same.
    const isOpenEnd = box.heading === lines.length && full[at].length > SHORT_NAME;
    const heading = isOpenEnd ? 1 : box.heading || 1;
    for (let count = 1; count < lines.length; count += 1) {
      const name = startOf(box, count);
      if (name.length > SHORT_NAME) break;
      const isOpen = GOES_ON.test(lines[count - 1].trim()) || /^\p{Ll}/u.test(lines[count]);
      const isWhole = count >= heading || OFFICE.test(name);
      const isOwn = starts.every((own, place) => place === at || !own.has(lettersOf(name)));
      if (!isOpen && isWhole && isOwn && /\p{L}{2}|\p{L}\d/u.test(name)) return name;
    }
    return full[at];
  });
  const withoutPhone = boxes.map(
    ({ lines }, at) =>
      withoutPoint(joined(lines.filter(line => !ONLY_NUMBER.test(line))).replace(PHONE, ' ')) ||
      full[at]
  );
  return { full, short, withoutPhone, starts };
}

const isLower = (one, other) => one.box[3] < (other.box[1] + other.box[3]) / 2;

/**
 * What lines drawn from box to box say. A box is under another one when it stands lower at the same
 * line. Boxes side by side at one line are only joined, unless the model puts all of them under the
 * box above one of them: then the drawing and the model say the same.
 *
 * @param {Object} diagram
 * @param {Map<number, Set<number>>} [seen] - By the model: the boxes that each one hangs on.
 * @returns {Object[]} More `joints`.
 */
function ledJoints({ boxes, chains = [] }, seen = new Map()) {
  const under = new Map();
  const add = (over, at) => under.set(over, new Set([...(under.get(over) || []), at]));
  const isSeen = (at, over) => seen.get(at)?.has(over) === true;
  const areUnder = (own, over) =>
    own.length > 0 && own.every(at => isSeen(at, over) && isLower(boxes[at], boxes[over]));
  const pairs = chains.flatMap(chain => chain.slice(1).map((at, place) => [chain[place], at]));
  const isRow = chain =>
    chain.slice(1).every((at, place) => {
      const [one, other] = [boxes[chain[place]], boxes[at]];
      return !isLower(one, other) && !isLower(other, one);
    });
  const taken = new Set();
  for (const chain of chains) {
    if (chain.length < 3 || isRow(chain)) continue;
    // All boxes of a column below its first one.
    const [over, ...own] = chain;
    if (!areUnder(own, over)) continue;
    own.forEach(at => add(over, at));
    taken.add(chain);
  }
  for (const [one, other] of pairs) {
    const [over, at] = isLower(boxes[other], boxes[one]) ? [one, other] : [other, one];
    if (!isLower(boxes[at], boxes[over])) continue;
    const isSaid = chains.some(
      chain => taken.has(chain) && chain.includes(one) && chain.includes(other)
    );
    if (!isSaid) add(over, at);
  }
  const rows = chains.filter(isRow);
  for (const row of rows) {
    // A line between two boxes alone is a link of its own.
    if (row.length < 3) continue;
    const over = [...under.keys()].find(
      place => row.some(at => under.get(place).has(at)) && areUnder(row, place)
    );
    if (over === undefined) continue;
    row.forEach(at => add(over, at));
    taken.add(row);
  }
  return [
    ...[...under].map(([over, own]) => ({ over: [over], under: [...own].sort((a, b) => a - b) })),
    ...rows.filter(row => !taken.has(row)).map(row => ({ over: [], under: row }))
  ];
}

/** Where each arrow leads to: `from` → `{ to, labels }`, in the order of the page. */
function arrowsOf(joints) {
  const led = joints.flatMap(({ arrow, labels = [] }) =>
    (arrow?.to || []).map(to => ({ from: arrow.from, to, labels }))
  );
  return Map.groupBy(led, ({ from }) => from);
}

/** The boxes that arrows leave, so that one hears them as they follow each other. */
function inFlow(arrows) {
  const targets = new Set([...arrows.values()].flat().map(({ to }) => to));
  const sources = [...arrows.keys()].sort((a, b) => a - b);
  const order = new Set();
  const follow = at => {
    if (!arrows.has(at) || order.has(at)) return;
    order.add(at);
    for (const { to } of arrows.get(at)) follow(to);
  };
  sources.filter(at => !targets.has(at)).forEach(follow);
  sources.forEach(follow);
  return [...order];
}

const isWithoutArrow = ({ arrow }) => !arrow;

/** The boxes under each box: from the lines, and from the columns. */
function measuredLinks({ boxes, joints: all, columns }) {
  const joints = all.filter(isWithoutArrow);
  const isSaidAlone = ({ labels, isBothWays }) => Boolean(labels?.length || isBothWays);
  const under = boxes.map(() => []);
  const below = boxes.map(() => []);
  const parent = new Map();
  for (const joint of joints) {
    const { over, under: lower } = joint;
    if (over.length !== 1 || isSaidAlone(joint)) continue;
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
    .filter(
      joint =>
        (joint.over.length !== 1 || isSaidAlone(joint)) && joint.over.concat(joint.under)[1] >= 0
    )
    .map(({ over, under: ends, isCrossed = false, isBothWays = false, labels = [] }) => ({
      ends: [...over, ...ends],
      isCrossed,
      isBothWays,
      labels
    }));
  // A box can hang on several others: `parent` knows the last one only.
  const tied = new Set([
    ...[under, below].flatMap(lists =>
      lists.flatMap((own, at) => (own.length ? [at, ...own] : []))
    ),
    ...beside.flatMap(({ ends }) => ends),
    ...all.flatMap(({ arrow }) => (arrow ? [arrow.from, ...arrow.to] : []))
  ]);
  return { under, below, beside, parent, tied };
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
function placeOf(named, { full, short, starts }) {
  const text = tidy(named);
  const number = /^\[?(\d{1,3})\]?$/.exec(text);
  if (number) return full[number[1] - 1] ? number[1] - 1 : -1;
  const letters = lettersOf(text);
  if (!letters) return -1;
  const same = [full, short].map(list => list.findIndex(own => lettersOf(own) === letters));
  const found = same.find(at => at >= 0);
  if (found !== undefined) return found;
  const begun = starts.flatMap((own, at) => (own.has(letters) ? [at] : []));
  return begun.length === 1 ? begun[0] : -1;
}

const entriesOf = ({ boxes }) =>
  (Array.isArray(boxes) ? boxes : [])
    .filter(entry => entry && typeof entry === 'object')
    .slice(0, MOST_BOXES);

/**
 * The parts of a text in the room there is. What has no room is counted: whole boxes are left out
 * only when their names alone are too long.
 */
function inRoom(parts, room, words) {
  const whole = parts.map(({ entries, say }) => say(entries)).join(' ');
  if (whole.length <= room) return whole;
  const said = [];
  let left = room - ROOM_FOR_REST;
  let rest = 0;
  for (const { entries, say, name } of parts) {
    let count = rest ? 0 : entries.length;
    const sizeOf = own => say(entries.slice(0, own)).length + 1;
    while (count && sizeOf(count) > left) count -= 1;
    if (count) {
      said.push(say(entries.slice(0, count)));
      left -= sizeOf(count);
    }
    if (count === entries.length) continue;
    const missing = entries.length - count;
    if (!rest && name) said.push(words.notNamed(missing, name));
    else rest += missing;
    // What follows is only counted, so that the gap is one.
    if (!rest) left = 0;
  }
  if (rest) said.push(words.notNamed(rest));
  return said.join(' ');
}

/**
 * @param {Object} answer - Of the model: `boxes: [{ box, under, sure }]`.
 * @param {Object} given - Of the facts, from `diagramsIn`.
 * @param {Object} words - In the language of the document.
 * @param {number} [room] - Letters. A longer text loses its phone numbers first, then all but the
 *   names of the boxes.
 * @returns {{ text: string, isSure: boolean }}
 */
export function measuredDiagram(answer, given, words, room = Infinity) {
  const names = namesOf(given.boxes);
  const claims = entriesOf(answer)
    .filter(({ sure }) => sure === true)
    .map(({ box, under }) => [placeOf(box, names), placeOf(under, names)])
    .filter(([at, over]) => at >= 0 && over >= 0 && at !== over);
  const seen = new Map();
  for (const [at, over] of claims) seen.set(at, new Set([...(seen.get(at) || []), over]));
  const diagram = { ...given, joints: [...given.joints, ...ledJoints(given, seen)] };
  const told = [names.full, names.withoutPhone, names.short].map(full =>
    partsOf(diagram, claims, { full, short: names.short }, words)
  );
  const fitting = told.find(({ parts }) => {
    const text = parts.map(({ entries, say }) => say(entries)).join(' ');
    return text.length <= room;
  });
  const { parts, isSure } = fitting || told.at(-1);
  return { text: inRoom(parts, room, words), isSure: isSure && fitting === told[0] };
}

/** What is said, as lists: `{ entries, say, name }`. `say` makes a sentence of the entries. */
function partsOf(diagram, claims, names, words) {
  const { boxes, joints, groups, chains = [], others = [] } = diagram;
  const links = measuredLinks(diagram);
  const frames = framesOf(groups);
  const said = new Set();
  /** In full for the first time, then by its short name. */
  const say = at => {
    if (said.has(at)) return names.short[at];
    said.add(at);
    return names.full[at];
  };
  const parts = [];
  const tell = (sentence, name, entries) =>
    parts.push({ entries, name, say: own => sentence(name, own.join('; ')) });
  const tellAll = (sentence, entries) =>
    parts.push({ entries, say: own => sentence(own.join('; ')) });
  for (const { title, titles, boxes: own } of frames) {
    if (titles.length || own.length)
      tell(words.inFrame, title, [...titles.map(words.quoted), ...own.map(say)]);
  }

  const arrows = arrowsOf(joints);
  for (const from of inFlow(arrows)) {
    const name = say(from);
    parts.push({
      name,
      entries: arrows
        .get(from)
        .map(({ to, labels }) =>
          labels.length ? words.atLine(say(to), labels.join(' ')) : say(to)
        ),
      say: own => words.arrowsTo(name, own.join('; '), own.length)
    });
  }

  const tied = new Set([...links.tied, ...frames.flatMap(({ boxes: own }) => own)]);
  const visited = new Set();
  const visit = at => {
    if (visited.has(at)) return;
    visited.add(at);
    const [under, below] = [links.under[at], links.below[at]];
    // A line leads to the top of a column: all of it stands under this box.
    const column = under.length === 1 && !chains.length ? links.below[under[0]] : [];
    if (column.length) {
      tell(words.inColumn, say(at), [...under, ...column].map(say));
      visited.add(under[0]);
      const own = links.under[under[0]];
      if (own.length) tell(words.underLines, say(under[0]), own.map(say));
    } else if (under.length) tell(words.underLines, say(at), under.map(say));
    if (below.length) tell(words.rightBelow, say(at), below.map(say));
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
  for (const { ends, isCrossed, isBothWays, labels } of links.beside) {
    const own = ends.map(at => words.quoted(say(at)));
    const plain = isBothWays ? words.bothWays : words.joinedBoxes;
    const named = labels.length ? names => words.joinedWith(names, labels.join(' ')) : plain;
    parts.push({ entries: own, say: isCrossed ? words.crossedLines : named });
  }

  // What the model saw, where nothing was measured: single boxes, and the tops of further trees.
  const isOpen = at =>
    !tied.has(at) || (joints.length > 0 && roots.length > 1 && roots.includes(at));
  const areLed = (at, over) => chains.some(chain => chain.includes(at) && chain.includes(over));
  const guessed = new Map();
  const placed = new Set();
  for (const [at, over] of claims) {
    if (!isOpen(at) || placed.has(at) || areLed(at, over)) continue;
    // Not in a circle.
    if (links.parent.get(over) === at) continue;
    placed.add(at);
    guessed.set(over, [...(guessed.get(over) || []), at]);
  }
  for (const [over, own] of guessed) tell(words.maybeUnder, say(over), own.map(say));
  const left = boxes.map((_, at) => at).filter(at => !tied.has(at) && !said.has(at));
  if (left.length) tellAll(words.openBoxes, left.map(say));
  const more = others.map(text => withoutPoint(tidy(text))).filter(Boolean);
  if (more.length) tellAll(words.otherTexts, more);
  return {
    parts,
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
export function diagramText(diagram) {
  const { boxes, groups, others = [] } = diagram;
  const joints = [...diagram.joints, ...ledJoints(diagram)];
  const links = measuredLinks({ ...diagram, joints });
  const arrows = arrowsOf(diagram.joints);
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
    ...inFlow(arrows).flatMap(from =>
      arrows
        .get(from)
        .map(
          ({ to, labels }) =>
            `an arrow from ${from + 1} to ${to + 1}${labels.length ? ` with the words "${labels.join(' ')}"` : ''}`
        )
    ),
    ...links.beside.map(({ ends, isCrossed }) =>
      isCrossed ? `lines that cross join some of ${numbers(ends)}` : `a line joins ${numbers(ends)}`
    )
  ];
  const tied = new Set([...links.tied, ...groups.flatMap(({ boxes: own }) => own)]);
  const open = boxes.map((_, at) => at).filter(at => !tied.has(at));
  return [
    'A diagram of boxes. Its boxes with their numbers:',
    ...boxes.map(({ lines }, at) => `[${at + 1}] ${joined(lines)}`),
    ...(facts.length ? [`Measured in the drawing: ${facts.join('; ')}`] : []),
    ...(open.length ? [`Nothing was measured for the boxes ${numbers(open)}`] : []),
    ...(others.length ? [`Words outside of the boxes: ${others.join('; ')}`] : [])
  ].join('\n');
}
