// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

// Splits an uploaded parliamentary inquiry into its questions. No DOM, no network, no imports.
//
//   splitInquiry(text) -> {
//     title, asker: ["AfD"|"Linke"|"Grüne"|"FDP"|"Union"|"SPD"|"BSW"],  // same labels as the search index
//     askerText,                      // the line(s) as printed ("der Abgeordneten … und der Fraktion der AfD")
//     qdrs, date (ISO|null), wp,      // the inquiry's own printed paper
//     intro,                          // introduction by the questioners, one flat paragraph
//     questions: [{n, text, subs:["a) …"], section|null, stem}],
//     warnings: ["…"] }               // German, for the clerk: skipped numbers, no numbering found …
//
// text  : full wording of the question INCLUDING its sub-questions, line breaks and hyphenation removed.
// stem  : the wording before the first sub-question (= text if there is none).
// Input : pasted text, `pdftotext` (with or without -layout) or pdf.js text with line breaks. A text without line breaks also works.

const MON =
  'Januar|Februar|März|Maerz|April|Mai|Juni|Juli|August|September|Oktober|November|Dezember';
const MONTHS = {
  januar: 1,
  februar: 2,
  märz: 3,
  maerz: 3,
  april: 4,
  mai: 5,
  juni: 6,
  juli: 7,
  august: 8,
  september: 9,
  oktober: 10,
  november: 11,
  dezember: 12
};
const QW = new RegExp(
  '^(?:[„"(]?)(?:(?:Aus|In|An|Für|Von|Zu|Mit|Auf|Nach|Durch|Über|Unter|Seit|Bis|Ab|Bei|Um|Gegen|Vor|Zwischen|Innerhalb|Im|Zum|Zur|Vom|Beim|Am) |Wie|Wieviele?|Welch\\w*|Was|Warum|Weshalb|Wieso|Weswegen|Wann|Wor?\\w*|Wer|Wem|Wen|Wessen|Wohin|Wof\\w+|Inwie\\w+|Hat|Haben|Hatte\\w*|Ist|Sind|War\\w*|Wurde\\w*|Wird|Werden|Plan\\w*|Kann|Können|Könnte\\w*|Gibt|Gab|Gelten|Gilt|Teil\\w*|Hält|Sieht|Sehen|Trifft|Treffen|Lieg\\w*|Lag\\w*|Beabsichtig\\w*|Befürwort\\w*|Unterstütz\\w*|Setz\\w*|Stimm\\w*|Strebt?|Soll\\w*|Muss|Müssen|Darf|Dürfen|Wenn|Falls|Sofern|Soweit|Bitte|Und|Oder|Zieht|Erwägt|Prüft|Führt|Verfügt|Besteh\\w*|Findet|Finden|Fand\\w*|Erhält|Erhalten|Erfolgt\\w*|Kennt|Steht|Stehen|Geht|Bewertet|Beurteilt|Betrachtet|Nutzt|Kommt|Kommen|Macht|Lässt|Wäre\\w*|Will|Existier\\w*|Angesichts|Vor|Nach)\\b',
  'u'
);
const BUL = /^(?:[–—•▪●-]|o)\s+\S/;
const FR = [
  ['AfD', /Fraktion(?: der)? AfD|\(AfD\)/],
  ['Linke', /DIE LINKE|Die Linke|Fraktion(?: der)? LINKE/],
  ['Grüne', /B[ÜU]NDNIS\s*90/i],
  ['FDP', /Fraktion(?: der)? FDP|\(FDP\)/],
  ['Union', /CDU\s*\/\s*CSU|Fraktion der CDU/],
  ['SPD', /Fraktion der SPD|\(SPD\)/],
  ['BSW', /\bBSW\b|Bündnis Sahra Wagenknecht/]
];

