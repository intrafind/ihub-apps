// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Reads the figures, periods and references of a German text, and decides which period a figure belongs to.
 *
 * @module services/parliamentaryAnswers/figures
 */

// ───────────────────────────── text helpers ─────────────────────────────
export const MON = [
  'Januar',
  'Februar',
  'März',
  'April',
  'Mai',
  'Juni',
  'Juli',
  'August',
  'September',
  'Oktober',
  'November',
  'Dezember'
];
const MONA =
  '(?:Januar|Februar|März|April|Mai|Juni|Juli|August|September|Oktober|November|Dezember|Jan\\.|Feb\\.|Apr\\.|Aug\\.|Sept?\\.|Okt\\.|Nov\\.|Dez\\.)';
export const monNo = s => MON.findIndex(m => m.slice(0, 3) === s.slice(0, 3)) + 1;
export const norm = s =>
  String(s ?? '')
    .normalize('NFC')
    .replace(/[\u00ad\u200b\ufeff]/g, '')
    .replace(/[\u00a0\u2000-\u200a\u202f\t]/g, ' ');
/** Same text regardless of line breaks, hyphenation, quotation marks and dashes. */
export const key = s =>
  norm(s)
    .toLowerCase()
    .replace(/(\p{L})-\s*\n\s*(?=\p{Ll})/gu, '$1')
    .replace(/[„“”"‚‘’'»«*]/g, '')
    .replace(/[–—−]/g, '-')
    .replace(/\s+/g, '')
    .replace(/(?<=\p{L})-(?=\p{L})/gu, '');
export const pad = n => String(n).padStart(2, '0');
export const lastDay = (y, m) => new Date(Date.UTC(y, m, 0)).getUTCDate();
export const deDate = iso => {
  const [y, m, d] = String(iso).split('-');
  return `${+d}. ${MON[+m - 1]} ${y}`;
};

// ───────────────────────────── periods: closed date intervals ─────────────────────────────
export const P = (a, b, type, label) => ({ a, b, type, label });
export const yearP = y => P(`${y}-01-01`, `${y}-12-31`, 'year', `${y}`);
export const same = (p, q) => p.a === q.a && p.b === q.b;
export const inside = (p, q) => p.a >= q.a && p.b <= q.b;
export const spanOf = l =>
  P(
    l.reduce((m, p) => (p.a < m ? p.a : m), l[0].a),
    l.reduce((m, p) => (p.b > m ? p.b : m), l[0].b),
    'range',
    `${l[0].label} bis ${l.at(-1).label}`
  );
const ORD = {
  erste: 1,
  ersten: 1,
  erstes: 1,
  zweite: 2,
  zweiten: 2,
  zweites: 2,
  dritte: 3,
  dritten: 3,
  vierte: 4,
  vierten: 4,
  I: 1,
  II: 2,
  III: 3,
  IV: 4,
  1: 1,
  2: 2,
  3: 3,
  4: 4
};
const ORDRX = '(ersten?|zweiten?|dritten?|vierten?|[1-4]\\.|I{1,3}\\.|IV\\.)';
const quart = (q, y) =>
  P(
    `${y}-${pad(q * 3 - 2)}-01`,
    `${y}-${pad(q * 3)}-${lastDay(y, q * 3)}`,
    'quarter',
    `${q}. Quartal ${y}`
  );
const half = (h, y) =>
  h === 1
    ? P(`${y}-01-01`, `${y}-06-30`, 'half', `1. Halbjahr ${y}`)
    : P(`${y}-07-01`, `${y}-12-31`, 'half', `2. Halbjahr ${y}`);
export const YR = '((?:19[4-9]|20[0-5])\\d)';

export const SCALE = {
  tsd: 1e3,
  tausend: 1e3,
  't€': 1e3,
  teur: 1e3,
  mio: 1e6,
  million: 1e6,
  millionen: 1e6,
  mrd: 1e9,
  milliarde: 1e9,
  milliarden: 1e9,
  bio: 1e12,
  billion: 1e12,
  billionen: 1e12
};
const DIGIT = {
  ein: 1,
  eine: 1,
  zwei: 2,
  drei: 3,
  vier: 4,
  fünf: 5,
  sechs: 6,
  sech: 6,
  sieben: 7,
  sieb: 7,
  acht: 8,
  neun: 9
};
const SMALL = { null: 0, zehn: 10, elf: 11, zwölf: 12 };
const TENS = { zwanzig: 20, dreißig: 30, dreissig: 30, vierzig: 40, fünfzig: 50, sechzig: 60 };
Object.assign(TENS, { siebzig: 70, achtzig: 80, neunzig: 90 });
const DIGITS = 'eine?|zwei|drei|vier|fünf|sechs|sech|sieben|sieb|acht|neun';
const BELOW100 = `(?:(${DIGITS})und)?(${Object.keys(TENS).join('|')})|(${DIGITS})zehn|(${Object.keys(SMALL).join('|')})|(${DIGITS})`;
const NUMBER_WORD = new RegExp(`^(?:(${DIGITS})?hundert(?:und)?)?(?:${BELOW100})?$`);
/** The value of a German number word ("fünfundzwanzig", "zweitausenddreihundert"), or null. */
export function numberOfWord(word) {
  const w = word.toLowerCase();
  const half = /^(.*)einhalb$/.exec(w);
  if (w === 'anderthalb') return 1.5;
  if (half) {
    const whole = numberOfWord(half[1]);
    return whole === null ? null : whole + 0.5;
  }
  const at = w.indexOf('tausend');
  if (at >= 0) {
    const head = at === 0 ? 1 : numberOfWord(w.slice(0, at));
    const tail = w.slice(at + 7).replace(/^und/, '');
    const rest = tail ? numberOfWord(tail) : 0;
    return head === null || rest === null ? null : head * 1000 + rest;
  }
  const m = NUMBER_WORD.exec(w);
  if (!w || !m) return null;
  const hundreds = w.includes('hundert') ? (DIGIT[m[1]] || 1) * 100 : 0;
  const rest = m[3]
    ? TENS[m[3]] + (DIGIT[m[2]] || 0)
    : m[4]
      ? 10 + DIGIT[m[4]]
      : m[5]
        ? SMALL[m[5]]
        : DIGIT[m[6]] || 0;
  return hundreds + rest;
}
const APPROX =
  /(?:^|[\s(])(rund|etwa|ca\.|circa|ungefähr|annähernd|schätzungsweise|knapp|fast|nahezu|gut|über|mehr als|mindestens|bis zu|weniger als|unter|zirka)\s+(?:insgesamt\s+)?$/i;

// Patterns in order of priority; the first match on a stretch of text wins.
const RX = [
  ['skip', /https?:\/\/\S+|www\.\S+/g],
  [
    'drs',
    /(?:BT-|BR-)?(?:Bundestagsdrucksachen?|Bundesratsdrucksachen?|Drucksachen?|Drs\.)?\s*\b(1[0-9]|2[0-3])\/\s?(\d{2,5})(?:\s?\(neu\))?(?![\d/])/g
  ],
  ['drs', /\b(?:Bundesratsdrucksachen?|BR-Drs\.|BR-Drucksachen?)\s+(\d{1,4})\/(\d\d)\b(?!\d)/g],
  [
    'act',
    /(?:\((?:EU|EG|EWG|Euratom)(?:,\s?(?:EU|EG|Euratom))?\)|\b(?:EU|EG|EWG))\s*(?:Nr\.\s*)?\d+\/\d+|\b\d{2,4}\/\d+\/(?:EU|EG|EWG)\b/g
  ],
  [
    'period',
    /\b(\d{1,2})\.\s?(\d{1,2})\.(?:\s?((?:19|20)\d\d))?\s?(?:bis(?: zum)?|–|-)\s?(\d{1,2})\.\s?(\d{1,2})\.\s?((?:19|20)\d\d)\b/g,
    m =>
      +m[2] < 13 && +m[5] < 13
        ? P(
            `${m[3] || m[6]}-${pad(m[2])}-${pad(m[1])}`,
            `${m[6]}-${pad(m[5])}-${pad(m[4])}`,
            'range',
            m[0]
          )
        : null
  ],
  [
    'date',
    new RegExp(`\\b(\\d{1,2})\\.\\s?(${MONA})\\s?${YR}`, 'g'),
    m => {
      const mo = monNo(m[2]);
      const d = `${m[3]}-${pad(mo)}-${pad(m[1])}`;
      return P(d, d, 'day', `${+m[1]}. ${MON[mo - 1]} ${m[3]}`);
    }
  ],
  [
    'date',
    /\b(\d{1,2})\.\s?(\d{1,2})\.\s?((?:19|20)\d\d)\b/g,
    m => {
      if (+m[2] > 12 || +m[2] < 1) return null;
      const d = `${m[3]}-${pad(m[2])}-${pad(m[1])}`;
      return P(d, d, 'day', `${+m[1]}. ${MON[+m[2] - 1]} ${m[3]}`);
    }
  ],
  [
    'period',
    new RegExp(
      `\\b(${MONA})(?:\\s+${YR})?\\s+(?:bis|und|[–-])\\s+(?:zum\\s+|einschließlich\\s+)?(${MONA})\\s+${YR}`,
      'g'
    ),
    m => {
      const y2 = m[4],
        y1 = m[2] || y2,
        a = monNo(m[1]),
        b = monNo(m[3]);
      return P(`${y1}-${pad(a)}-01`, `${y2}-${pad(b)}-${lastDay(+y2, b)}`, 'range', m[0].trim());
    }
  ],
  [
    'period',
    new RegExp(
      `(?:\\b|(?<=\\s))${ORDRX}(?:\\s+(?:und|bis|bzw\\.|sowie)\\s+${ORDRX})?\\s*(Quartal\\w*|Halbjahr\\w*|Vierteljahr\\w*)(?:\\s*(?:des\\s+)?(?:Jahres\\s+|Jahr\\s+)?${YR})?`,
      'g'
    ),
    (m, y) => {
      const Y = m[4] || y();
      if (!Y) return null;
      const f = /^H/.test(m[3]) ? half : quart,
        o = x => ORD[x.replace('.', '')];
      const p = f(o(m[1]), +Y);
      if (!m[2]) return p;
      const q = f(o(m[2]), +Y);
      return / bis /.test(m[0]) ? P(p.a, q.b, 'range', m[0].trim()) : [p, q];
    }
  ],
  ['period', new RegExp(`\\b(IV|I{1,3})\\s?\\/\\s?${YR}`, 'g'), m => quart(ORD[m[1]], +m[2])],
  [
    'period',
    new RegExp(`\\b(?:Q([1-4])|H([12]))[\\s/]*${YR}`, 'g'),
    m => (m[1] ? quart(+m[1], +m[3]) : half(+m[2], +m[3]))
  ],
  [
    'period',
    new RegExp(`\\b(Ende|Anfang|Mitte|Jahresende|Jahresbeginn)\\s+(?:des Jahres\\s+)?${YR}`, 'g'),
    m => {
      const e = /nde/.test(m[1]),
        s = /nfang|beginn/.test(m[1]);
      return e
        ? P(`${m[2]}-12-31`, `${m[2]}-12-31`, 'day', m[0])
        : s
          ? P(`${m[2]}-01-01`, `${m[2]}-01-01`, 'day', m[0])
          : P(`${m[2]}-06-01`, `${m[2]}-07-31`, 'range', m[0]);
    }
  ],
  [
    'period',
    new RegExp(`\\b(${MONA})\\s+(?:des Jahres\\s+)?${YR}`, 'g'),
    m => {
      const mo = monNo(m[1]);
      return P(
        `${m[2]}-${pad(mo)}-01`,
        `${m[2]}-${pad(mo)}-${lastDay(+m[2], mo)}`,
        'month',
        `${MON[mo - 1]} ${m[2]}`
      );
    }
  ],
  ['daymon', new RegExp(`\\b\\d{1,2}\\.\\s?${MONA}(?!\\s*\\d)`, 'g')],
  [
    'period',
    new RegExp(
      `\\b${YR}\\s?(?:bis(?:\\s+(?:einschließlich|zum Jahr|Ende))?|[–-])\\s?${YR}\\b(?![\\d.,]*\\d)`,
      'g'
    ),
    m =>
      +m[2] > +m[1]
        ? P(`${m[1]}-01-01`, `${m[2]}-12-31`, 'range', `${m[1]} bis ${m[2]}`)
        : [yearP(m[1]), yearP(m[2])]
  ],
  [
    'period',
    new RegExp(`(?<=[Zz]wischen (?:den Jahren )?)${YR} und ${YR}\\b`, 'g'),
    m => P(`${m[1]}-01-01`, `${m[2]}-12-31`, 'range', `${m[1]} bis ${m[2]}`)
  ],
  [
    'period',
    new RegExp(`\\b${YR}\\/(\\d{4}|\\d{2})\\b(?!\\/)`, 'g'),
    m => {
      const y = m[2].length === 2 ? m[1].slice(0, 2) + m[2] : m[2];
      return +y === +m[1] + 1 ? P(`${m[1]}-07-01`, `${y}-06-30`, 'range', m[0]) : null;
    }
  ],
  [
    'period',
    new RegExp(
      `\\b[Ss]eit (?:dem )?(?:Beginn (?:des Jahres )?|Anfang |Jahr |Jahre |Ende )?${YR}\\b(?![.,]?\\d)`,
      'g'
    ),
    (m, y, end) =>
      P(`${m[1]}-01-01`, end && end > `${m[1]}-01-01` ? end : `${m[1]}-12-31`, 'since', m[0])
  ],
  [
    'period',
    new RegExp(
      `(?<![\\d.,/–-])${YR}(?![\\d/]|[.,]\\d|\\s?(?:Euro|EUR|€|%|Prozent|Mio|Mrd|Million|Milliard|Tsd|T€|TEUR))`,
      'gi'
    ),
    m => yearP(m[1])
  ],
  ['ref', /\b(?:Titeln?|Haushaltstiteln?|Tit\.)\s+(?:\d{4}\s?[-\/]?\s?)?\d{3}\s\d{2}\b/g],
  [
    'ref',
    /§§?\s?\d+\s?[a-z]?\b(?:(?:\s?(?:,|und|bis|oder|ff\.|f\.|i\. ?V\. ?m\.|Absatz|Absätze|Abs\.|Satz|Sätze|Nummern?|Nr\.|Buchstaben?|Unterabsatz|Halbsatz|Variante|Alt\.|§))*\s?(?:\d+[a-z]?\b(?!,\d|\.\d)|[a-z]\b))*/g
  ],
  [
    'ref',
    /\b(?:Artikeln?|Art\.|Absatz|Absätze|Abs\.|Satz|Nummern?|Nr\.|Ziffern?|Kapiteln?|Kap\.|Titeln?|Tit\.|Einzelpl(?:an|änen?)s?|Epl\.|Seiten?|S\.|Anlagen?|Tabellen?|Abbildung|Punkte?|Rn\.|Randnummer|Stufen?|Klasse|Modul|Phase|Teil|Referat|Abschnitt|Position|Anhang|Protokoll|Block|Kategorie|Drohnenklasse|BGBl\.|Plenarprotokoll|Haushaltstiteln?|Titelgruppe|Buch|Paragra(?:f|ph)en|SGB)\s+(?:Nr\.\s*)?\d+[a-z]?(?:(?:\s?(?:,|und|bis|oder|sowie|–|-|\/|Absatz|Abs\.|Satz|Nummer|Nr\.|Buchstabe|ff\.|f\.))+\s?\d+[a-z]?\b(?!,\d|\.\d))*/g
  ],
  [
    'ques',
    /\b(?:Teil|Einzel|Schriftliche[nr]?\s+|Mündliche[nr]?\s+)?[Ff]ragen?\s+(?:Nr\.\s*|Nummern?\s*)?\d+(?:\s?[a-z]\b)?(?:(?:\s?(?:,|und|bis|sowie|–|-|bzw\.))+\s?(?:\d+(?:\s?[a-z]\b)?|[a-z]\b))*/g
  ],
  ['time', /\b\d{1,2}(?:[:.]\d\d)?\s?Uhr\b/g],
  ['name', /\b(?:[ABCEGRSW]) \d{1,3}\b(?![.,]\d|\s?(?:Euro|Prozent|%))/g],
  [
    'name',
    /(?<![\p{L}\d-])\p{Lu}[\p{L}-]* \d{1,2}\.0(?![.,]?\d|\s?(?:Euro|EUR|€|%|Prozent|Mio|Mrd|Tsd|Million|Milliard))/gu
  ], // "ETCI 2.0", "Industrie 4.0"
  [
    'ordinal',
    /(?<=\b(?:[Dd]e[rnms]|[Dd]ie|[Dd]as|[Ii]m|[Aa]m|[Zz]um|[Zz]ur|[Bb]eim|[Vv]om|ihre[rn]?|jede[rsn]?|ab|ein(?:e[rnms]?)?|und|bis)\s)\d{1,3}\.(?=\s\p{L})/gu
  ],
  [
    'ordinal',
    /\b\d{1,3}\.(?=\s?(?:Legislatur|Wahlperiode|Sitzung|Lebensjahr|Auflage|Änderung|Tag|Förderaufruf|Kalenderwoche|Bundesversammlung))/g
  ]
];
const NUM =
  /(?<![\p{L}\d]|\d[.,/]|\p{L}-)([-–−](?=\d))?(\d{1,3}(?:\.\d{3})+(?:,\d+)?|[1-9]\d{0,2}(?: \d{3})+(?:,\d+)?(?! ?\d)|\d+(?:,\d+)?|\d+\.\d{1,2}(?!\d))(?![\d]|[.,]\d)/gu;
const NAMEN = /\p{L}[\p{L}-]*-?\d+(?:[.-]\d+)*(?!\p{L}*\d)|(?<![\d.,])\d+-?\p{L}[\p{L}-]*/gu;
const WORDN =
  /(?<![\p{L}-])((?:eine?|zwei|drei|vier|fünf|sech|sieb|acht|neun|zehn|elf|zwölf|zwanzig|null|hundert|tausend|anderthalb)\p{L}*)(?![\p{L}-])/giu;
// "ein" and "eine" are numbers only in front of a scale or a unit: "eine Million", "ein Prozent".
const SCALED = /^\s(?:Tausend|Million|Milliarde|Billion|Prozent|Euro)(?:en|n)?(?!\p{L})/u;
const YEARS = new RegExp(`(?<![\\d.,/])${YR}(?![\\d.,/]*\\d)`, 'g');

// "3Mio. Euro", "5Prozent": a scale or unit may follow without a blank.
const SCALES =
  'Tsd\\.?|Tausend|Mio\\.?|Millionen|Million|Mrd\\.?|Milliarden|Milliarde|Bio\\.?|Billionen|Billion|T€|TEUR|TEuro';
const SCALE_NEXT = new RegExp(`^(?:${SCALES}|EUR|Euro|Prozent|Prozentpunkte|Cent)(?!\\p{L})`, 'iu');
const SCALE_AFTER = new RegExp(`^\\s?(${SCALES})(?!\\p{L})`, 'iu');

/** A text as a pattern that matches exactly this text. */
export const literal = text => String(text).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** All numbers in a German text with their kind. endDate closes open periods ("seit 2019"). */
export function scan(text, endDate) {
  const t = norm(text).replace(/\n/g, ' '),
    used = new Uint8Array(t.length),
    out = [];
  const free = (a, b) => {
    for (let i = a; i < b; i++) if (used[i]) return false;
    return true;
  };
  const take = (a, b) => used.fill(1, a, b);
  let years = null;
  const lastYear = i => {
    years ??= [...t.matchAll(YEARS)].map(m => ({ at: m.index, y: m[1] }));
    // The nearest year before the place, or else the first one after it.
    let lo = 0;
    let hi = years.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (years[mid].at + 4 <= i) lo = mid + 1;
      else hi = mid;
    }
    return (years[lo - 1] ?? years[lo])?.y ?? null;
  };
  for (const [kind, rx, f] of RX)
    for (const m of t.matchAll(rx)) {
      let a = m.index,
        b = a + m[0].length;
      const lead = m[0].match(/^\s*/)[0].length;
      a += lead;
      if (!free(a, b)) continue;
      if (kind === 'drs') {
        if (+m[2] < 1) continue;
        take(a, b);
        out.push({ kind, a, b, raw: m[0].trim(), drs: `${m[1]}/${+m[2]}` });
        continue;
      }
      let p = null;
      if (f) {
        p = f(m, () => lastYear(a), endDate);
        if (!p) continue;
      }
      take(a, b);
      if (kind === 'skip') continue;
      if (p)
        for (const q of [].concat(p))
          out.push({ kind: 'period', a, b, raw: m[0].trim(), p: q, date: kind === 'date' });
      else out.push({ kind, a, b, raw: m[0].trim(), nums: (m[0].match(/\d+/g) || []).map(Number) });
    }
  for (const m of t.matchAll(NUM)) {
    let a = m.index,
      b = a + m[0].length;
    if (!free(a, b)) continue;
    const raw = m[2],
      before = t.slice(Math.max(0, a - 2), a),
      // "Saldo -100" is a minus, "Saldo –100" and "3 -5" may be a dash.
      neg = !!m[1] && !(m[1] === '–' ? /[\p{L}\d]\s?$/u : /[\p{L}\d]$|\d\s$/u).test(before);
    const isDec = /^\d+\.\d{1,2}$/.test(raw);
    let v = parseFloat(isDec ? raw : raw.replace(/[. ]/g, '').replace(',', '.'));
    const dec = isDec ? raw.split('.')[1].length : (raw.split(',')[1] || '').length;
    const rest = t.slice(b, b + 60);
    if (
      /^\p{L}/u.test(rest) &&
      !/^(?:EUR|Euro|km|kg|m²|MW|GW|kW|ha|t\b|TEUR)/.test(rest) &&
      !SCALE_NEXT.test(rest)
    )
      continue;
    out.push(fig(t, a, b, raw, v, dec, neg, rest));
    take(a, b);
  }
  for (const m of t.matchAll(NAMEN)) {
    const a = m.index,
      b = a + m[0].length;
    if (!free(a, b) || !/\d/.test(m[0])) continue;
    take(a, b);
    out.push({ kind: 'name', a, b, raw: m[0] });
  }
  for (const m of t.matchAll(WORDN)) {
    const a = m.index,
      b = a + m[0].length,
      w = m[1].toLowerCase(),
      after = t.slice(b, b + 60),
      value = numberOfWord(w);
    if (value === null || (value === 1 && !SCALED.test(after))) continue;
    if (!free(a, b) || (w === 'acht' && /^\s*(?:geben|zu)(?!\p{L})/u.test(after))) continue;
    if (w === 'null' && !/^\s+(?:(?!und|oder)\p{Ll}[\p{L}-]*\s+){0,2}\p{Lu}/u.test(after)) continue;
    const f = fig(t, a, b, m[0], value, 0, false, after);
    f.word = true;
    out.push(f);
    take(a, b);
  }
  return out.sort((x, y) => x.a - y.a);
}
function fig(t, a, b, raw, v, dec, neg, rest) {
  let m = rest.match(SCALE_AFTER),
    scale = 1,
    e = b,
    cls = null,
    label = '';
  if (m) {
    scale = SCALE[m[1].toLowerCase().replace('.', '').replace('teuro', 'teur')] || 1;
    e += m[0].length;
    if (/^T€|^TE/i.test(m[1])) {
      cls = 'money';
      label = 'Tsd. Euro';
    } else label = m[1];
  }
  const r2 = t.slice(e, e + 60);
  if (!cls) {
    let u;
    if ((u = r2.match(/^\s?(Euro|EUR|€|Cent|US-Dollar|USD|\$|Dollar)(?![\p{L}])/u))) {
      cls = /Euro|EUR|€/.test(u[1]) ? 'money' : 'cur:' + u[1].toLowerCase().replace('us-', '');
      label = (label + ' ' + u[1]).trim();
      e += u[0].length;
    } else if ((u = r2.match(/^\s?(Prozentpunkte?n?|Prozent|%-Punkte|%|v\. ?H\.)/))) {
      cls = /[Pp]unkt/.test(u[1]) ? 'pp' : 'percent';
      label = u[1];
      e += u[0].length;
    }
  }
  // "zwischen 3 und 5 Prozent", "3 bis 5 Mio. Euro": the first number shares unit and scale of the second
  if (!cls && scale === 1) {
    const r = rest.match(
      /^\s?(?:bis|und|bzw\.|oder|–|-)\s?[\d.,]+\s?((?:Tsd\.?|Mio\.?|Mrd\.?|Millionen|Milliarden)?\s?(?:Euro|EUR|€|Prozent|%)?)/i
    );
    if (r && r[1].trim()) {
      const s = r[1].match(/^(Tsd|Mio|Mrd|Millionen|Milliarden)/i);
      if (s) scale = SCALE[s[1].toLowerCase()];
      if (/Euro|EUR|€/i.test(r[1])) cls = 'money';
      if (/Prozent|%/i.test(r[1])) cls = 'percent';
      label = r[1].trim();
    }
  }
  let noun = '';
  if (!cls) {
    const n = t
      .slice(e, e + 90)
      .replace(/^\*+/, '')
      .match(/^\s(?:\(\w+\)\s)?((?:\p{Ll}[\p{L}-]*\s){0,3})(\p{Lu}[\p{L}/-]{2,})/u);
    if (
      n &&
      !/\b(?:und|oder|in|im|auf|der|die|das|von|bis|sowie|davon|für|mit|an|am|bei|aus|zum|zur|durch|nach|wurden|waren|sind|sowie)\s/.test(
        n[1]
      )
    )
      noun = n[2];
  }
  const ap = t.slice(Math.max(0, a - 26), a).match(APPROX);
  return {
    kind: 'figure',
    a,
    b: e,
    raw,
    value: (neg ? -1 : 1) * v * scale,
    mant: v,
    dec,
    scale,
    cls: cls || (noun ? 'count' : null),
    noun,
    unit: label || noun,
    approx: ap ? ap[1].toLowerCase() : null
  };
}

const ABB =
  /(?:\b(?:Nr|Abs|Art|Mio|Mrd|Tsd|Bio|bzw|Dr|Prof|vgl|Vgl|ca|S|z|B|u|a|o|g|d|h|i|V|m|e|ff|f|St|Drs|sog|ggf|inkl|einschl|Kap|Tit|Epl|usw|etc|evtl|Az|Hrsg|Bd|Jan|Feb|Apr|Aug|Sep|Sept|Okt|Nov|Dez|Str|gem|lfd|zzgl|abzgl|max|min|Buchst|k|A|n|v|H|LINKE|BGBl|max)|\b\d{1,3})\.$/;
/** German sentence boundaries: [start, end] pairs. */
export function sentences(t) {
  const o = [];
  let s = 0;
  for (const m of t.matchAll(/[.!?][“”"»)]?(?=\s+[„"(]?[\p{Lu}\d])/gu)) {
    const e = m.index + m[0].length,
      before = t.slice(Math.max(s, m.index - 12), m.index + 1),
      nx = t.slice(e).trimStart();
    if (
      m[0][0] === '.' &&
      ABB.test(before) &&
      !(
        /\d\.$/.test(before) &&
        /(?:Jahr|Jahre|seit|bis|und|Januar|Dezember|[\p{Ll},] )\s?(?:19|20)\d\d\.$/u.test(
          t.slice(Math.max(0, m.index - 20), m.index + 1)
        )
      )
    )
      continue;
    if (/^\d+\.?\s?(?:Euro|Prozent)/.test(nx) && /\d\.$/.test(before)) continue;
    o.push([s, e]);
    s = e;
  }
  if (t.slice(s).trim()) o.push([s, t.length]);
  return o;
}

// ───────────────────────────── which period belongs to which figure ─────────────────────────────
/** Adds .per = {list:[period…], how} to every figure of a running text. */
export function bind(text, items, sents, ctx = {}) {
  let carry = ctx.carry || null;
  const out = [];
  for (const [s, e] of sents) {
    const it = items.filter(x => x.a >= s && x.a < e),
      F = it.filter(x => x.kind === 'figure');
    let T = it.filter(x => x.kind === 'period');
    const par = [];
    let st = [];
    for (let i = s; i < e; i++) {
      if (text[i] === '(') st.push(i);
      else if (text[i] === ')' && st.length) par.push([st.pop(), i]);
    }
    while (st.length) par.push([st.pop(), e]);
    const inPar = x =>
      par.filter(([a, b]) => x.a > a && x.a < b).sort((p, q) => q[0] - p[0])[0] || null;
    for (const p of T) {
      p.par = inPar(p);
      const pre = text.slice(Math.max(s, p.a - 34), p.a);
      p.cmp =
        /(?:gegenüber|Vergleich zu[mr]?|verglichen mit|im Vergleich|Basisjahr|Vorjahr|vor dem)\s*(?:dem\s+)?(?:Jahre?s?\s+)?(?:\w+\s)?$/.test(
          pre
        );
      p.goal =
        /\bbis\s+(?:zum\s+|zu\s+|Ende\s+|spätestens\s+)?(?:Jahre?\s+|Ende\s+|Jahresende\s+)?$/.test(
          pre
        ) && !p.date;
      p.law =
        /(?:Gesetz\w*|Verordnung|Richtlinie|Fassung|Beschluss\w*|Bekanntmachung|Abkommen|BGBl\.|Antwort\w*|Schreiben|Anfrage)\b[^.]{0,30}vom\s*$/.test(
          text.slice(Math.max(s, p.a - 80), p.a)
        ) ||
        (p.date &&
          /\bvom\s$/.test(pre) &&
          !/(?:[Ss]tand|Stichtag)\w*\s+vom\s$/.test(pre) &&
          !/\bbis\b/.test(text.slice(p.b, p.b + 8)));
    }
    // "vom 1. Januar bis (zum) 30. Juni 2024"
    for (let i = 0; i + 1 < T.length; i++)
      if (
        T[i].date &&
        T[i + 1].date &&
        /^\s*(?:bis(?: zum| einschließlich)?|[–-])\s*$/.test(text.slice(T[i].b, T[i + 1].a))
      ) {
        T[i].p = P(T[i].p.a, T[i + 1].p.b, 'range', `${T[i].p.label} bis ${T[i + 1].p.label}`);
        T[i].b = T[i + 1].b;
        T[i].law = false;
        T.splice(i + 1, 1);
      }
    for (const x of it.filter(y => y.kind === 'daymon')) {
      const n = T.find(
        p => p.date && p.a > x.a && /^\s*(?:bis(?: zum)?|[–-])\s*$/.test(text.slice(x.b, p.a))
      );
      if (n) {
        const m = x.raw.match(new RegExp(`(\\d+)\\.\\s?(${MONA})`));
        n.p = P(
          `${n.p.a.slice(0, 4)}-${pad(monNo(m[2]))}-${pad(m[1])}`,
          n.p.b,
          'range',
          `${x.raw} bis ${n.p.label}`
        );
        n.a = x.a;
        n.law = false;
      }
    }
    const asOf = T.find(
      p =>
        p.date &&
        /\bStand (?:der|unserer|ihrer|einer) (?:\p{L}+ )?Antwort(?: der Bundesregierung)?(?: auf [^.;]{3,90})? vom\s$/u.test(
          text.slice(Math.max(s, p.a - 150), p.a)
        )
    );
    if (asOf) asOf.law = true;
    const usable = T.filter(p => !p.law && !p.cmp),
      pool = usable.length ? usable : T.filter(p => !p.law);
    const main = pool.filter(p => !p.par);
    const vj = [...text.slice(s, e).matchAll(/\b(?:im |des |zum |dem )?Vorjahr(?:es)?\b/g)].map(
      m => s + m.index
    );
    // runs of periods: "2019, 2020 und 2021"
    const runs = [];
    for (const p of main) {
      const r = runs.at(-1);
      if (
        r &&
        /^\s*(?:,|und|sowie|bzw\.|oder|\/|;)?\s*(?:und\s+|im\s+|in\s+)?(?:Jahre?\s+)?$/.test(
          text.slice(r.at(-1).b, p.a).replace(/^\)/, '')
        )
      )
        r.push(p);
      else runs.push([p]);
    }
    F.forEach((f, i) => {
      const fp = inPar(f);
      let per = null;
      if (fp) {
        const ins = T.filter(p => p.par && p.par[0] === fp[0] && !p.law);
        const pre = ins.filter(p => p.a < f.a).at(-1),
          post = ins.find(p => p.a > f.a);
        if (pre && !pre.cmp) per = { list: [pre.p], how: 'klammer' };
        else if (post && !post.cmp) per = { list: [post.p], how: 'klammer' };
        else if (vj.some(v => v > fp[0] && v < fp[1])) {
          const b = main.filter(p => p.a < f.a).at(-1) || (carry && { p: carry[0] });
          if (b && b.p.type === 'year')
            per = { list: [yearP(+b.p.a.slice(0, 4) - 1)], how: 'vorjahr' };
        }
      } else {
        const next = F[i + 1],
          af = T.find(
            p =>
              p.par &&
              p.par[0] >= f.b &&
              p.par[0] <= f.b + 34 &&
              (!next || p.par[0] < next.a) &&
              !p.law &&
              !F.some(g => g.a > p.par[0] && g.a < p.par[1])
          );
        if (af) per = { list: [af.p], how: 'klammer danach' };
      }
      if (!per) {
        const v = vj.find(
          x =>
            x > f.b &&
            x < f.b + 40 &&
            !F.some(g => g.a > f.b && g.a < x) &&
            !/gegenüber|Vergleich|als/.test(text.slice(f.b, x))
        );
        const bef = runs.filter(r => r[0].a < f.a).at(-1),
          aft = runs.find(r => r[0].a > f.a);
        if (v != null && !fp && bef && bef.at(-1).p.type === 'year')
          per = { list: [yearP(+bef.at(-1).p.a.slice(0, 4) - 1)], how: 'vorjahr' };
        else if (bef || aft) {
          const crowded = bef && F.some(g => g.a > bef.at(-1).b && g.a < f.a && !inPar(g)),
            adj =
              aft &&
              !F.some(g => g.a > f.a && g.a < aft[0].a && !inPar(g)) &&
              !/[,;:]/.test(text.slice(f.b, aft[0].a).replace(/\([^)]*\)/g, ''));
          const figFirst = aft && (!bef || (F[0].a < runs[0][0].a && adj));
          const r = figFirst || (crowded && adj) ? aft : bef || aft;
          if (r.length > 1) {
            const G = F.filter(
              g =>
                !inPar(g) &&
                (r === bef ? g.a > r.at(-1).a && (!aft || g.a < aft[0].a) : g.a < r[0].a)
            );
            const k = G.indexOf(f),
              c = G.filter(g => g.cls === f.cls);
            if (G.length === r.length && k >= 0) per = { list: [r[k].p], how: 'reihenfolge' };
            else if (c.length === r.length && c.includes(f) && f.cls)
              per = { list: [r[c.indexOf(f)].p], how: 'reihenfolge' };
            else per = { list: r.map(p => p.p), how: 'mehrdeutig' };
          } else per = { list: [r[0].p], how: 'satz', goal: r[0].goal };
        } else if (pool.length && !fp)
          per = { list: [pool.filter(p => p.a < f.a).at(-1)?.p || pool[0].p], how: 'satz' };
      }
      if (!per && carry) per = { list: carry, how: 'vorsatz' };
      f.per = per;
      f.asOf = asOf?.p || null;
      f.sent = [s, e];
      out.push(f);
    });
    const isStand = p =>
        /\b(?:Stand|Stichtag|Sachstand|Datenstand|per|zum)\b[^.]{0,24}$/.test(
          text.slice(Math.max(s, p.a - 40), p.a)
        ),
      mv = q =>
        q.filter(
          p =>
            p.p.type !== 'day' ||
            isStand(p) ||
            (F.length &&
              !/\b(?:am|vom|ab|seit|bis)\s+(?:zum\s+)?$/.test(
                text.slice(Math.max(s, p.a - 12), p.a)
              ))
        ); // the day something came into force says nothing about the next figures
    for (const p of main) if (p.p.type === 'day' && isStand(p) && ctx.stand) ctx.stand.p = p.p;
    if (
      /\b(?:Bisher|Bislang|Derzeit|Aktuell|Momentan|Gegenwärtig|Zurzeit|bisher|bislang|derzeit|aktuell|momentan|gegenwärtig|zurzeit)\b/.test(
        text.slice(s, e)
      ) &&
      ctx.date
    )
      for (const f of F)
        if (!f.per || f.per.how === 'vorsatz')
          f.per = { list: [ctx.stand?.p || ctx.day], how: 'stand' };
    if (mv(main).length) runs.splice(0, runs.length, ...runs.map(mv).filter(r => r.length));
    const c = mv(main).length ? mv(main) : main.length ? [] : mv(pool);
    if (c.length) carry = runs.length ? runs.at(-1).map(p => p.p) : [c.at(-1).p];
  }
  return { figures: out, carry };
}

