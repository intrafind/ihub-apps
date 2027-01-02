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
import { boxedShape } from './likeness.js';

/** `code character` pairs, both in hex. `code-code` counts up. */
const WINGDINGS = `20 20 21 270F 22 2702 23 2701 24 1F453 25 1F56D 26 1F4D6 27 1F56F 28 260E 29 2706 2A 2709 2B
  1F583 2C 1F4EA 2D 1F4EB 2E 1F4EC 2F 1F4ED 30 1F4C1 31 1F4C2 32 1F4C4 33 1F5CF 34 1F5D0 35
  1F5C4 36 231B 37 2328 38 1F5B0 39 1F5B2 3A 1F4BB 3B 1F5B4 3C 1F4BE 3D 1F4BE 3E 2707 3F
  270D 40 270D 41 270C 42 1F44C 43 1F44D 44 1F44E 45 261C 46 261E 47 261D 48 261F 49 270B 4A
  263A 4B 1F610 4C 2639 4D 1F4A3 4E 2620 4F 2690 50 1F3F1 51 2708 52 263C 53 1F4A7 54 2744
  55 271E 56 271E 57 271E 58 2720 59 2721 5A 262A 5B 262F 5C 1F549 5D 2638 5E-69 2648 6A 26
  6B 26 6C 25CF 6D 274D 6E 25A0 6F 25A1 70 25A1 71 2751 72 2752 73 25C6 74 25C6 75 25C6 76
  2756 77 25C6 78 2327 79 2353 7A 2318 7B 2740 7C 273F 7D 275D 7E 275E 80 24EA 81-8A 2460 8B
  24FF 8C-95 2776 96 1F662 97-98 1F660 99 1F663 9A 1F65E 9B-9C 1F65C 9D 1F65F 9E B7 9F 2022
  A0 25AA A1 25CB A2 25CB A3 25CB A4 25C9 A5 25CE A6 1F53F A7 25AA A8 25FB A9 2726 AA 2726
  AB 2605 AC 2736 AD 2734 AE 2739 AF 2735 B0 2316 B1 2316 B2 27E1 B3 2311 B4 2BD1 B5 272A B6
  2730 B7-C2 1F550 C3-CA 2BB0 CB-CC 1F66A CD 1F655 CE 1F654 CF 1F657 D0 1F656 D1-D4 1F650 D5
  232B D6 2326 D7 25C4 D8 27A2 D9 25B2 DA 25BC DB 2190 DC 27B2 DD 2191 DE 2193 DF 2190 E0
  2192 E1 2191 E2 2193 E3 2196 E4 2197 E5 2199 E6 2198 E7 2190 E8 2794 E9 2191 EA 2193 EB
  2196 EC 2197 ED 2199 EE 2198 EF 21E6 F0 21E8 F1 21E7 F2 21E9 F3 2B04 F4 21F3 F5 2196 F6
  2197 F7 2199 F8 2198 F9 25AD FA 25AB FB 2717 FC 2713 FD 2612 FE 2611`;
const WINGDINGS_2 = `20 20 21-24 1F58A 25 2704 26 2700 27 1F57E 28 1F57D 29-31 1F5C5 32 1F4CB 33 1F5D1 34
  1F5D4 35-38 1F5B5 39 1F5AD 3A 1F5AF 3B 1F5B1 3C-3D 1F592 3E-41 1F598 42-43 1F448 44-49
  1F59C 4A-4B 1F446 4C-4D 1F5A2 4E 1F591 4F 2717 50 2713 51 2612 52-53 2611 54 2612 55
  2297 56 2297 57 1F6C7 58 29B8 59 1F671 5A 1F674 5B-5C 1F672 5D 203D 5E-60 1F679 61
  1F666 62-63 1F664 64 1F667 65 1F65A 66-67 1F658 68 1F65B 69 24EA 6A-73 2460 74 24FF
  75-7E 2776 80 2609 81 1F315 82-83 263D 84 2E3F 85 271D 86 1F547 87-92 1F55C 93-94
  1F668 95 22C5 96 25CF 97 2981 98 25CF 99 25CB 9A 25CB 9B 25CB 9C 25CB 9D 2299 9E 29BF
  9F 25AA A0 25AA A1 25FE A2-A3 25A0 A4 25A1 A5 25A1 A6 25A1 A7 25A3 A8 25A3 A9 25A3 AA
  25A3 AB 25C6 AC 25C6 AD 25C6 AE-B0 25C6 B1 25C8 B2 25C8 B3 25C8 B4 29EB B5 29EB B6
  29EB B7 29EB B8 25CA B9 25CA BA-BB 25D6 BC 25CF BD 25CF BE 25A0 BF 25C6 C0 2B1F C1
  2BC2 C2 2B23 C3 2B22 C4-C5 2BC3 C6 271A C7 271A C8 271A C9 271A CA 271A CB 271A CC
  271A CD 2715 CE 2715 CF 2715 D0 2715 D1 2715 D2 2715 D3 2715 D4 2217 D5 2217 D6 2217
  D7 2217 D8 2217 D9 2217 DA 2217 DB 2217 DC 2217 DD 2217 DE 2217 DF 2217 E0 2733 E1
  2733 E2 2733 E3 2733 E4 2733 E5 1F7C0 E6 1F7C2 E7 2726 E8 2726 E9 2605 EA 2605 EB 2736
  EC 2736 ED 2734 EE 2734 EF 2739 F0 2739 F1 1F7C3 F2 2726 F3 272F F4 2736 F5 2739 F6
  2726 F7 2726 F8 203B F9 2042`;
