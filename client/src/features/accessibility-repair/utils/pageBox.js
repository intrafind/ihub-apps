// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * A place on a page as it stands in the picture of the page: a turned page
 * turns its places too.
 *
 * @param {Object} viewport - Of pdf.js.
 * @param {number[]} box - `[left, bottom, right, top]` in PDF points, before the page is turned.
 * @returns {{ left: number, top: number, width: number, height: number }} In the unit of `viewport`.
 */
export function placeInViewport(viewport, [x, y, right, top]) {
  const [oneX, oneY] = viewport.convertToViewportPoint(x, y);
  const [otherX, otherY] = viewport.convertToViewportPoint(right, top);
  return {
    left: Math.min(oneX, otherX),
    top: Math.min(oneY, otherY),
    width: Math.abs(otherX - oneX),
    height: Math.abs(otherY - oneY)
  };
}