// ───────────────────────────── places: Länder and frequent countries ─────────────────────────────
const LAND = {
  BW: 'Baden-Württemberg',
  BY: 'Bayern',
  BE: 'Berlin',
  BB: 'Brandenburg',
  HB: 'Bremen',
  HH: 'Hamburg',
  HE: 'Hessen',
  MV: 'Mecklenburg-Vorpommern',
  NI: 'Niedersachsen',
  NW: 'Nordrhein-Westfalen',
  RP: 'Rheinland-Pfalz',
  SL: 'Saarland',
  SN: 'Sachsen',
  ST: 'Sachsen-Anhalt',
  SH: 'Schleswig-Holstein',
  TH: 'Thüringen',
  NRW: 'Nordrhein-Westfalen',
  NS: 'Niedersachsen'
};
const STATES =
  'Afghanistan|Ägypten|Albanien|Algerien|Angola|Argentinien|Armenien|Aserbaidschan|Äthiopien|Australien|Bahrain|Bangladesch|Belarus|Belgien|Benin|Bosnien|Brasilien|Bulgarien|Burkina Faso|Chile|China|Dänemark|Dschibuti|Elfenbeinküste|Eritrea|Estland|Finnland|Frankreich|Gambia|Georgien|Ghana|Griechenland|Großbritannien|Guinea|Indien|Indonesien|Irak|Iran|Irland|Island|Israel|Italien|Japan|Jemen|Jordanien|Kamerun|Kanada|Kasachstan|Katar|Kenia|Kirgisistan|Kolumbien|Kosovo|Kroatien|Kuba|Kuwait|Lettland|Libanon|Libyen|Litauen|Luxemburg|Mali|Malta|Marokko|Mauretanien|Mexiko|Moldau|Montenegro|Mosambik|Myanmar|Namibia|Nepal|Niederlande|Nigeria|Niger|Nordmazedonien|Norwegen|Oman|Österreich|Pakistan|Palästina|Peru|Philippinen|Polen|Portugal|Ruanda|Rumänien|Russland|Russische Föderation|Sambia|Saudi-Arabien|Schweden|Schweiz|Senegal|Serbien|Sierra Leone|Singapur|Slowakei|Slowenien|Somalia|Spanien|Sri Lanka|Südafrika|Sudan|Südkorea|Südsudan|Syrien|Tadschikistan|Taiwan|Tansania|Thailand|Togo|Tschad|Tschechien|Tunesien|Türkei|Turkmenistan|Uganda|Ukraine|Ungarn|Usbekistan|Venezuela|USA|Vereinigte Staaten|Vereinigtes Königreich|Vereinigte Arabische Emirate|Vietnam|Zypern|Deutschland';
