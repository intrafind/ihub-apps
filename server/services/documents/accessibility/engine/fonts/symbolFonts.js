// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * What the characters of picture fonts mean. Their codes are those of letters,
 * so `l` is a black circle in Wingdings.
 *
 * Where Unicode has an old and a new character for the same picture, the old
 * one stands here, because screen readers have words for it.
 *
 * @module services/documents/accessibility/engine/fonts/symbolFonts
 */
import { ENCODINGS, textOfName } from './glyphNames.js';

/** `code character` pairs, both in hex. `code-code` counts up. */
const WINGDINGS = `20 20 21 270F 22 2702 23 2701 24 1F453 25 1F56D 26 1F4D6 27 1F56F 28 260E 29 2706
  2A 2709 2B 1F583 2C 1F4EA 2D 1F4EB 2E 1F4EC 2F 1F4ED 30 1F4C1 31 1F4C2 32 1F4C4 33 1F5CF 34 1F5D0
  35 1F5C4 36 231B 37 2328 38 1F5B0 39 1F5B2 3A 1F4BB 3B 1F5B4 3C 1F4BE 3D 1F4BE 3E 2707 3F 270D
  40 270D 41 270C 42 1F44C 43 1F44D 44 1F44E 45 261C 46 261E 47 261D 48 261F 49 270B 4A 263A 4B 1F610
  4C 2639 4D 1F4A3 4E 2620 4F 2690 50 1F3F1 51 2708 52 263C 53 1F4A7 54 2744 55 271E 56 271E 57 271E
  58 2720 59 2721 5A 262A 5B 262F 5C 1F549 5D 2638 5E-69 2648 6A 26 6B 26 6C 25CF 6D 274D 6E 25A0
  6F 25A1 70 25A1 71 2751 72 2752 73 25C6 74 25C6 75 25C6 76 2756 77 25C6 78 2327 79 2353 7A 2318
  7B 2740 7C 273F 7D 275D 7E 275E 80 24EA 81-8A 2460 8B 24FF 8C-95 2776 9E B7 9F 2022 A0 25AA A1 25CB
  A2 25CB A3 25CB A4 25C9 A5 25CE A6 1F53F A7 25AA A8 25FB A9 2726 AA 2726 AB 2605 AC 2736 AD 2734
  AE 2739 AF 2735 B0 2316 B1 2316 B2 27E1 B3 2311 B4 2BD1 B5 272A B6 2730 B7-C2 1F550 D5 232B D6 2326
  D7 25C4 D8 27A2 D9 25B2 DA 25BC DB 2190 DC 27B2 DD 2191 DE 2193 DF 2190 E0 2192 E1 2191 E2 2193
  E3 2196 E4 2197 E5 2199 E6 2198 E7 2190 E8 2794 E9 2191 EA 2193 EB 2196 EC 2197 ED 2199 EE 2198
  EF 21E6 F0 21E8 F1 21E7 F2 21E9 F3 2B04 F4 21F3 F5 2196 F6 2197 F7 2199 F8 2198 F9 25AD FA 25AB
  FB 2717 FC 2713 FD 2612 FE 2611`;
const WINGDINGS_2 = `20 20 4F 2717 50 2713 51 2612 52 2611 53 2612 54 2612 55 2717 56 2717 58 2297
  69-72 2460 75 24EA 97 25CF 98 25CF 99 25CF 9F 25A0 A0 25A0 A1 25A0 A2 25A0 A3 25A1 A4 25A1 A5 25A1
  AE 25C6 AF 25C7 B0 25C7`;
const WINGDINGS_3 = `20 20 21 2190 22 2192 23 2191 24 2193 25 2196 26 2197 27 2199 28 2198 66 2190 67 2192
  68 2191 69 2193 6A 2196 6B 2197 6C 2199 6D 2198 70 25B2 71 25BC 72 25B3 73 25BD 74 25C4 75 25BA
  76 25C1 77 25B7 7D 25BA 7C 25C4 7B 25C4 80 25B2 81 25BC`;
const WEBDINGS = `20 20 31 1F587 33 25C4 34 25BA 35 25B2 36 25BC 37 23EA 38 23E9 39 23EE 3A 23ED 3B 23F8
  3C 23F9 3D 23FA 56 1F551 59 2665 60 27F3 61 2714 63 25A1 67 25A0 69 2139 6E 25CF 72 2716 73 3F
  76 26C5 78 1F6C8 95 1F4F7 9A 1F4C5 9C 1F552 A8 2139 C8 1F4DE C9 1F4DE`;

function tableOf(text) {
  const words = text.split(/\s+/);
  const table = new Map();
  for (let at = 0; at < words.length; at += 2) {
    const [first, last = first] = words[at].split('-').map(code => parseInt(code, 16));
    const start = parseInt(words[at + 1], 16);
    for (let code = first; code <= last; code += 1) {
      table.set(code, String.fromCodePoint(start + code - first));
    }
  }
  return table;
}

const namedTable = encoding =>
  new Map(
    ENCODINGS[encoding].flatMap((name, code) => {
      const text = name && textOfName(name);
      return text ? [[code, text]] : [];
    })
  );

const FONTS = [
  [/^(wingdings|wingding)[ -]?2/i, () => tableOf(WINGDINGS_2)],
  [/^(wingdings|wingding)[ -]?3/i, () => tableOf(WINGDINGS_3)],
  [/^wingding/i, () => tableOf(WINGDINGS)],
  [/^webdings/i, () => tableOf(WEBDINGS)],
  [/^(zapf ?dingbats|itc ?zapf ?dingbats|dingbats)/i, () => namedTable('ZapfDingbatsEncoding')],
  [/^(open)?symbol(mt|neu|ps)?($|[ ,-])/i, () => namedTable('SymbolEncoding')]
];
/** The list signs of Symbol and Wingdings, which Word also writes in fonts of other names. */
const LIST_SIGNS = new Map([
  [0xb7, '•'],
  [0xa7, '▪']
]);
const tables = new Map();

/** @returns {Map<number, string>|null} Code to character, when the font is a known picture font. */
export function symbolTableOf(fontName) {
  const index = FONTS.findIndex(([pattern]) => pattern.test(fontName));
  if (index < 0) return null;
  if (!tables.has(index)) tables.set(index, FONTS[index][1]());
  return tables.get(index);
}

/**
 * The real character for a private one. Word writes the codes of picture
 * fonts as U+F000 and up.
 */
export function readableText(text, fontName) {
  const table = symbolTableOf(fontName) || LIST_SIGNS;
  const chars = Array.from(text, char => {
    const code = char.codePointAt(0);
    return code >= 0xf000 && code <= 0xf0ff ? table.get(code - 0xf000) : null;
  });
  return chars.length && chars.every(Boolean) ? chars.join('') : null;
}
