// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Reads an earlier answer: its sentences and its tables, with the row, column and period of each figure.
 *
 * @module services/parliamentaryAnswers/sources
 */
import {
  LIMIT,
  P,
  PRINT,
  SCALE,
  YR,
  bind,
  cwords,
  deDate,
  key,
  lastDay,
  monNo,
  norm,
  pad,
  same,
  scan,
  sentences,
  spanOf,
  stem,
  words,
  yearP
} from './figures.js';

// ───────────────────────────── tables in the text with line breaks ─────────────────────────────
const CELL =
  '(?:[-–−+]?\\d[\\d.]*(?:,\\d+)?\\s?(?:%|€|Prozent|Euro|EUR|Mio\\.|Mrd\\.|Tsd\\.)?\\*{0,3}|[-–—]|k\\. ?A\\.|n\\. ?v\\.|n\\. ?b\\.|\\*{1,3}|\\.|/|x)';
// `(?=(…))\2` reads each cell only one way: a long row of numbers would else be tried in every split.
const TAIL = new RegExp(`(?:^|\\s)((?:(?=(${CELL}\\s+))\\2)*${CELL})\\s*$`);
const isYearTok = t => /^(?:19[5-9]|20[0-4])\d\*{0,2}$/.test(t);
const cellTokens = s => {
  const o = [];
  for (const m of s.matchAll(new RegExp(CELL, 'g'))) o.push(m[0].trim());
  return o;
};
const VERB =
  /\b(?:wurden?|sind|ist|war|waren|hat|haben|beträgt|betrug|werden|wird|liegt|lag|erfolgte?|beläuft|stehen|konnten?|dass|sowie|gemäß)\b/;