const WINGDINGS_3 = `20 20 21 2190 22 2192 23 2191 24 2193 25-26 2196 27 2199 28 2198 29 2190 2A 2192 2B 2191
  2C 2193 2D 2196 2E 2198 2F 2191 30-32 2193 33 2190 34 2192 35 2191 36 2193 37 2193 38
  2190 39 2192 3A 2190 3B 2192 3C 2190 3D 2192 3E 2190 3F 2192 40 21B5 41 21B3 42 21B5
  43 21B3 44 2190 45 2190 46 21B9 47 2B7F 48 2190 49 2192 4A 2191 4B 2193 4C 2B8F 4D-4E
  2B8D 4F 2B8C 50-51 2B6E 52 238B 53 2324 54 2303 55 2325 56 2423 57 237D 58 21EA 59
  2191 5A 2190 5B 2192 5C 2190 5D 2192 5E 2190 5F 2192 60 2190 61 2192 62 2190 63 2192
  64 2190 65 2192 66 2190 67 2192 68 2191 69 2193 6A-6B 2196 6C 2199 6D 2198 6E-6F 2194
  70 25B2 71 25BC 72 25B3 73 25BD 74 25C4 75 25BA 76 25C1 77 25B7 78 25E3 79 25E2 7A-7B
  25E4 7C 25C4 7D 25BA 7E 25B2 80 25BC 81 25B2 82 25BC 83 25C4 84 25BA 85 25C4 86 25BA
  87 25B2 88 25BC 89 2190 8A 2192 8B 2191 8C 2193 8D 2190 8E 2192 8F 2191 90 2193 91
  2190 92 2192 93 2191 94 2193 95 2190 96 2192 97 2191 98 2193 99 2190 9A 2192 9B 2191
  9C 2193 9D 2190 9E 2192 9F 2191 A0 2193 A1 2190 A2 2192 A3 2191 A4 2193 A5 2190 A6
  2192 A7 2190 A8 2192 A9 2190 AA 2192 AB 2190 AC-AF 1F89C B0 2192 B1 2190 B2 2192 B3
  2190 B4 2192 B5 2190 B6 2192 B7 2191 B8 2193 B9 2190 BA 2192 BB 2191 BC 2193 BD 2190
  BE 2192 BF 2191 C0 2193 C1 2190 C2 2192 C3 2191 C4 2193 C5 2190 C6 2192 C7 2191 C8
  2193 C9 2190 CA 2192 CB 2190 CC 2192 CD 2190 CE 2192 CF 2190 D0 2192 D1 2190 D2 2192
  D3 2191 D4 2193 D5-D6 2196 D7 2199 D8 2198 D9 2190 DA 2192 DB 2191 DC 2193 DD-DE 2196
  DF 2199 E0 2198 E1 2190 E2 2192 E3 2191 E4 2193 E5-E6 2196 E7 2199 E8 2198 E9 25C4 EA
  25BA EB 25B2 EC 25BC ED 2190 EE 2192 EF 2191 F0 2193`;
