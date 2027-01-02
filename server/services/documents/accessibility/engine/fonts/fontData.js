// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Tables every font reader needs, from the PDF, the CFF and the TrueType specification and from the
 * Adobe Glyph List. In `font-names.json`, `-` is a code without a name.
 *
 * @module services/documents/accessibility/engine/fonts/fontData
 */
import names from './font-names.json' with { type: 'json' };

const listOf = text => text.split(' ').map(name => (name === '-' ? '' : name));

export const STANDARD = listOf(names.STANDARD);
export const WIN_ANSI = listOf(names.WIN_ANSI);
export const MAC_ROMAN = listOf(names.MAC_ROMAN);
export const MAC_EXPERT = listOf(names.MAC_EXPERT);
export const SYMBOL = listOf(names.SYMBOL);
export const ZAPF_DINGBATS = listOf(names.ZAPF_DINGBATS);
export const CFF_EXPERT = listOf(names.CFF_EXPERT);
export const CFF_STRINGS = listOf(names.CFF_STRINGS);
export const EXPERT_CHARSET = listOf(names.EXPERT_CHARSET);
export const EXPERT_SUBSET_CHARSET = listOf(names.EXPERT_SUBSET_CHARSET);
export const MAC_GLYPH_ORDER = listOf(names.MAC_GLYPH_ORDER);

/** `name hex` pairs: the Adobe Glyph List. A name for several characters has them joined by `_`. */
export const { GLYPH_LIST } = names;

/** The names of ZapfDingbats, which the Adobe Glyph List does not have. */
export const { DINGBATS_LIST } = names;