function splitRow(l) {
  const m = l.match(TAIL);
  if (!m) return null;
  const label = l.slice(0, l.length - m[0].length).trim(),
    cells = cellTokens(m[1]);
  if (
    !cells.some(c => /\d/.test(c)) ||
    label.split(/\s+/).length > 14 ||
    (label && VERB.test(label)) ||
    (/[.,;:]$/.test(label) && !/(?:\b\w{1,4}\.|:)$/.test(label))
  )
    return null;
  if (
    (/\([^)]*$/.test(label) && !/\)/.test(m[1])) ||
    (cells.length === 1 && /^\d+\.$/.test(cells[0]) && /^\p{Ll}/u.test(label))
  )
    return null; // running text: "… Stadt und Land (rund 1 224 Mio.", "auf den Einzelplan 12."
  if (
    /\b(?:im|in|bis|vom|am|zum|Jahr|Jahren|Drucksache|Bundestagsdrucksache|Frage|Fragen|§|Artikel|Absatz|Nr\.|Seite|S\.|und|auf|von|über)$/i.test(
      label
    )
  )
    return null;
  return { label, cells };
}
/** All ways to read "1 680 1 088" as numbers: [["1","680","1","088"], ["1 680","1 088"], …]; numbers never start with 0. */
function splitBlanks(cells) {
  let P = [[]];
  for (const c of cells) {
    const N = [];
    for (const p of P) {
      const l = p.at(-1);
      if (!/^0\d/.test(c)) N.push([...p, c]);
      if (l && /^[1-9]\d{0,2}(?: \d{3})*$/.test(l) && /^\d{3}(?:,\d+)?$/.test(c))
        N.push([...p.slice(0, -1), l + ' ' + c]);
    }
    P = N.slice(0, 256);
  }
  return P;
}
/** -> {figures:[…], prose:"text without the tables", tables} */
function readTables(raw, src) {
  const L = norm(raw)
      .split('\n')
      .map(l => l.trim()),
    used = new Uint8Array(L.length),
    figs = [];
  const rows = L.map(l => splitRow(l)),
    isHead = i =>
      rows[i] &&
      rows[i].cells.length > 0 &&
      rows[i].cells.every(isYearTok) &&
      (rows[i].cells.length > 1 || !rows[i].label);
  let tables = 0;
  for (let i = 0; i < L.length;) {
    if (!rows[i] || isHead(i)) {
      i++;
      continue;
    }
    // collect a region of rows; up to three label lines may lie between two rows
    let j = i,
      last = i,
      n = 0;
    const R = [];
    while (j < L.length && j - last <= 4) {
      if (rows[j]) {
        if (!isHead(j)) n++;
        R.push(j);
        last = j;
      } else if (/[.!?:]$/.test(L[j]) && L[j].length > 60) break;
      j++;
    }
    const multi = R.filter(k => rows[k].cells.length > 1).length;
    if (n < 2 || (n < 3 && !multi)) {
      i = last + 1;
      continue;
    }
    tables++;
    let h = i;
    while (
      h > 0 &&
      i - h < 26 &&
      !/[.!?]$/.test(L[h - 1]) &&
      !used[h - 1] &&
      L[h - 1].length < 130
    ) {
      h--;
      if (/:$/.test(L[h])) break;
    }
    const head = L.slice(h, i),
      cap = [src?.cap || '', L.slice(Math.max(0, h - 3), h).join(' '), ...head].join(' ');
    const hpText = head.map((l, k) => ({
      l,
      k,
      s: scan(l, src?.date).filter(x => x.kind === 'period')
    }));
    let hi = -1;
    for (let k = hpText.length - 1; k >= 0; k--)
      if (hpText[k].s.length) {
        hi = k;
        break;
      }
    let colP = [],
      after = '',
      before = '';
    if (hi >= 0) {
      let lo = hi;
      while (
        lo > 0 &&
        hpText[lo - 1].s.length &&
        !/[:.]$/.test(hpText[lo - 1].l) &&
        hpText[lo - 1].l.length < 60 &&
        hpText[lo].s.length < 2
      )
        lo--;
      for (let k = lo; k <= hi; k++) for (const x of hpText[k].s) colP.push(x.p);
      const ln = hpText[hi],
        z = ln.s.at(-1);
      after = (ln.l.slice(z.b) + ' ' + head.slice(hi + 1).join(' ')).trim();
      before = ln.l.slice(0, hpText[lo].s[0].a).trim();
      if (colP.length < 2 && (/:$|Tabelle/.test(ln.l) || ln.l.length > 60)) colP = []; // that is the caption
    }
    const capPer = scan(cap, src?.date)
      .filter(x => x.kind === 'period' && !/Drucksache/.test(x.raw))
      .map(x => x.p);
    const lastHead = [...head].reverse().find(l => l) || '',
      ht = lastHead.split(/\s+/);
    const hints = {
      euro: /\bEuro\b|EUR\b|€/.test(cap),
      pct: /%|Prozent|Anteil|Quote/.test(cap),
      scale: /\bMrd\.|Milliarden/.test(cap)
        ? 1e9
        : /\bMio\.|Millionen/.test(cap)
          ? 1e6
          : /\bTsd\.|Tausend|T€|TEUR|T Euro|1\.000 Euro/.test(cap)
            ? 1e3
            : 1,
      words: cwords(cap),
      text: cap
    };
    let secP = null,
      rowPers = [];
    const T = [],
      labels = new Set();
    for (let k = i; k <= last; k++) {
      used[k] = 1;
      if (!rows[k]) {
        const s = scan(L[k], src?.date).filter(x => x.kind === 'period');
        if (s.length === 1 && L[k].length < 30) secP = s[0].p;
        else if (s.length > 1) {
          colP = s.map(x => x.p);
          after = L[k].slice(s.at(-1).b);
          before = '';
        }
        continue;
      }
      if (isHead(k)) {
        const y = rows[k].cells.map(c => yearP(c.replace(/\*/g, '')));
        if (y.length > 1) {
          colP = y;
          after = '';
          before = rows[k].label;
        } else secP = y[0];
        continue;
      }
      let { label, cells } = rows[k];
      let rp = null;
      const ls = scan(label, src?.date).filter(x => x.kind === 'period');
      if (ls.length === 1) {
        rp = ls[0].p;
      } else if (!label && isYearTok(cells[0]) && cells.length > 1) {
        rp = yearP(cells[0].replace(/\*/g, ''));
        label = cells[0];
        cells = cells.slice(1);
      } else if (
        label &&
        isYearTok(cells[0]) &&
        cells.length > 1 &&
        !colP.length &&
        !isYearTok(cells[1])
      ) {
        rp = yearP(cells[0].replace(/\*/g, ''));
        cells = cells.slice(1);
      } else if (
        /^(?:Januar|Februar|März|April|Mai|Juni|Juli|August|September|Oktober|November|Dezember)$/.test(
          label
        ) &&
        capPer.length
      ) {
        const y = +capPer.at(-1).a.slice(0, 4),
          mo = monNo(label);
        if (colP.length < 2)
          rp = P(
            `${y}-${pad(mo)}-01`,
            `${y}-${pad(mo)}-${lastDay(y, mo)}`,
            'month',
            `${label} ${y}`
          );
      } else if (!label) {
        const q = [];
        for (
          let b = k - 1;
          b >= i - 1 && b >= 0 && q.length < 3 && !rows[b] && L[b] && !/[.:]$/.test(L[b]);
          b--
        )
          q.unshift(L[b]);
        label = q.join(' ').trim();
      }
      const tot = /^(?:Gesamt|Summe|Insgesamt|Total|Gesamtsumme|Gesamtergebnis)\b/i.test(label);
      if (rp) rowPers.push(rp);
      labels.add(label);
      T.push({ k, label, cells, rp, tot, sec: secP, colP, after, before });
    }
    if (!T.some(r => r.cells.some(c => /^\d{1,3}(?:\.\d{3})+/.test(c))))
      for (const r of T) {
        // "1 680 1 088": blanks inside the numbers
        const parts = splitBlanks(r.cells);
        if (parts.length < 2) continue;
        const k = r.rp ? 0 : r.colP.length,
          fit = k > 1 ? parts.filter(p => p.length === k) : [];
        if (fit.length === 1) {
          r.cells = fit[0];
          continue;
        }
        r.merged = [...new Set(parts.flat().filter(c => / /.test(c)))];
      }
    const allRow =
      rowPers.length > 1
        ? P(
            rowPers.reduce((m, p) => (p.a < m ? p.a : m), rowPers[0].a),
            rowPers.reduce((m, p) => (p.b > m ? p.b : m), rowPers[0].b),
            'range',
            'gesamter Zeitraum'
          )
        : null;
    const width = Math.max(...T.map(r => r.cells.length)),
      mapCols =
        (ht.length === width || ht.length === width + 1) && !ht.some(isYearTok)
          ? ht.slice(-width)
          : null;
    const multiH = head.filter(l => l && !/[:.]$/.test(l) && l.length < 60);
    for (const r of T)
      r.cells.forEach((c, x) => {
        const m = c.match(
          /^([-–−+]?)(\d[\d.]*(?: \d{3})*(?:,\d+)?)\s?(%|€|Prozent|Euro|EUR|Mio\.|Mrd\.|Tsd\.)?/
        );
        const zero = /^[-–—]$/.test(c);
        if (!m && !zero) return;
        const raw = zero ? '0' : m[2].replace(/\.$/, ''),
          v = zero
            ? 0
            : parseFloat(raw.replace(/[. ]/g, '').replace(',', '.')) *
              (/[-–−]/.test(m[1]) ? -1 : 1);
        const n = r.cells.length,
          C = r.colP,
          kP = C.length;
        let per = null;
        if (r.rp) per = { list: [r.rp], how: 'zeile' };
        else if (kP > 1) {
          if (n === kP) per = { list: [C[x]], how: 'spalte' };
          else if (n > kP && r.after && x < kP && !r.before.match(/Gesamt|Insgesamt|Summe/i))
            per = { list: [C[x]], how: 'spalte' };
          else if (n === kP + 1 && x === n - 1) per = { list: [spanOf(C)], how: 'spalte' };
          else if (n > kP && n % kP === 0 && !r.after)
            per = { list: [C[Math.floor(x / (n / kP))]], how: 'mehrdeutig', alt: C };
          else per = { list: C, how: 'mehrdeutig' };
          if (per.how === 'mehrdeutig') per.list = C;
        } else if (r.tot && allRow) per = { list: [allRow], how: 'summe' };
        else if (r.sec) per = { list: [r.sec], how: 'abschnitt' };
        else if (kP === 1 && (n === 1 || capPer.length < 2)) per = { list: C, how: 'kopf' };
        else if (capPer.length)
          per = {
            list: capPer.length > 1 ? capPer : [capPer[0]],
            how: capPer.length > 1 ? 'mehrdeutig' : 'titel'
          };
        const cu = m && m[3];
        const cs = cu && /^(?:Mio|Mrd|Tsd)/.test(cu) ? SCALE[cu.slice(0, 3).toLowerCase()] : 1;
        figs.push({
          kind: 'figure',
          table: tables,
          raw,
          value: v * cs,
          mant: v,
          dec: (raw.split(',')[1] || '').length,
          scale: cs,
          cls: cu ? (/%|Pro/.test(cu) ? 'percent' : /€|Euro|EUR/.test(cu) ? 'money' : null) : null,
          hints,
          row: r.label,
          tot: r.tot,
          col:
            mapCols && !r.merged
              ? n === width
                ? mapCols[x]
                : n === width - 1 && r.label && ht.length === width
                  ? mapCols[x + 1]
                  : null
              : null,
          x,
          n,
          per,
          rows: labels,
          cols: mapCols,
          head: multiH.join(' '),
          line: L[r.k]
        });
      });
    for (const r of T)
      for (const raw of r.merged || []) {
        const v = parseFloat(raw.replace(/ /g, '').replace(',', '.')),
          l = r.rp ? [r.rp] : r.colP.length ? r.colP : r.sec ? [r.sec] : capPer;
        figs.push({
          kind: 'figure',
          table: tables,
          raw,
          value: v,
          mant: v,
          dec: (raw.split(',')[1] || '').length,
          scale: 1,
          cls: null,
          hints,
          row: r.label,
          tot: r.tot,
          col: null,
          x: -1,
          n: 1,
          per: l.length ? { list: l, how: l.length > 1 ? 'mehrdeutig' : 'zeile' } : null,
          rows: labels,
          cols: null,
          head: multiH.join(' '),
          line: L[r.k]
        });
      }
    for (let k = h; k < i; k++) if (!/[:.]$/.test(L[k])) used[k] = 1;
    i = last + 1;
  }
  // running text: everything else, hyphenation undone
  let prose = '';
  for (let k = 0; k < L.length; k++) {
    if (used[k]) {
      if (prose && !prose.endsWith('\n')) prose += '\n';
      continue;
    }
    const l = L[k];
    if (!l) continue;
    if (/\p{L}-$/u.test(prose) && /^\p{Ll}/u.test(l) && !/^(?:und|oder|bzw|sowie)\b/.test(l))
      prose = prose.slice(0, -1) + l;
    else prose += (prose && !prose.endsWith('\n') ? ' ' : '') + l;
  }
  return { figures: figs, prose, tables };
}

