// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Which language a text is in, by its most frequent small words.
 *
 * @module services/documents/accessibility/engine/structure/language
 */

const WORDS = {
  de: 'der die das und ist nicht mit für von den dem des ein eine einer einem im zu zur zum auf als auch sich werden wird sind bei oder nach durch über an aus wie dass kann ihre sie wir haben am vom beim bis unter vor sowie wurde wurden diese dieser dieses nur noch aber mehr es uns einen eines unser unsere hat hier wenn um so er war ab je seit gegen zwischen ohne bitte ihr ihrer ihren',
  en: 'the of and to in is that for with are be this was have not by on from or which at an as it will can has been their you your we all these would should our its but if also may than other into such more who any do how no there they he she his her were per each between',
  fr: "le la les des et est dans pour que qui une sur par avec pas du au aux ce cette sont être ou vous nous leur plus ne se en d'un d'une un de il elle ils son sa ses mais comme tout aussi sans entre leurs fait votre vos nos notre ces été ont",
  it: 'il lo gli di che è per con non una del della dei delle nel nella sono si al alla da più come anche ed ai dal questo questa essere le un in la ha hanno alle dalla sul sulla tra ma se degli nei ogni',
  es: 'el los las de que en un una por con para del se no es al lo como más su sus son está este esta ha la pero sin sobre entre también ser fue han cada hasta desde cuando muy',
  pl: 'na do się jest nie że od za przez dla oraz lub to po jak przy są być który która które ich tym czy ale tylko ze tego jego może był była było przed pod nad między także również jako we tej tych roku można należy',
  tr: 've bir bu için ile olarak olan da de en çok daha gibi veya ya olduğu sonra kadar her ise tarafından ne değil var olur',
  nl: 'de het een en van in is dat op te zijn met voor niet aan er om ook als bij door naar uit worden wordt deze of tot dit hun heeft hebben kan meer over onder tussen nog wij maar',
  pt: 'os as de que em um uma para com não por da do dos das no na se mais como ao foi são ou pela pelo nos nas sua seu também entre sobre ser está sem até',
  da: 'og at det er en til af på de med for der den som ikke et har om kan skal eller fra ved var vi blev efter også blive være',
  sv: 'och att det en som är på för av med den till inte om ett har de kan ska eller vid från var vi efter också blir vara under mellan',
  cs: 'se na je že do pro jako za od nebo jsou být který která které podle ke ze ve po při ale tak také když až by byl byla bylo byly jeho jejich není mezi již jen kde před pod nad však této tento roku musí může',
  ro: 'și de în la cu pe care este nu din un pentru sau mai sunt ca prin să cu al ale fost acest această dintre între fi se',
  hr: 'je na se da za od su koji koja koje ili kao iz biti nije što do po bi te ali sve prema između te kod samo može',
  hu: 'az és hogy nem is egy van meg ez de vagy mint csak azt kell ki lehet volt még már sem a pedig ha el'
};
const SETS = Object.entries(WORDS).map(([language, words]) => [
  language,
  new Set(words.split(' ').filter(word => word.length > 1 || word === 'è'))
]);

const WORDS_OF = new Map(SETS);

/** Letters that hint at a language; several languages can share one. */
const LETTERS = Object.entries({
  de: 'äöüß',
  fr: 'éèêàâçùûîôœë',
  it: 'àèéìòù',
  es: 'áéíóúñ',
  pl: 'łąęśźżćńó',
  tr: 'ğışçöü',
  pt: 'ãõçáéíóúâêô',
  da: 'æøå',
  sv: 'åäö',
  cs: 'ěřůčšžýáíéúťďň',
  ro: 'ășțâîşţ',
  hr: 'čćžšđ',
  hu: 'őűáéíóöüú'
});
/** What a word with such a letter counts, against a frequent word. */
const HINT = 0.4;