/** Joins lines; undoes hyphenation and broken web addresses. */
export function flat(lines) {
  let out = '',
    p = '';
  for (let l of lines) {
    l = l.trim();
    if (!l) continue;
    if (!p) out += l;
    else if (
      /\p{L}-$/u.test(p) &&
      /^\p{Ll}/u.test(l) &&
      !/^(?:und|oder|bzw|sowie|bis|noch|als|statt)\b/.test(l)
    )
      out = out.slice(0, -1) + l;
    else if (/\p{L}-$/u.test(p) && /^\p{Lu}/u.test(l))
      out += l; // Cloud-|Dienste
    else if (
      /(?:https?:\/\/|www\.)\S*$/.test(p.slice(-300)) &&
      !/^[(„]?\p{L}?\p{Ll}{0,14}(?:\s|$)/u.test(l) &&
      !/[)\].,;]$/.test(p)
    )
      out += l;
    else out += ' ' + l;
    p = l;
  }
  return out.replace(/[ \t]+/g, ' ').trim();
}

/** "V o r b e m e r k u n g   d e r" -> "Vorbemerkung der"; other text unchanged. */
function unspace(l) {
  const t = l.trim();
  if (!/^(?:\S ){4,}\S/.test(t)) return l;
  const letters = t.split(/ +/);
  if (letters.filter(x => x.length === 1).length < letters.length * 0.7) return l;
  return t
    .replace(/ {2,}/g, '\u0001')
    .replace(/ /g, '')
    .replace(/\u0001/g, ' ')
    .replace(/^Vorbemerkungder/, 'Vorbemerkung der ')
    .replace(/\s+/g, ' ');
}