/** Column or row year of a number in a table that lost its line breaks; several periods if that cannot be told. */
function flatTable(t, it, f) {
  const I = it.filter(x => x.kind === 'period' || x.kind === 'figure'),
    i = I.indexOf(f),
    adj = k => k > 0 && /^[\s*]*$/.test(t.slice(I[k - 1].b, I[k].a));
  let a = i,
    z = i;
  while (adj(a) && I[a - 1].kind === 'figure') a--;
  while (z + 1 < I.length && adj(z + 1) && I[z + 1].kind === 'figure') z++;
  if (adj(a) && I[a - 1].kind === 'period' && !(adj(a - 1) && I[a - 2].kind === 'period'))
    return { list: [I[a - 1].p], how: 'zeile' };
  const run = [];
  for (let k = a - 1; k >= 0 && k > a - 400; k--) {
    if (I[k].kind !== 'period') {
      if (run.length > 1) break;
      run.length = 0;
      continue;
    }
    if (run.length && !adj(k + 1)) {
      if (run.length > 1) break;
      run.length = 0;
    }
    run.unshift(I[k].p);
  }
  if (run.length > 1)
    return run.length === z - a + 1
      ? { list: [run[i - a]], how: 'spalte' }
      : { list: run, how: 'mehrdeutig' };
  const near = I.filter(x => x.kind === 'period' && x.a >= f.sent[0] && x.a < f.a).map(x => x.p);
  if (near.length && near.every(p => same(p, near[0]))) return { list: [near[0]], how: 'titel' };
  const ps = I.filter(x => x.kind === 'period' && x.a > f.a - 900 && x.a < f.a + 120).map(x => x.p),
    u = ps.filter((p, k) => ps.findIndex(q => same(p, q)) === k);
  return u.length ? { list: u, how: u.length > 1 ? 'mehrdeutig' : 'titel' } : null;
}

