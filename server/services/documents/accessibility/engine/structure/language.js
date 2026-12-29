// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Which language a text is in, by its most frequent small words.
 *
 * @module services/documents/accessibility/engine/structure/language
 */

const WORDS = {
  de: 'der die das und ist nicht mit für von den dem des ein eine einer einem im zu zur zum auf als auch sich werden wird sind bei oder nach durch über an aus wie dass kann ihre sie wir haben',
  en: 'the of and to in is that for with are be this was have not by on from or which at an as it will can has been their you your we all these would should',
  fr: "le la les des et est dans pour que qui une sur par avec pas du au aux ce cette sont être ou vous nous leur plus ne se en d'un d'une",
  it: 'il lo gli di che è per con non una del della dei delle nel nella sono si al alla da più come anche ed ai dal questo questa essere le',
  es: 'el los las de que y en un una por con para del se no es al lo como más su sus son está este esta o ha la pero',
  pl: 'i w na z do się jest nie że o od za przez dla oraz lub to po jak przy są być który która które ich tym',
  tr: 've bir bu için ile olarak olan da de en çok daha gibi veya ya olduğu sonra kadar her ise tarafından',
  nl: 'de het een en van in is dat op te zijn met voor niet aan er om ook als bij door naar uit worden wordt deze',
  pt: 'o a os as de que e em um uma para com não por do da dos das no na se mais como ao foi são ou',
  da: 'og i at det er en til af på de med for der den som ikke et har om kan skal eller',
  sv: 'och att det i en som är på för av med den till inte om ett har de kan ska eller vid',
  cs: 'a se v na je že s z do o k i pro jako za od nebo jsou být který která které podle',
  ro: 'și de în la a cu pe care este nu din un o pentru sau mai sunt ca prin să',
  hr: 'i u je na se da za od su s koji koja koje ili kao iz o biti nije',
  hu: 'a az és hogy nem is egy van meg ez de vagy mint csak azt kell ki lehet'
};
const SETS = Object.entries(WORDS).map(([language, words]) => [
  language,
  new Set(words.split(' '))
]);

/** Scripts one language stands for well enough. */
const SCRIPTS = [
  [/\p{Script=Cyrillic}/gu, text => (/[іїєґ]/i.test(text) ? 'uk' : 'ru')],
  [/\p{Script=Greek}/gu, () => 'el'],
  [/\p{Script=Arabic}/gu, text => (/[پچژگ]/.test(text) ? 'fa' : 'ar')],
  [/\p{Script=Hebrew}/gu, () => 'he'],
  [/[\p{Script=Hiragana}\p{Script=Katakana}]/gu, () => 'ja'],
  [/\p{Script=Hangul}/gu, () => 'ko'],
  [/\p{Script=Han}/gu, () => 'zh']
];

/**
 * @param {string} text
 * @returns {{ language: string|null, share: number, lead: number, words: number }} `share` of the
 *   words that are frequent in the language, and how much more than in the next one.
 */
export function detectLanguage(text) {
  const letters = text.match(/\p{L}/gu)?.length || 0;
  for (const [script, languageOf] of SCRIPTS) {
    const count = text.match(script)?.length || 0;
    if (count > 0.3 * letters && count > 3) {
      return { language: languageOf(text), share: 1, lead: 1, words: count };
    }
  }
  const words = text.toLowerCase().match(/[\p{L}'’]+/gu) || [];
  if (!words.length) return { language: null, share: 0, lead: 0, words: 0 };
  const scores = SETS.map(([language, set]) => [
    language,
    words.reduce((sum, word) => sum + (set.has(word) ? 1 : 0), 0) / words.length
  ]).sort((a, b) => b[1] - a[1]);
  const [[language, share], [, next]] = scores;
  return {
    language: share > 0 ? language : null,
    share,
    lead: share - next,
    words: words.length
  };
}

/** The language of a whole document, or null. */
export function mainLanguage(text) {
  const { language, share, lead, words } = detectLanguage(text.slice(0, 200000));
  return language && words >= 5 && share > 0.08 && lead > 0.02 ? language : null;
}

/** A language of its own of one paragraph, only when it is clear. */
export function ownLanguage(text, main) {
  if (text.length < 45) return null;
  const { language, share, lead, words } = detectLanguage(text);
  if (!language || language === main || words < 8) return null;
  return share > 0.24 && lead > 0.13 ? language : null;
}