export function cleanLines(raw) {
  let t = String(raw ?? '')
    .replace(/\r\n?/g, '\n')
    .replace(/[\u2028\u2029\f\v]/g, '\n')
    .replace(/[\u00ad\u200b\u200c\u200d\ufeff]/g, '')
    .replace(/[\u2000-\u200a\u00a0\u202f\t]/g, m => (m === '\t' ? '   ' : ' '))
    .normalize('NFC')
    .replace(/^\s*\[(?=Kleine|Große|Deutscher|\s*Drucksache)/, '');
  const h = t.slice(0, 6000);
  const m =
    h.match(/Deutscher Bundestag[\s\S]{0,140}?Drucksache\s+(\d{2}\/\d{1,5})/) ||
    t.match(/Deutscher Bundestag\s+Drucksache\s+(\d{2}\/\d{1,5})/) ||
    t.match(/Drucksache\s+(\d{2}\/\d{1,5})\s*[–-]\s*\d+\s*[–-]/) ||
    h.match(/^\s*Drucksache\s+(\d{2}\s?\/\s?\d{1,6})\s*$/m);
  const qdrs = m ? m[1].replace(/\s/g, '') : null;
  const d =
    t.match(/\d{1,2}\. Wahlperiode\s+(\d{1,2})\.\s?(\d{1,2})\.\s?(\d{4})/) ||
    t.slice(0, 15000).match(/^\s*(\d{2})\.\s?(\d{2})\.\s?(20\d\d)\s*$/m);
  let date = d ? `${d[3]}-${d[2].padStart(2, '0')}-${d[1].padStart(2, '0')}` : null;
  const w = t.match(/(?:^|\s)(\d{1,2})\. Wahlperiode/);
  // running heads in one line, also in the middle of a line (pdf.js joins them)
  const D = '\\d{2}\\s?\\/\\s?\\d{1,6}',
    dash = '\\s*[–—-]\\s*';
  t = t
    .replace(
      new RegExp(
        `Drucksache ${D}${dash}\\d+${dash}Deutscher Bundestag${dash}\\d+\\. Wahlperiode`,
        'g'
      ),
      '\n'
    )
    .replace(
      new RegExp(
        `Deutscher Bundestag${dash}\\d+\\. Wahlperiode${dash}\\d+${dash}(?:Drucksache ${D})?`,
        'g'
      ),
      '\n'
    )
    .replace(
      new RegExp(
        `Deutscher Bundestag +Drucksache ${D}\\s+\\d+\\. Wahlperiode +\\d\\d?\\. ?\\d\\d?\\. ?\\d{4}`,
        'g'
      ),
      '\n'
    )
    .replace(
      /Vorabfassung\s*[-–]\s*wird durch die (?:lektorierte|endgültige) (?:Version|Fassung) ersetzt\.?/g,
      '\n'
    );
  const L = [];
  for (let l of t.split('\n')) {
    l = unspace(l).replace(/\s+$/, () => (l.trim() ? ' ' : ''));
    const s = l.trim();
    if (
      /^(?:Deutscher Bundestag|Abgeordnetenhaus Berlin)(?:\s*[–-]\s*\d+\. Wahlperiode)?$/.test(s) ||
      /^[–—-]\s*\d+\s*[–—-]$/.test(s) ||
      /^\d+\. Wahlperiode(?:\s+\d\d?\.\s?\d\d?\.\s?\d{4})?$/.test(s) ||
      /^Deutscher Bundestag\s+Drucksache \d+\/\d+$/.test(s) ||
      (qdrs && s.replace(/\s/g, '') === 'Drucksache' + qdrs) ||
      (/^\d\d\.\s?\d\d\.\s?20\d\d$/.test(s) && L.length < 400) ||
      /^Drucksache \d+\/\d+\s*[–-]\s*\d+\s*[–-]$/.test(s) ||
      /^Seite \d+(?: von \d+)?$/.test(s) ||
      /^Vorabfassung$/.test(s)
    ) {
      L.push('\u0000');
      continue;
    }
    if (/^(?:Gesamtherstellung|Satz|Herstellung):/.test(s)) break;
    L.push(l);
  }
  return { L, qdrs, date, wp: w ? +w[1] : null };
}

const NUMRX = new RegExp(
  `^\\s*(?:Frage\\s+)?(\\d{1,3})(?:\\.|\\)|:)\\s*(?!\\s*(?:${MON}|Wahlperiode|Legislatur|Deutschen? Bundestag)\\b)(?=\\S|$)`,
  'u'
);

/** Best run of rising numbers: longest, few gaps, items that look like questions. */
function chain(L, from, to) {
  const c = [];
  for (let i = from; i < to; i++) {
    const m = L[i].match(NUMRX);
    if (!m) continue;
    const n = +m[1];
    if (!n) continue;
    let rest = L[i].slice(m[0].length).trim(),
      k = i;
    if (/^\d/.test(rest) && /\d\.$/.test(m[0].trim()) && L[i].trim().match(/^\d{1,3}\.\d/))
      continue; // 1.200 or 3.5
    while (!rest && k + 1 < to && k < i + 4) rest = L[++k].replace('\u0000', '').trim();
    if (
      !rest ||
      (/^\p{Ll}/u.test(rest) && !/^(?:bitte|wie|welche|was|wann|wer|[a-z]\))/.test(rest))
    )
      continue;
    c.push({ i, n, off: m[0].length, qw: QW.test(rest.replace(/^a\)\s*/, '')) });
  }
  for (let a = 0; a < c.length; a++) {
    // does it hold a "?" or an order before the next number?
    const end = Math.min(a + 1 < c.length ? c[a + 1].i : to, c[a].i + 45),
      s = L.slice(c[a].i, end).join(' ');
    c[a].v =
      1 +
      (c[a].qw ? 0.6 : 0) +
      (s.includes('?')
        ? 0.8
        : /\bbitte\b|auflisten|aufschlüssel|angeben|nennen|darstellen/i.test(s)
          ? 0.5
          : -0.4);
    c[a].s = c[a].v - (c[a].n === 1 ? 0 : 1.2 + 0.25 * Math.min(c[a].n, 12));
    c[a].p = -1;
    for (let b = a - 1; b >= 0; b--) {
      const g = c[a].n - c[b].n;
      if (g < 1 || g > 6) continue;
      const v = c[b].s + c[a].v - (g > 1 ? 0.9 * (g - 1) + (c[a].qw ? 0 : 1) : 0);
      if (v > c[a].s + 1e-9) {
        c[a].s = v;
        c[a].p = b;
      }
    }
  }
  let e = -1;
  for (let a = 0; a < c.length; a++) if (e < 0 || c[a].s >= c[e].s) e = a;
  const r = [];
  for (let a = e; a >= 0; a = c[a].p) r.unshift(c[a]);
  return { r, s: e < 0 ? 0 : c[e].s };
}