/** Languages so near to one of those above that their texts can be taken for it. */
const NEAR = {
  sk: 'cs',
  no: 'da',
  nb: 'da',
  nn: 'da',
  bs: 'hr',
  sr: 'hr',
  sl: 'hr',
  ca: 'es',
  gl: 'pt',
  lb: 'de',
  gsw: 'de',
  af: 'nl'
};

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
 * Letters that stand alone say nothing: "a", "s" and "v" are Czech words, and marks of points,
 * units and columns in every language.
 *
 * @param {string} text
 * @returns {{ language: string|null, share: number, lead: number, words: number, hits: number, marked: number }}
 *   `share` of the words that are frequent in the language, how much more than in the next one,
 *   how many different ones there are, and how many others have a letter of that language.
 */
export function detectLanguage(text) {
  const letters = text.match(/\p{L}/gu)?.length || 0;
  for (const [script, languageOf] of SCRIPTS) {
    const count = text.match(script)?.length || 0;
    if (count > 0.3 * letters && count > 3) {
      return {
        language: languageOf(text),
        share: 1,
        lead: 1,
        words: count,
        hits: count,
        marked: 0
      };
    }
  }
  const words = (text.toLowerCase().match(/[\p{L}'’]+/gu) || [])
    .map(word => word.replaceAll('’', "'"))
    .filter(word => word.length > 1 || word === 'è');
  if (!words.length) return { language: null, share: 0, lead: 0, words: 0, hits: 0, marked: 0 };
  const counts = new Map();
  for (const word of words) counts.set(word, (counts.get(word) || 0) + 1);
  const hints = new Map(LETTERS.map(([language]) => [language, []]));
  for (const [word, count] of counts) {
    if (!/[^a-z']/.test(word)) continue;
    for (const [language, own] of LETTERS) {
      if (!WORDS_OF.get(language).has(word) && [...word].some(letter => own.includes(letter))) {
        hints.get(language).push(count);
      }
    }
  }
  const scores = SETS.map(([language, set]) => {
    const own = [...counts].filter(([word]) => set.has(word));
    const frequent = own.reduce((sum, [, count]) => sum + count, 0);
    const marked = hints.get(language) || [];
    const hinted = marked.reduce((sum, count) => sum + count, 0);
    const score = (frequent + HINT * hinted) / words.length;
    return { language, score, hits: own.length, marked: marked.length };
  }).sort((a, b) => b.score - a.score);
  const [{ language, score, hits, marked }, next] = scores;
  return {
    language: score > 0 ? language : null,
    share: score,
    lead: score - next.score,
    words: words.length,
    hits,
    marked
  };
}

/** The language of a whole document, or null. */
export function mainLanguage(text) {
  const { language, share, lead, words, hits, marked } = detectLanguage(text.slice(0, 200000));
  if (!language || words < 5 || share <= 0.08) return null;
  const isClear = words < 40 ? hits + marked > 1 && lead > 0.08 : hits > 3 && lead > 0.02;
  return isClear ? language : null;
}

/**
 * A language as a file names it, or null when that is no language. Some programs write signs behind it
 * that nobody sees, such as a zero.
 */
export function namedLanguage(value) {
  if (typeof value !== 'string') return null;
  const tag = value.replace(/[\p{C}\p{Z}]+/gu, '').replaceAll('_', '-');
  if (!/^[a-z]{2,3}(-|$)/i.test(tag)) return null;
  try {
    const [own] = Intl.getCanonicalLocales(tag);
    return /^(und|zxx|mul|mis)\b/.test(own) ? null : own;
  } catch {
    return null;
  }
}

/** The language a file says it is in, unless its text is clearly in another one; or null. */
export function declaredLanguage(value, text) {
  const named = namedLanguage(value);
  if (!named) return null;
  const base = named.split('-')[0];
  const { language, share, lead, words, hits, marked } = detectLanguage(text.slice(0, 200000));
  if (language === base || language === NEAR[base]) return named;
  const isOther = words >= 20 && hits > 3 && hits + marked > 5 && share > 0.18 && lead > 0.08;
  return isOther ? null : named;
}

/** A language of its own of one paragraph, only when it is clear. */
export function ownLanguage(text, main) {
  if (text.length < 45) return null;
  const { language, share, lead, words, hits } = detectLanguage(text);
  if (!language || language === main || language === NEAR[main]) return null;
  return words >= 8 && hits >= 3 && share > 0.24 && lead > 0.13 ? language : null;
}