const WEBDINGS = `20 20 21-22 1F577 23 1F572 24 1F576 25 1F3C6 26 1F396 27 1F587 28-29 1F5E8 2A-2B 1F5F0
  2C 1F336 2D 1F397 2E 1F67E 2F 1F67C 30-32 1F5D5 33 25C4 34 25BA 35 25B2 36 25BC 37
  23EA 38 23E9 39 23EE 3A 23ED 3B-3D 23F8 3E 1F5DA 3F 1F5F3 40 1F6E0 41-44 1F3D7 45
  1F3DC 46 1F3ED 47 1F3DB 48 1F3E0 49 1F3D6 4A 1F3DD 4B 1F6E3 4C 1F50D 4D 1F3D4 4E-4F
  1F441 50 1F3DE 51 1F3D5 52 1F6E4 53 1F3DF 54 1F6F3 55 1F56C 56 1F56B 57 1F568 58 1F508
  59-5A 1F394 5B 1F5EC 5C 1F67D 5D 1F5ED 5E-5F 1F5EA 60 27F2 61 2714 62 1F6B2 63 25A1 64
  1F6E1 65 1F4E6 66 1F6F1 67 25A0 68 1F691 69 2139 6A 1F6E9 6B 1F6F0 6C 2726 6D 1F574 6E
  25CF 6F 1F6E5 70 1F694 71 27F3 72 2716 73 3F 74 1F6F2 75 1F687 76 1F68D 77 26F3 78
  29B8 79 2296 7A 1F6AD 7B 1F5EE 7C 23D0 7D 1F5EF 7E 1F5F2 80-81 1F6B9 82-83 1F6C9 84
  1F6BC 85 1F47D 86 1F3CB 87 26F7 88 1F3C2 89 1F3CC 8A 1F3CA 8B 1F3C4 8C-8D 1F3CD 8E
  1F698 8F 1F5E0 90 1F6E2 91 1F4B0 92 1F3F7 93 1F4B3 94 1F46A 95-97 1F5E1 98 272F 99-9A
  1F584 9B 1F583 9C 1F586 9D-9F 1F5B9 A0 1F575 A1 1F570 A2-A3 1F5BD A4 1F4CB A5-A6 1F5D2
  A7 1F56E A8 1F4DA A9-AA 1F5DE AB 1F5C3 AC 1F5C2 AD 1F5BC AE 1F3AD AF 1F39C B0-B1 1F398
  B2 1F3A7 B3 1F4BF B4 1F39E B5 1F4F7 B6 1F39F B7 1F3AC B8 1F4FD B9 1F4F9 BA 1F4FE BB
  1F4FB BC-BD 1F39A BE 1F4FA BF 1F4BB C0-C2 1F5A5 C3 1F579 C4 1F3AE C5-C6 1F57B C7 1F4DF
  C8 1F581 C9 1F580 CA-CB 1F5A8 CC 1F5BF CD 1F5AA CE 1F5DC CF-D0 1F512 D1 1F5DD D2 1F4E5
  D3 1F4E4 D4 1F573 D5-D8 1F323 D9 2601 DA 1F328 DB 1F327 DC-DD 1F329 DE 1F32C DF 1F32B
  E0 1F31C E1 1F321 E2 1F6CB E3 1F6CF E4 1F37D E5 1F378 E6 1F6CE E7 1F6CD E8 24C5 E9
  267F EA 1F6C6 EB 1F588 EC 1F393 ED-F0 1F5E4 F1 1F6EA F2 1F43F F3 1F426 F4 1F41F F5
  1F415 F6 1F408 F7 1F66C F8 1F66E F9 1F66D FA 1F66F FB 1F5FA FC 1F30D FD 1F30F FE 1F30E
  FF 1F54A`;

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

/** Fonts whose glyphs have the names of the letters they stand in for, if any. */
export const isPictureFont = fontName => /^(wingding|webding)/i.test(fontName);

/**
 * What a code of a picture font means. A name such as `l` or `section` says
 * the usual code, also where the file gives the glyph another one.
 */
export function pictureText(fontName, code, glyphName) {
  const letter = isPictureFont(fontName) && glyphName ? textOfName(glyphName) : null;
  const usual = letter?.length === 1 ? letter.charCodeAt(0) : code;
  const table = symbolTableOf(fontName);
  return table?.get(usual > 0xff ? code : usual) ?? null;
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

/** A picture is the one of the free font when it fits this well, and this much better than others. */
const FITS = [
  [0.75, 0.1],
  [0.5, 0.25]
];
/** A picture that fits and also has the usual number needs less. */
const FITS_NUMBER = [0.3, 0.08];
/** Two signs of the free font that differ in their size only. */
const SAME = 0.85;
/**
 * Numbers of glyphs in the Wingdings of today, which files keep. They do not follow the codes. Each
 * one with the width that proves the font: `number: [code, width]`.
 */
const WINGDINGS_NUMBERS = {
  131: [0xa7, 458],
  134: [0x6f, 891],
  198: [0xe0, 979],
  206: [0xe8, 1067]
};
const isWingdings = fontName => /^wingdings[^23]*$/i.test(fontName);

/** Reads the pictures of such a font when nothing says which code each one has. */
export class PictureReading {
  constructor({ fontName, program, shown, twin, judge }) {
    Object.assign(this, { fontName, program, twin, judge });
    this.table = symbolTableOf(fontName);
    this.shown = new Map(shown.map(each => [each.code, each]));
    this.used = 0;
  }

  /** @returns {string|null} */
  textOf(code) {
    const own = this.shown.get(code);
    if (!own) return null;
    const [known, width] = (isWingdings(this.fontName) && WINGDINGS_NUMBERS[own.glyph]) || [];
    if (known && Math.abs(own.width - width) <= 1) return this.table.get(known);
    const byNumber = this.twin?.pictureOf(own.glyph, own.width) ?? null;
    return byNumber ?? this.#byShape(own);
  }

  #byShape({ glyph }) {
    const shape = this.judge && boxedShape(this.program, glyph);
    if (!shape) return null;
    const ranking = this.judge.ranking(shape);
    const [best] = ranking;
    if (!best) return null;
    const next = ranking.find(({ text }) => this.judge.between(best.text, text) < SAME);
    const lead = best.score - (next?.score ?? 0);
    const fits = ([score, needed]) => best.score >= score && lead >= needed;
    const hasNumber = this.table.get(glyph + 29) === best.text;
    if (!FITS.some(fits) && !(hasNumber && fits(FITS_NUMBER))) return null;
    this.used += 1;
    return best.text;
  }

  /** The free font has another design, so a person has to compare. */
  get isUnsure() {
    return this.used > 0;
  }
}
