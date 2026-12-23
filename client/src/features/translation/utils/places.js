// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { isOpen } from './texts';

const keyOf = box => box.join(' ');

/**
 * Where the texts of a slide stand, one place for all texts of the same box.
 *
 * @param {Object[]} texts - Of one slide, as `GET …/segments` returns them.
 * @param {number|null} selectedId
 * @returns {Array<{ key: string, box: number[], text: Object, isOpen: boolean,
 *   isSelected: boolean }>} `text` is the one to go to: an open one if there is one.
 */
export function placesOf(texts, selectedId) {
  const places = new Map();
  for (const text of texts) {
    if (!text.box) continue;
    const key = keyOf(text.box);
    const place = places.get(key) || { key, box: text.box, text, isOpen: false, isSelected: false };
    if (isOpen(text) && !place.isOpen) Object.assign(place, { isOpen: true, text });
    if (text.id === selectedId) place.isSelected = true;
    places.set(key, place);
  }
  // Small boxes last, so a large one behind them does not take their clicks.
  const area = ({ box }) => box[2] * box[3];
  return [...places.values()].toSorted((a, b) => area(b) - area(a));
}
