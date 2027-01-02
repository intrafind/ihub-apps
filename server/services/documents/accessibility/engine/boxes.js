// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Sizes and distances of boxes: `[left, bottom, right, top]` in points, on the page or along its text.
 *
 * @module services/documents/accessibility/engine/boxes
 */

export const widthOf = box => box[2] - box[0];
export const heightOf = box => box[3] - box[1];
export const areaOf = box => Math.max(0, widthOf(box)) * Math.max(0, heightOf(box));
export const middleOf = (box, axis) => (box[axis] + box[axis + 2]) / 2;
/** The middle of a box as a point. */
export const centerOf = ([l, b, r, t]) => [(l + r) / 2, (b + t) / 2];
/** The box around both; the first one may be missing yet. */
export const join = (a, b) =>
  a
    ? [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[2], b[2]), Math.max(a[3], b[3])]
    : [...b];
/** The smallest box around boxes. */
export function around(boxes) {
  const box = [Infinity, Infinity, -Infinity, -Infinity];
  for (const [l, b, r, t] of boxes) {
    if (l < box[0]) box[0] = l;
    if (b < box[1]) box[1] = b;
    if (r > box[2]) box[2] = r;
    if (t > box[3]) box[3] = t;
  }
  return box;
}

export const common = (a, b) =>
  areaOf([Math.max(a[0], b[0]), Math.max(a[1], b[1]), Math.min(a[2], b[2]), Math.min(a[3], b[3])]);
export const within = (box, clip) => {
  const left = Math.min(Math.max(box[0], clip[0]), clip[2]);
  const bottom = Math.min(Math.max(box[1], clip[1]), clip[3]);
  return [
    left,
    bottom,
    Math.max(left, Math.min(box[2], clip[2])),
    Math.max(bottom, Math.min(box[3], clip[3]))
  ];
};
/** Whether a point is in a box. */
export const isInside = (box, x, y, room = 0) =>
  x >= box[0] - room && x <= box[2] + room && y >= box[1] - room && y <= box[3] + room;
/** So that a line has an area. */
export const padded = ([left, bottom, right, top]) => [
  left - 0.5,
  bottom - 0.5,
  right + 0.5,
  top + 0.5
];
export const shareIn = (inner, outer) => common(inner, outer) / Math.max(areaOf(inner), 0.01);
/** The same where a line counts as a whole: it has no area. */
export function shareInside(inner, outer) {
  const width = Math.min(inner[2], outer[2]) - Math.max(inner[0], outer[0]);
  const height = Math.min(inner[3], outer[3]) - Math.max(inner[1], outer[1]);
  if (width < 0 || height < 0) return 0;
  const area = areaOf(inner);
  return area > 0 ? (width * height) / area : 1;
}
/** How far apart two boxes are, across and up. */
export const gapsOf = (a, b) => [
  Math.max(0, a[0] - b[2], b[0] - a[2]),
  Math.max(0, a[1] - b[3], b[1] - a[3])
];
export const gapOf = (a, b) => Math.max(...gapsOf(a, b));
/** Whether the middle of a box is between the edges of the other one. */
export const isBeside = (box, other, axis, room = 0) =>
  middleOf(box, axis) > other[axis] - room && middleOf(box, axis) < other[axis + 2] + room;