const PLACES = new RegExp(
  `(?<![\\p{L}-])(${[...new Set(Object.values(LAND))].sort((a, b) => b.length - a.length).join('|')}|${STATES})(?:s|n)?(?![\\p{L}])`,
  'gu'
);
export const placesIn = t => [...t.matchAll(PLACES)].map(m => ({ n: m[1], a: m.index }));
export const lab = s => {
  const t = String(s || '').trim();
  return LAND[t] || t;
};
export const wkey = s =>
  lab(s)
    .toLowerCase()
    .replace(/[*¹²³⁴⁵\d]+$/g, '')
    .replace(/[^\p{L}\d ]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
const STOP = new Set(
  'gesamt summe insgesamt davon jahr jahre anzahl der die das und in im von für mit zu nach land bundesland art name stand euro prozent anteil sonstige sonstiges andere wert zahl keine angabe ohne ja nein sowie bis'.split(
    ' '
  )
);
export const stem = w =>
  w
    .toLowerCase()
    .replace(/[^\p{L}]/gu, '')
    .replace(/(?:innen|en|er|es|em|e|n|s)$/u, '');
export const cwords = t =>
  [...norm(t).matchAll(/\p{L}[\p{L}-]{2,}/gu)]
    .map(m => stem(m[0]))
    .filter(
      w =>
        w.length > 2 &&
        !STOP.has(w) &&
        !/^(?:wurd|hab|sind|war|ist|hat|wird|werd|bund|bundesregierung|nicht|kein|kenntnis|einer?|dies\w*|auch|durch|sich|als|auf|bei|aus|den|dem|des|vor|rund|etwa|betrug|lag)$/.test(
          w
        )
    );
export const mentions = (text, label) => {
  const l = wkey(label);
  if (!l || l.length < 2 || STOP.has(l) || /^\d*$/.test(l)) return false;
  const t = ' ' + wkey2(text) + ' ';
  if (t.includes(' ' + l + ' ')) return true;
  return (
    l.length > 4 &&
    l.split(' ').length < 4 &&
    t.includes(' ' + l) &&
    !new RegExp(`\\S ${l}\\p{L}{4,}`, 'u').test(t)
  );
};
const wkey2 = s =>
  norm(s)
    .toLowerCase()
    .replace(/[^\p{L}\d ]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();

export const words = t =>
  norm(t)
    .replace(/(\p{L})-\s*\n\s*(?=\p{Ll})/gu, '$1')
    .toLowerCase()
    .match(/[\p{L}\d]+(?:[.,]\d+)*/gu) || [];
/** Words that change the meaning when a quote leaves them out. */
export const LIMIT =
  /^(?:kein\p{L}*|nicht|nichts|nie|niemals|weder|noch|ohne|nur|lediglich|ausschließlich|höchstens|mindestens|soll|sollen|sollte|sollten|könnte\p{L}*|kann|können|geplant\p{L}*|voraussichtlich\p{L}*|vorläufig\p{L}*|teilweise|teils|grundsätzlich\p{L}*|bisher|bislang|vereinzelt\p{L}*|möglicherweise|falls|sofern|wenn|soweit|außer|bis|un\p{L}{4,}|.*\d.*)$/u;
/** A quote that only leaves out a few harmless words: all its words in the same order in one place. Returns the source's words left out, or null. */
export const qText = q =>
  Array.isArray(q)
    ? q.map(qText).join(' ')
    : typeof q === 'string'
      ? q
      : [
          q?.text,
          ...(q?.text && q?.subs?.every(s => q.text.includes(s)) ? [] : q?.subs || [])
        ].join(' ');
export const PRINT = /\s(?:Druck|Satz|Gesamtherstellung): [^\n]*(?:GmbH|Druckerei)[\s\S]{0,700}$/;