/** Unit of a number in such a table, only from the words right before its column years ("Quote in Prozent 2023 2024 Bund 4,1 4,3"). */
function flatUnit(t, it, f) {
  const I = it.filter(x => x.kind === 'period' || x.kind === 'figure');
  let k = I.indexOf(f);
  for (; k > 0; k--) {
    const gap = t
      .slice(I[k - 1].b, I[k].a)
      .replace(/[*)]/g, '')
      .trim();
    if (I[k - 1].kind === 'period') {
      if (gap.length > 40) return;
      break;
    }
    if (gap.length > 26 || gap.split(/\s+/).length > 3 || /[.:;]$/.test(gap)) return;
  } // a long text in between starts another part of the table
  k--;
  if (k < 1 || I[k - 1].kind !== 'period' || I[k].kind !== 'period') return;
  while (k > 0 && I[k - 1].kind === 'period' && /^[\s*]*$/.test(t.slice(I[k - 1].b, I[k].a))) k--;
  const cap = t
    .slice(Math.max(k > 0 ? I[k - 1].b : 0, I[k].a - 70), I[k].a)
    .split(/[.:;]\s(?=\p{Lu})/u)
    .at(-1);
  if (/Anzahl|Fälle|\bund\b/.test(cap)) return;
  const m = cap.match(/(?:\bin |\()(?:(Tsd|Mio|Mrd)\.? ?)?(Prozent|%|Euro|EUR|€)[)*\s]*$/);
  if (!m) return;
  f.capUnit = true;
  if (/Pro|%/.test(m[2])) {
    if (!m[1]) {
      f.cls = 'percent';
      f.unit = 'Prozent';
    }
  } else {
    f.cls = 'money';
    f.unit = `${m[1] ? m[1] + '. ' : ''}Euro`;
    if (m[1]) {
      f.scale = SCALE[m[1].toLowerCase()];
      f.value = f.mant * f.scale;
    }
  }
}

