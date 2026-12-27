// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Which uploaded font a document means. A PDF names a font `FrutigerLTStd-LightItalic`,
 * the file of the font calls its family `Frutiger LT Std`.
 *
 * @module services/documents/fonts/fontNames
 */

const STYLES =
  /^(mt|ps|std|pro|com|regular|roman|book|normal|text|light|medium|semi|demi|bold|black|heavy|extra|ultra|thin|italic|ital|it|oblique|obl|kursiv|[0-9])*$/;
const WEIGHTS = { true: 700, false: 400 };

const plain = name => name.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');

/** Whether a font of a document is of the family of this one, whatever its style. */
export function isOfFamily(name, { family, postscriptName }) {
  const wanted = plain(name);
  const own = plain(family);
  if (!wanted || !own) return false;
  if (wanted === plain(postscriptName)) return true;
  return wanted.startsWith(own) && STYLES.test(wanted.slice(own.length));
}

/**
 * @template {{ family: string, postscriptName: string, weight: number, isBold: boolean,
 *   isItalic: boolean }} Font
 * @param {Font[]} fonts
 * @param {{ name: string, isBold: boolean, isItalic: boolean }} wanted
 * @returns {Font|null} Null also when only another style of the family is there: a bold text has
 *   to stay bold.
 */
export function findFont(fonts, { name, isBold, isItalic }) {
  const wanted = plain(name);
  const distance = ({ weight }) => Math.abs(weight - WEIGHTS[Boolean(isBold)]);
  const found = fonts
    .filter(
      font =>
        font.isBold === Boolean(isBold) &&
        font.isItalic === Boolean(isItalic) &&
        isOfFamily(name, font)
    )
    .sort(
      (a, b) =>
        Number(plain(b.postscriptName) === wanted) - Number(plain(a.postscriptName) === wanted) ||
        plain(b.family).length - plain(a.family).length ||
        distance(a) - distance(b)
    );
  return found[0] || null;
}
