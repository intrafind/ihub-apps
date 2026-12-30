// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Sizes and distances of boxes: `[left, bottom, right, top]` in points.
 *
 * @module services/documents/accessibility/engine/boxes
 */

export const widthOf = box => box[2] - box[0];
export const heightOf = box => box[3] - box[1];
export const areaOf = box => Math.max(0, widthOf(box)) * Math.max(0, heightOf(box));
export const middleOf = (box, axis) => (box[axis] + box[axis + 2]) / 2;
export const join = (a, b) => [
  Math.min(a[0], b[0]),
  Math.min(a[1], b[1]),
  Math.max(a[2], b[2]),
  Math.max(a[3], b[3])
];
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
/** So that a line has an area. */
export const padded = ([left, bottom, right, top]) => [
  left - 0.5,
  bottom - 0.5,
  right + 0.5,
  top + 0.5
];
export const shareIn = (inner, outer) => common(inner, outer) / Math.max(areaOf(inner), 0.01);
/** How far apart two boxes are, across and up. */
export const gapsOf = (a, b) => [
  Math.max(0, a[0] - b[2], b[0] - a[2]),
  Math.max(0, a[1] - b[3], b[1] - a[3])
];
/** Whether the middle of a box is between the edges of the other one. */
export const isBeside = (box, other, axis, room = 0) =>
  middleOf(box, axis) > other[axis] - room && middleOf(box, axis) < other[axis + 2] + room;