/** Sub-questions a), b) … and, below a lead-in ending in ":", bullet items. */
function subsOf(lines, text) {
  const at = [];
  let want = 'a';
  lines.forEach((l, i) => {
    const m = l.trim().match(/^\(?([a-z])(?:\)|\.)\s+\S/);
    if (m && m[1] === want) {
      at.push(i);
      want = String.fromCharCode(want.charCodeAt(0) + 1);
    }
  });
  if (at.length > 1)
    return {
      subs: at.map((a, k) => flat(lines.slice(a, at[k + 1] ?? lines.length))),
      stem: flat(lines.slice(0, at[0]))
    };
  const pos = [];
  want = 97; // same inside a flat text
  for (const m of text.matchAll(/(?:^|[\s(])([a-z])\)\s+(?=\S)/g))
    if (m[1].charCodeAt(0) === want) {
      pos.push(m.index + (/\s|\(/.test(m[0][0]) ? 1 : 0));
      want++;
    }
  if (pos.length > 1 && !/Buchstabe|Absatz \d+$/.test(text.slice(Math.max(0, pos[0] - 14), pos[0])))
    return {
      subs: pos.map((a, k) => text.slice(a, pos[k + 1] ?? text.length).trim()),
      stem: text.slice(0, pos[0]).trim()
    };
  const b = lines.map((l, i) => (BUL.test(l.trim()) ? i : -1)).filter(i => i > 0);
  if (b.length > 1 && /:$/.test(flat(lines.slice(0, b[0]))))
    return {
      subs: b.map((a, k) => flat(lines.slice(a, b[k + 1] ?? lines.length))),
      stem: flat(lines.slice(0, b[0]))
    };
  return { subs: [], stem: text };
}

const SIGN = new RegExp(
  `^\\s*(?:Berlin|Bonn|[A-ZÄÖÜ][a-zäöüß]+),? (?:den |am )?\\d{1,2}\\.\\s*(?:(?:${MON})|\\d{1,2}\\.)\\s*\\d{4}\\s*$`
);
const ASK =
  /(?:Wir|Ich) fragen? (?:daher |deshalb |hiermit |nun |vor diesem Hintergrund )?(?:die (?:Bundes|Landes|Staats)regierung|den Senat)|(?:fragen wir|frage ich) (?:die|den)\b/;

/** Lines after the end of a question that are the head of the next group. */
function cutHead(ls) {
  let last = -1;
  for (let i = 0; i < ls.length; i++) if (/[?.:;)!]["“”»]?\d{0,2}$/.test(ls[i].trim())) last = i;
  const rest = ls.slice(last + 1).filter(l => l.trim());
  if (last < 0 || !rest.length || rest.length > 3) return [ls, null];
  const h = flat(rest);
  if (
    !/^(?:[\p{Lu}\d„]|[IVX]+\.)/u.test(h) ||
    h.length > 220 ||
    /^\(/.test(h) ||
    /[,–-]$/.test(ls[last].trim())
  )
    return [ls, null];
  if (/\(bitte[^)]*$/i.test(flat(ls.slice(0, last + 1)))) return [ls, null]; // still inside the parenthesis
  const o = flat(ls.slice(0, last + 1));
  if ((o.match(/\(/g) || []).length > (o.match(/\)/g) || []).length) return [ls, null];
  if (/^(?:Wenn|Falls|Und|Oder|Bitte|Warum|Wie|Welche)\b/.test(h)) return [ls, null];
  if (!/[?]["“”»)]?|\)["“”]?\??$/.test(o.slice(-4)) && !/[.!]$/.test(o)) return [ls, null];
  return [ls.slice(0, last + 1), h];
}

function header(L, end) {
  const s = L.slice(0, Math.min(end, 80)).map(l => l.replace('\u0000', ''));
  let i = s.findIndex(l => /^\s*(?:Kleine|Große|Schriftliche) Anfrage\b/i.test(l));
  let a = i < 0 ? 0 : i + 1;
  while (a < s.length && !s[a].trim()) a++;
  let b = a,
    askerText = '',
    title = '';
  const isAsk = /^\s*(?:de[rsm]|von) (?:Abgeordneten?|Fraktion)|^\s*Abgeordnete[rn]?\b/;
  let e;
  if (isAsk.test(s[a] || '')) {
    // ends with the faction's name
    for (b = a; b < Math.min(a + 25, s.length); b++) {
      const t = flat(s.slice(a, b + 1)),
        nx = (s[b + 1] || '').trim();
      if (
        /(?:Fraktion(?:en)?(?: der| des)? (?:.* und )?(?:AfD|FDP|SPD|CDU\/CSU|BSW|LINKE\.?|DIE LINKE\.?|Die Linke\.?|BÜNDNIS\s*90\/\s*DIE GRÜNEN)|Gruppe (?:Die Linke|DIE LINKE\.?|BSW|der \S+)|\((?:fraktionslos|AfD|SPD|CDU|FDP|LINKE|GRÜNE|BSW)\))$/.test(
          t
        ) &&
        !/^(?:und |, |der Fraktion|sowie )/.test(nx)
      )
        break;
      if (
        /^(?:des Abgeordneten|der Abgeordneten) [^,]+$/.test(t) &&
        !nx &&
        t.length < 90 &&
        !/Fraktion/.test(s[b + 2] || '')
      )
        break;
    }
    if (b >= Math.min(a + 25, s.length)) {
      b = a;
      while (b + 1 < s.length && s[b + 1].trim()) b++;
    }
    askerText = flat(s.slice(a, b + 1));
    e = b + 1;
  } else e = a;
  const vb = s.findIndex(
    (l, k) => k >= e && (/^\s*Vorbemerkung/.test(l) || ASK.test(l) || NUMRX.test(l))
  );
  const lim = vb < 0 ? s.length : vb;
  while (e < lim && !s[e].trim()) e++;
  let t = e;
  // the title: up to a blank line; without blank lines up to the first line that stays clearly shorter than the text width
  const blank = s.slice(e, lim).findIndex(l => !l.trim()),
    hasBlank = blank > 0 && blank <= 6;
  if (hasBlank) t = e + blank;
  else {
    // score every possible last title line; a blank at the line end (DIP text) means the paragraph goes on
    const mixed = s.filter(l => / $/.test(l)).length,
      usesBlank = mixed > 3 && mixed < s.filter(l => l.trim()).length * 0.85;
    let best = -9;
    t = Math.min(lim, e + 1);
    for (let j = e; j < Math.min(lim, e + 7); j++) {
      const l = s[j].trim(),
        nx = (s[j + 1] || '').trim(),
        all = s.slice(e, j + 1).join(' ');
      let v = -0.35 * (j - e);
      if (j + 1 >= lim) v += 2;
      if (
        /(?:[,–-]| (?:und|oder|der|die|das|des|dem|den|im|in|zu|zur|zum|von|vom|für|mit|bei|beim|an|am|auf|aus|durch|über|unter|nach|seit|als|sowie|bzw\.|ein|eine\w*|\w*(?:sche|sches|schen|ischer|liche|lichen|licher)))$/.test(
          l
        )
      )
        v -= 3;
      if (/^\p{Ll}/u.test(nx)) v -= 3;
      if (
        (all.match(/\(/g) || []).length > (all.match(/\)/g) || []).length ||
        (all.match(/„/g) || []).length > (all.match(/[“”]/g) || []).length
      )
        v -= 3;
      if (/^\(/.test(nx)) v -= 3;
      if (usesBlank && s[j].endsWith(' ')) v -= 1.2;
      else if (usesBlank) v += 0.8;
      if (l.length < 58) v += 1.2;
      else if (l.length < 66) v += 0.4;
      if (nx.length > 72) v += 0.6;
      if (l.length > 76) v -= 1;
      if (
        /^(?:Die|Der|Das|Den|Im|In|Am|Seit|Laut|Nach|Mit|Bei|Mehr|Ein|Eine|Zum|Zur|Es|Auf|Vor|Als|Für|Aus|Zu|Trotz|Wie|Bereits|An|Gemäß|Medien\w*|Unter|Durch|Viele|Derzeit|Immer|Am|Um|„)(?:\b|(?<=„))/.test(
          nx
        )
      )
        v += 1;
      if (/[.] \p{Lu}\p{Ll}{2,}/u.test(all.replace(/\b(?:Dr|Nr|Abs|Art|St|z|B)\. /g, ''))) v -= 3;
      if (v > best) {
        best = v;
        t = j + 1;
      }
    }
  }
  if (e < lim) title = flat(s.slice(e, t));
  return { title: title.replace(/(?<=[a-zäöüß.“])\d{1,2}$/, ''), askerText, body: e < lim ? t : e };
}

export function splitInquiry(raw) {
  const warnings = [];
  let { L, qdrs, date, wp } = cleanLines(raw);
  const real = L.filter(l => l.trim() && l !== '\u0000');
  // pasted without line breaks: put the numbered items on lines of their own
  if (
    (real.length && real.reduce((a, l) => a + l.length, 0) / real.length > 400) ||
    (real.length < 4 && real.join(' ').length > 300)
  ) {
    const o = [];
    for (const l of L)
      o.push(
        ...l
          .replace(/ +(?=(?:Frage )?\d{1,3}[.)] {1,3}(?:a\) )?[„(]?\p{Lu}\p{Ll}*[ ,])/gu, '\n')
          .replace(new RegExp(` (?=(?:Berlin|Bonn), den \\d)`, 'g'), '\n')
          .split('\n')
      );
    L = o;
  }
  L = L.filter(l => l !== '\u0000');
  let end = L.length;
  for (let i = L.length - 1; i > 0; i--)
    if (SIGN.test(L[i])) {
      end = i;
      break;
    }
  const asks = [];
  for (let i = 0; i < end; i++) if (ASK.test(L[i] + ' ' + (L[i + 1] || ''))) asks.push(i);
  // the marker that is followed by the best run of numbers
  let best = chain(L, 0, end);
  if (asks.length) {
    const c = asks.map(a => chain(L, a, end));
    const k = c.reduce((b, x, i) => (x.s > c[b].s + 1.5 ? i : b), 0);
    if (c[k].r.length && c[k].s >= best.s * 0.5) {
      best = c[k];
    }
  }
  let st = best.r;
  if (st.length === 1 && st[0].n !== 1) st = [];
  const H = header(L, st.length ? st[0].i : end);
  let questions = [],
    introEnd;
  if (st.length) {
    introEnd = st[0].i;
    if (asks.length) {
      const a = asks.filter(x => x <= introEnd).pop();
      if (a != null && introEnd - a < 12) introEnd = a;
    }
    let section = null;
    const pre = L.slice(asks.filter(x => x <= st[0].i).pop() + 1 || st[0].i, st[0].i).filter(l =>
      l.trim()
    );
    if (
      asks.length &&
      pre.length &&
      pre.length < 4 &&
      flat(pre).length < 160 &&
      !/[:.]$/.test(flat(pre))
    )
      section = flat(pre);
    st.forEach((c, k) => {
      let ls = L.slice(c.i, st[k + 1]?.i ?? end);
      ls[0] = ls[0].slice(c.off);
      if (k === st.length - 1) {
        const x = ls.findIndex(
          (l, j) => j > 0 && /^(?:Begründung|B e g r ü n d u n g|Anlagen?\b)\s*$/.test(l.trim())
        );
        if (x > 0) ls = ls.slice(0, x);
        ls = dropSign(ls);
      }
      let head = null;
      if (k < st.length - 1) [ls, head] = cutHead(ls);
      const text = flat(ls),
        s = subsOf(ls, text);
      questions.push({ n: c.n, text, subs: s.subs, section, stem: s.stem });
      if (head) section = head.replace(/^[„"]|[“"]$/g, '');
    });
    for (let k = 1; k < st.length; k++)
      if (st[k].n !== st[k - 1].n + 1)
        warnings.push(
          `Nach Frage ${st[k - 1].n} folgt Frage ${st[k].n}: Bitte prüfen, ob dazwischen etwas fehlt.`
        );
    if (st[0].n !== 1) warnings.push(`Die erste gefundene Frage hat die Nummer ${st[0].n}.`);
  } else {
    // one question without a number, or a plain list of questions
    const a = asks.length ? asks[0] : -1;
    let ls = dropSign(
      L.slice(
        a >= 0
          ? a
          : H.askerText || (H.body < end && /Anfrage/.test(L.slice(0, 5).join(' ')))
            ? H.body
            : 0,
        end
      )
    );
    if (a >= 0) {
      let x = flat(ls).replace(/^[\s\S]*?(?:regierung|Senat)\s*:?\s*/, '');
      ls = [x];
      introEnd = a;
    } else introEnd = null;
    const t = flat(ls);
    const parts = t.match(/[^?]+\?(?:\s*\([^)]*\)\.?)?/g) || [];
    if (introEnd == null) {
      // introduction = the sentences before the first one that asks
      const sen = (t.match(/[\s\S]+?(?:[.?!:](?=\s+[„"(]?\p{Lu})|$)/gu) || [t]).map(x => x.trim());
      const q0 = sen.findIndex(x => /\?/.test(x) || /^(?:Bitte|Ich bitte)/.test(x));
      const k = q0 < 0 ? 0 : q0;
      questions = t ? [{ n: 1, text: sen.slice(k).join(' '), subs: [], section: null }] : [];
      const intro = sen.slice(0, k).join(' ');
      const s = questions[0] && subsOf([questions[0].text], questions[0].text);
      if (s) Object.assign(questions[0], s);
      if (!t) warnings.push('Es wurde keine Frage gefunden.');
      else
        warnings.push(
          parts.length > 1
            ? 'Keine nummerierten Fragen gefunden. Der Text wird als eine Frage behandelt.'
            : 'Als einzelne Frage übernommen.'
        );
      return {
        title:
          H.askerText || k
            ? H.title && !t.startsWith(H.title) && !questions[0]?.text.includes(H.title)
              ? H.title
              : ''
            : '',
        asker: askers(H.askerText, L),
        askerText: H.askerText,
        qdrs,
        date,
        wp,
        intro,
        questions,
        warnings
      };
    }
    if (t) {
      const s = subsOf(ls, t);
      questions = [{ n: 1, text: t, subs: s.subs, section: null, stem: s.stem }];
      warnings.push('Als einzelne Frage übernommen.');
    }
  }
  let il = L.slice(Math.min(H.body, introEnd), introEnd).filter(
    l => !/^\s*Vorbemerkung de[rs] Fragestelle\S*(?: und Fragesteller)?\s*$/.test(l)
  );
  let intro = flat(il).replace(
    /^Vorbemerkung de[rs] Fragesteller(?:innen und Fragesteller|in|s)?\s*/,
    ''
  );
  if (!questions.length) warnings.push('Es wurde keine Frage gefunden.');
  if (!date) {
    const s = L.slice(end, end + 1)
      .join('')
      .match(new RegExp(`(\\d{1,2})\\.\\s*(${MON})\\s*(\\d{4})`));
    if (s)
      date = `${s[3]}-${String(MONTHS[s[2].toLowerCase()]).padStart(2, '0')}-${s[1].padStart(2, '0')}`;
  }
  return {
    title: H.title,
    asker: askers(H.askerText, L),
    askerText: H.askerText,
    qdrs,
    date,
    wp,
    intro,
    questions,
    warnings
  };
}
function askers(t, L) {
  const x = t || L.slice(0, 25).join(' ');
  return FR.filter(([, r]) => r.test(x)).map(([n]) => n);
}
function dropSign(ls) {
  const o = [...ls];
  const x = o.findIndex(l => SIGN.test(l));
  if (x > 0) o.length = x;
  while (
    o.length > 1 &&
    (!o.at(-1).trim() ||
      /(?:und Fraktion|und Gruppe|^\s*Dr\. [A-ZÄÖÜ][^?]*Fraktion)\s*$/.test(o.at(-1)))
  )
    o.pop();
  return o;
}