const cache = new WeakMap();
/** Everything the check needs to know about one source. */
export function readSource(src) {
  if (cache.has(src)) return cache.get(src);
  const hasRaw = !!(src.araw && src.araw.trim()),
    cut = t => String(t || '').replace(PRINT, ''),
    qItems = scan(src.q || '', src.date)
      .filter(x => x.kind === 'period')
      .map(x => x.p);
  const T = hasRaw
    ? readTables(cut(src.araw), { date: src.date })
    : { figures: [], prose: norm(cut(src.a)), tables: 0 };
  const figures = [...T.figures],
    items = [],
    stand = { p: null };
  let carry = null;
  const one = l => {
    const u = l.filter((p, i) => l.findIndex(x => same(x, p)) === i);
    return u.length === 1 ? u : null;
  };
  // the period may stand in the question alone, or, when the question names none, in the title of the inquiry
  const qHow = qItems.length === 1 ? 'frage' : 'anfrage',
    qPer = qItems.length
      ? one(qItems)
      : one(
          scan(src.title || '', src.date)
            .filter(x => x.kind === 'period' && x.p.b < src.date)
            .map(x => x.p)
        );
  for (const para of T.prose.split('\n')) {
    if (!para.trim()) continue;
    const it = scan(para, src.date),
      ss = sentences(para),
      r = bind(para, it, ss, {
        carry,
        stand,
        date: src.date,
        day: P(src.date, src.date, 'day', deDate(src.date))
      });
    carry = r.carry;
    for (const f of r.figures) {
      f.text = para;
      f.prose = true;
      // numbers side by side without words: a table without line breaks, the column is not known
      const l = para.slice(Math.max(0, f.a - 14), f.a),
        rr = para.slice(f.b, f.b + 14);
      if (
        (/(?:^|\s)\d[\d.]*(?:,\d+)?\*?\s$/.test(l) && !new RegExp(`${YR}\\s$`).test(l)) ||
        /^\s\d[\d.]*(?:,\d+)?(?:\s|$)/.test(rr)
      ) {
        f.dense = true;
        if (f.cls === 'count') {
          f.cls = null;
          f.noun = f.unit = '';
        } // the next word is the next row
        f.per = flatTable(para, it, f);
        if (!f.cls) flatUnit(para, it, f);
      }
      if (!f.per && qPer) f.per = { list: qPer, how: qHow };
      figures.push(f);
    }
    items.push(...it);
  }
  for (const f of figures) if (!f.per && qPer) f.per = { list: qPer, how: qHow };
  const all = [...items, ...scan(src.q || '', src.date), ...scan(src.title || '', src.date)];
  if (hasRaw) all.push(...scan(src.araw, src.date));
  const S = {
    figures,
    nouns: figures.filter(f => f.noun).map(f => ({ s: stem(f.noun), f })),
    text: src.araw || src.a || '',
    qkey: key(src.q || ''),
    hkey: key(
      [
        src.title,
        src.q,
        src.date && `Antwort vom ${deDate(src.date)}`,
        src.date,
        src.drs && `Bundestagsdrucksache ${src.drs}`
      ]
        .filter(Boolean)
        .join(' | ')
    ),
    key: key(src.araw || '') + '\u0001' + key(src.a || ''),
    periods: all.filter(x => x.kind === 'period').map(x => x.p),
    drs: new Set([src.drs, ...all.filter(x => x.kind === 'drs').map(x => x.drs)]),
    refs: new Set(
      all
        .filter(x => x.kind === 'ref' || x.kind === 'ordinal' || x.kind === 'act')
        .flatMap(x => x.nums)
    ),
    ques: new Set([
      src.n,
      ...(src.grp || []),
      ...all.filter(x => x.kind === 'ques').flatMap(x => x.nums)
    ]),
    names: key((src.a || '') + (src.araw || '') + (src.q || '') + (src.title || '')),
    days: new Set(items.filter(x => x.kind === 'daymon').map(x => key(x.raw)))
  };
  cache.set(src, S);
  return S;
}
export const hasQuote = (S, q) => {
  const k = key(q);
  if (k.length < 3) return false;
  if (S.key.includes(k)) return true;
  const parts = String(q)
    .split(/\s*(?:\[?…\]?|\[?\.\.\.\]?)\s*/)
    .map(key)
    .filter(Boolean);
  if (parts.length < 2 || !parts.some(x => x.length > 5)) return false;
  // Every part stands in one text of the source, in the order of the quote.
  return S.key.split('\u0001').some(text => {
    let from = 0;
    return parts.every(x => {
      const at = text.indexOf(x, from);
      from = at + x.length;
      return at >= 0;
    });
  });
};

export function nearQuote(S, q) {
  const Q = words(q),
    W = (S.words ||= words(S.text));
  if (Q.length < 7) return null;
  const max = Math.min(6, Math.max(2, Math.floor(Q.length * 0.2)));
  for (let i = 0; i < W.length; i++) {
    if (W[i] !== Q[0]) continue;
    const out = [];
    let k = i + 1,
      n = 1;
    while (n < Q.length && k < W.length) {
      if (W[k] === Q[n]) n++;
      else {
        if (out.length === max || LIMIT.test(W[k])) break;
        out.push(W[k]);
      }
      k++;
    }
    if (n === Q.length) return out;
  }
  return null;
}
