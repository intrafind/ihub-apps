// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Compares two earlier answers and finds the figures they give differently for the same period.
 *
 * @module services/parliamentaryAnswers/conflicts
 */
import {
  MON,
  P,
  cwords,
  key,
  lastDay,
  monNo,
  norm,
  pad,
  placesIn,
  same,
  scan,
  literal,
  stem,
  wkey
} from './figures.js';
import { hasQuote, readSource } from './sources.js';
import { NEG, eq, nearSeg, valueMatch } from './figureRules.js';

const PRELIM =
  /vorläufig|Hochrechnung|geschätzt|Schätzung|Prognose|Soll\b|Ansatz|noch nicht abschließend/;
/** Words that say a figure was not final, or counts what exists at the moment of asking. */
const OPEN =
  /\b(?:bisher\w*|bislang|bis jetzt|bis dato|vorläufig\w*|Hochrechnung\w*|geschätzt\w*|Schätzung\w*|Prognose\w*|voraussichtlich\w*|geplant\w*|Finanzplan\w*|Planung\w*|Soll|Ansatz|Nachmeldung\w*|noch nicht abschließend\w*|laufende[ns]? Jahr\w*|Regierungsentwurf\w*|inzwischen|mittlerweile|PMK|KPMD|Angriffsziel|gemeldete\w* Straftaten)\b/i;
const STOCK =
  /\b(?:derzeit\w*|aktuell\w*|gegenwärtig\w*|zurzeit|momentan|Stichtag\w*|(?:mit|zum|Daten|Sach)\s?[Ss]tand|Stand:?|noch offen\w*|anhängig\w*|(?:leben|lebten|aufhältig\w*|gespeichert\w*|Bestand\w*|Restant\w*|im Umlauf|vollstreckt\w*|Haftbefehl\w*))\b/;
const dayKeys = (t, d) =>
  scan(t, d)
    .filter(x => x.kind === 'period' && x.p.type === 'day')
    .map(x => x.p.a);
const share = (a, b) => {
  const x = new Set(a),
    y = new Set(b),
    c = [...x].filter(w => y.has(w)).length;
  return {
    c,
    jac: c / Math.max(1, new Set([...x, ...y]).size),
    min: c / Math.max(1, Math.min(x.size, y.size))
  };
};
export const overlaps = (p, q) => p.a <= q.b && q.a <= p.b;
const lkey = l => wkey(l).replace(/ /g, '');
const caps = t =>
  new Set([...norm(t).matchAll(/(?<![\p{L}\d-])\p{Lu}[\p{L}-]{3,}/gu)].map(m => stem(m[0])));
/** Differences between two answers: the same thing, the same period, both final, another value. Returns pairs of figures with a verdict. */
export function compareSources(A, B) {
  if (A.drs === B.drs || A.date === B.date) return [];
  const SA = readSource(A),
    SB = readSource(B),
    qa = `${A.q || ''}`,
    qb = `${B.q || ''}`;
  const qs = share(cwords(qa), cwords(qb)),
    sameQ =
      ((cwords(qa).length >= 8 || share(cwords(A.title), cwords(B.title)).jac >= 0.6) &&
        qs.jac >= 0.6) ||
      (qs.min >= 0.85 && qs.c >= 5);
  const only = (x, y) => [...x].filter(w => !y.has(w)),
    ta = caps(A.title),
    tb = caps(B.title),
    tShare = share(ta, tb),
    tDiff =
      (tShare.jac >= 0.5 && only(ta, tb).length > 0 && only(tb, ta).length > 0) ||
      (Math.abs(Date.parse(A.date) - Date.parse(B.date)) < 8 * 864e5 && only(ta, tb).length > 0); // "… des Bahnhofs Minden" / "… des Bahnhofs Gütersloh"
  // the same questions put for one town after the other: two inquiries a few weeks apart whose titles name different things
  const sister =
    Math.abs(Date.parse(A.date) - Date.parse(B.date)) < 60 * 864e5 &&
    only(ta, tb).length + only(tb, ta).length > 0;
  const qp = [
      placesIn(qa + ' ' + A.title).map(p => p.n),
      placesIn(qb + ' ' + B.title).map(p => p.n)
    ],
    placeDiff =
      qp[0].length && qp[1].length ? share(...qp).c === 0 : qp[0].length !== qp[1].length && !sameQ;
  const use = S =>
    S.figures.filter(
      f =>
        !f.word &&
        !(
          f.table &&
          ((f.line.match(/\p{L}{2,}/gu) || []).length > 9 ||
            /^\D{0,12}\d[\d.]*\s*[-–]\s*\d|^\s*\d{1,2}\)?\s+\p{Lu}\p{L}+\s(?:\p{L}+[\s,]+){3}/u.test(
              f.line
            ))
        ) &&
        !(
          f.sent &&
          (/Fragen \d+/.test(f.text.slice(...f.sent)) ||
            (f.value < 10 &&
              f.text
                .slice(...f.sent)
                .trim()
                .startsWith(f.raw)) ||
            (f.per?.list[0]?.type === 'year' &&
              /\b(?:HJ|QT)\b|Halbjahr|Quartal/.test(f.text.slice(...f.sent))))
        ) &&
        !(f.dense && f.per?.how === 'mehrdeutig') &&
        f.per?.list.length === 1 &&
        f.value !== 0 &&
        (f.table || (f.sent && (f.cls || f.value >= 10)))
    );
  // "seit dem 2. März 2017 …", "gegenüber dem Jahr 1999", "WZ 2008": the date is not the period that was counted
  const loose = f => {
    if (f.table) return false;
    const t = f.text.slice(...f.sent),
      y = f.per.list[0].a.slice(0, 4);
    return new RegExp(
      `(?:[Ss]eit|[Aa]b|gegenüber|Vergleich|verglichen|Startzeitpunkt|WZ|Klassifikation)(?:[^.,;]|\\d\\.){0,45}${y}|\\((?:[^)]*\\s)?(?!Jahr|Stand|Januar|Februar|März|April|Mai|Juni|Juli|August|Sept|Okt|Nov|Dez)\\p{Lu}\\p{L}*\\s${y}\\)`,
      'u'
    ).test(t);
  };
  const twice = S => {
    const m = new Map();
    for (const f of S.figures)
      if (f.table && f.per?.list.length === 1) {
        const k =
            lkey(f.row) +
            '|' +
            f.per.list[0].a +
            f.per.list[0].b +
            '|' +
            (f.per.how === 'spalte' ? '' : f.x),
          l = m.get(k) || new Set();
        l.add(f.table + '#' + f.line);
        m.set(k, l);
      }
    return f =>
      m.get(
        lkey(f.row) +
          '|' +
          f.per.list[0].a +
          f.per.list[0].b +
          '|' +
          (f.per.how === 'spalte' ? '' : f.x)
      )?.size > 1;
  };
  const lastOf = (S, f) =>
    !S.figures.some(
      g => g.table === f.table && g.per?.list.length === 1 && g.per.list[0].b > f.per.list[0].b
    ); // "vorläufig" in a table head means its last year
  const da = twice(SA),
    db = twice(SB),
    fb = use(SB).filter(f => !loose(f)),
    fa = use(SA).filter(f => !loose(f)),
    out = [];
  // two tables that agree in most cells are the same table; then every other cell counts
  const twin = new Map(),
    pos = (x, y) =>
      x.col && y.col
        ? lkey(x.col) === lkey(y.col)
        : (x.per.how === 'spalte' && y.per.how === 'spalte') ||
          (x.n === 1 && y.n === 1) ||
          (x.x >= 0 && x.x === y.x),
    pair = (x, y) => x.table + '|' + y.table;
  for (const x of fa)
    if (x.table)
      for (const y of fb)
        if (
          y.table &&
          lkey(x.row) === lkey(y.row) &&
          same(x.per.list[0], y.per.list[0]) &&
          pos(x, y)
        ) {
          const t = twin.get(pair(x, y)) || twin.set(pair(x, y), { e: 0, d: 0 }).get(pair(x, y));
          eq(x.value, y.value) ? t.e++ : t.d++;
        }
  // … and two lines that share three values under the same label are the same line, even when the table has grown by a column
  const lv = new Map(),
    vals = (S, f) => {
      const k = S.drs0 + f.table + '#' + f.line;
      if (!lv.has(k))
        lv.set(
          k,
          S.figures
            .filter(g => g.table === f.table && g.line === f.line && g.value >= 10)
            .map(g => g.value)
        );
      return lv.get(k);
    };
  SA.drs0 = 'a';
  SB.drs0 = 'b';
  const lineTwin = (x, y) => {
    if (
      !x.table ||
      !y.table ||
      lkey(x.row) !== lkey(y.row) ||
      x.per.how !== 'spalte' ||
      y.per.how !== 'spalte'
    )
      return false;
    const a = vals(SA, x),
      b = vals(SB, y),
      i = a.findIndex(v => v === x.value),
      off = b.findIndex(v => v === y.value) - i,
      o = a.filter((v, j) => b[j + off] !== undefined),
      n = a.filter((v, j) => b[j + off] !== undefined && eq(v, b[j + off])).length;
    return n >= 3 && n >= 0.6 * o.length;
  };
  const shifted = (x, y) =>
    x.n !== y.n &&
    !lineTwin(x, y) &&
    vals(SA, x).filter(v => vals(SB, y).some(z => eq(v, z))).length >= 3; // a column was put in
  const isTwin = (x, y) => {
    if (lineTwin(x, y)) return true;
    if (shifted(x, y)) return false;
    const t = twin.get(pair(x, y));
    return !!t && t.e >= 3 && t.e >= 0.6 * (t.e + t.d);
  };
  const known = (S, f, p) =>
    S.figures.some(
      g => eq(g.value, f.value) && g.per?.list.length && g.per.list.some(q => same(q, p))
    ); // the other answer repeats the old value for the same period
  const split3 = f =>
    new RegExp(`(?:^|\\s)\\d{1,3} ${literal(f.raw)}(?!\\S)`).test(f.line) &&
    /^\d{3}$/.test(f.raw) &&
    !/\d\.\d{3}/.test(f.line); // "1 380 1 401": the blank may stand inside a number
  const alike = (x, y) => {
    if (x.table) return isTwin(x, y);
    const a = x.text.slice(...x.sent),
      b = y.text.slice(...y.sent),
      nz = t => cwords(t.replace(/\d[\d.,]*/g, ' ')),
      w = share(nz(a), nz(b));
    return w.jac >= 0.9 && w.c >= 6;
  };
  for (const x of fa)
    for (const y of fb) {
      if (
        !x.table !== !y.table ||
        !!x.dense !== !!y.dense ||
        x.dense ||
        (x.cls || 'count') !== (y.cls || 'count') ||
        !same(x.per.list[0], y.per.list[0])
      )
        continue;
      let p = x.per.list[0],
        ok = false,
        cx,
        cy;
      const mo =
        x.table &&
        p.type === 'year' &&
        /^(?:Jan|Feb|Mär|Apr|Mai|Jun|Jul|Aug|Sep|Okt|Nov|Dez)\p{L}*\.?$/u.test(x.row)
          ? monNo(x.row)
          : 0;
      if (mo) {
        const Y = +p.a.slice(0, 4);
        p = P(
          `${Y}-${pad(mo)}-01`,
          `${Y}-${pad(mo)}-${lastDay(Y, mo)}`,
          'month',
          `${MON[mo - 1]} ${Y}`
        );
      }
      if (x.table) {
        if (lkey(x.row) !== lkey(y.row) || x.hints.scale !== y.hints.scale || x.scale !== y.scale)
          continue;
        const row = /^\d*$/.test(lkey(x.row)) ? 0 : 1;
        cx = cwords(x.head + ' ' + x.hints.text);
        cy = cwords(y.head + ' ' + y.hints.text);
        const h = share(cx, cy);
        if (!pos(x, y)) continue;
        const tw = isTwin(x, y);
        if (
          !tw &&
          (!lkey(x.row) ||
            shifted(x, y) ||
            split3(x) ||
            split3(y) ||
            da(x) ||
            db(y) ||
            (x.n !== y.n && x.per.how !== 'spalte'))
        )
          continue;
        ok =
          tw ||
          (sameQ
            ? h.min >= 0.5 || !cx.length || !cy.length || (x.n === 1 && y.n === 1)
            : row && h.jac >= 0.6 && h.c >= 3);
      } else {
        const segX = x.text.slice(...x.sent),
          segY = y.text.slice(...y.sent),
          bare = t => cwords(t.replace(/\d[\d.,]*/g, ' '));
        cx = bare(nearSeg(x, SA));
        cy = bare(nearSeg(y, SB));
        const h = share(cx, cy),
          w = share(bare(segX), bare(segY));
        const ix = SA.figures.filter(f => f.text === x.text && f.sent?.[0] === x.sent[0]),
          iy = SB.figures.filter(f => f.text === y.text && f.sent?.[0] === y.sent[0]);
        ok =
          (x.noun ? stem(x.noun) === stem(y.noun || '') : !y.noun) &&
          w.jac >= (sameQ ? 0.7 : 0.75) &&
          w.c >= 3 &&
          h.min >= 0.6 &&
          (ix.length !== iy.length || ix.indexOf(x) === iy.indexOf(y));
        const pl = [placesIn(segX), placesIn(segY)].map(l => l.map(z => z.n));
        if (pl[0].length + pl[1].length && !share(...pl).c) ok = false;
        if ((x.per.how === 'vorsatz' || y.per.how === 'vorsatz') && w.jac < 0.9) ok = false;
        const yr = (f, t) =>
            new Set(
              scan(t)
                .filter(z => z.kind === 'period')
                .flatMap(z => [z.p.a.slice(0, 4), z.p.b.slice(0, 4)])
            ),
          y1 = yr(x, segX),
          y2 = yr(y, segY);
        if ((only(y1, y2).length && only(y2, y1).length) || (y1.size !== y2.size && w.jac < 0.9))
          ok = false; // "Ende 2021 …" / "Ende 2022 …"
        const gx = [...caps(segX)],
          gy = caps(segY);
        if (
          ok &&
          w.jac < 0.95 &&
          gx.some(z => !gy.has(z)) &&
          [...gy].some(z => !gx.includes(z)) &&
          share(gx, gy).jac < 0.7
        )
          ok = false;
      }
      if (!ok || Math.max(x.value / y.value, y.value / x.value) > 5) continue;
      if (
        eq(x.value, y.value) ||
        valueMatch({ ...x, approx: 'rund' }, y.value) ||
        valueMatch({ ...y, approx: 'rund' }, x.value) ||
        (x.raw.length !== y.raw.length && Math.abs(x.value / y.value - 1) < 0.003)
      ) {
        out.push({ x, y, p, same: true });
        continue;
      }
      const tx = `${x.table ? x.hints.text + ' ' + x.line : x.text.slice(...x.sent)}`,
        ty = `${y.table ? y.hints.text + ' ' + y.line : y.text.slice(...y.sent)}`;
      let why = null;
      const stk = q =>
          /(?:[Ss]tand|Stichtag|\bzum|\bam)\b/.test(q)
            ? q.replace(/(?:[Ss]eit|[Vv]om|[Aa]b|bis)\b[^,;?]{0,60}/g, ' ')
            : '',
        dx = dayKeys(tx + ' ' + stk(qa), A.date).filter(d => d !== p.a),
        dy = dayKeys(ty + ' ' + stk(qb), B.date).filter(d => d !== p.a);
      if (known(SB, x, p) || known(SA, y, p))
        why = ['andere_abgrenzung', 'Eine der Antworten nennt beide Werte.'];
      else if (sister || ((tDiff || placeDiff) && !alike(x, y)))
        why = ['andere_abgrenzung', 'Die Anfragen betreffen verschiedene Orte oder Gegenstände.'];
      else if (p.b >= A.date || p.b >= B.date || p.type === 'since')
        why = ['neuer_stand', 'Der Zeitraum war bei einer der Antworten noch nicht abgeschlossen.'];
      else if (!x.table && (x.per.how === 'vorsatz' || y.per.how === 'vorsatz'))
        why = ['neuer_stand', 'Der Zeitraum der Zahlen steht nicht im selben Satz.'];
      else if (
        ((!x.table || lastOf(SA, x)) && OPEN.test(tx)) ||
        ((!y.table || lastOf(SB, y)) && OPEN.test(ty)) ||
        /Nachmeldung|bis jetzt|bisher/.test(qa + qb)
      )
        why = ['neuer_stand', 'Eine der beiden Zahlen war vorläufig oder geplant.'];
      else if (
        !(p.type === 'day' && !x.table && x.per.how !== 'frage' && y.per.how !== 'frage') &&
        (dx.length || dy.length) &&
        !(dx.length && dy.length && dx.some(d => dy.includes(d)))
      )
        why = ['neuer_stand', 'Beide Zahlen haben einen anderen Datenstand.'];
      else if (
        (p.type !== 'day' || (x.table && STOCK.test(qa + qb))) &&
        !dx.some(d => dy.includes(d)) &&
        STOCK.test(tx + ' ' + ty + ' ' + qa + ' ' + qb)
      )
        why = ['neuer_stand', 'Gezählt wurde der Bestand zum Zeitpunkt der jeweiligen Antwort.'];
      else if (
        x.table &&
        !isTwin(x, y) &&
        !x.cls &&
        Math.max(x.value, y.value) < 50 &&
        Math.abs(x.value - y.value) > 0.1 * Math.max(x.value, y.value)
      )
        why = [
          'neuer_stand',
          'Kleine Fallzahlen; einzelne Fälle können nachgemeldet oder anders zugeordnet worden sein.'
        ];
      out.push({ x, y, p, why, tw: x.table && isTwin(x, y) });
    }
  // counts that all grow from one answer to the next were reported late
  const up = out.filter(o => !o.same && !o.why && !o.x.cls);
  if (up.length >= 4 && up.every(o => o.y.value > o.x.value))
    for (const o of up)
      o.why = [
        'neuer_stand',
        'Alle abweichenden Zahlen sind in der späteren Antwort höher; wahrscheinlich Nachmeldungen.'
      ];
  // a whole table in which nothing agrees is another count, not a contradiction
  const T = out.filter(o => o.x.table && !o.tw),
    eqN = T.filter(o => o.same).length,
    df = T.filter(o => !o.same && !o.why);
  if ((df.length >= 4 && eqN < df.length) || (df.length === 3 && !eqN))
    for (const o of df)
      o.why = [
        'andere_abgrenzung',
        'Die ganze Tabelle weicht ab; wahrscheinlich wurde anders gezählt oder zu einem anderen Stichtag.'
      ];
  return out;
}
/** All contradictions between the sources of a draft, newest first; found by the program, not by the model. */
export function findConflicts(sources) {
  const out = [];
  for (let i = 0; i < sources.length; i++)
    for (let j = i + 1; j < sources.length; j++) {
      const [A, B] =
        sources[i].date <= sources[j].date ? [sources[i], sources[j]] : [sources[j], sources[i]];
      const l = compareSources(A, B).filter(o => !o.same && !o.why);
      if (!l.length) continue;
      const best = l.sort((p, q) => (p.p.b < q.p.b ? 1 : p.p.b > q.p.b ? -1 : 0));
      for (const o of best.slice(0, 40)) {
        const t = f => (f.table ? f.line : f.text.slice(...f.sent).trim()),
          v = f => `${f.raw}${f.scale !== 1 && !f.table ? ' ' + f.unit : ''}`;
        out.push({
          topic: o.x.table ? o.x.row : o.x.noun || '',
          kind: 'widerspruch',
          show: 'warnung',
          verified: true,
          auto: true,
          period: o.p.label,
          more: l.length - 1,
          a: {
            text: t(o.x),
            src: A.id,
            drs: A.drs,
            date: A.date,
            value: v(o.x),
            period: o.p.label
          },
          b: {
            text: t(o.y),
            src: B.id,
            drs: B.drs,
            date: B.date,
            value: v(o.y),
            period: o.p.label
          },
          reason: `Beide Antworten nennen für ${o.p.label} unterschiedliche Werte (${v(o.x)} und ${v(o.y)}).`,
          figs: [o.x, o.y]
        });
      }
    }
  return out;
}
export function checkConflict(c, byId) {
  const A = byId[c.a?.src],
    B = byId[c.b?.src],
    base = { ...c, show: null, verified: false };
  if (!A || !B || (A === B && c.a.text === c.b.text)) return { ...base, reason: 'Quelle fehlt' };
  if (!hasQuote(readSource(A), c.a.text) || !hasQuote(readSource(B), c.b.text))
    return { ...base, reason: 'Zitat nicht gefunden' };
  const pick = (s, x) => {
    const S = readSource(s),
      k = key(x.text),
      F = S.figures.filter(
        f =>
          k.includes(key(f.raw)) &&
          (f.table
            ? key(f.line).includes(k) || k.includes(key(f.line))
            : key(f.text.slice(...f.sent)).includes(k) || k.includes(key(f.text.slice(...f.sent))))
      );
    return F;
  };
  const fa = pick(A, c.a),
    fb = pick(B, c.b),
    note = (kind, why) => ({
      ...base,
      kind,
      show: 'hinweis',
      verified: true,
      why: c.why || why,
      reason: why
    });
  const ctx = (f, s) => (f.table ? `${f.row} ${f.col || ''} ${f.head}` : nearSeg(f, readSource(s)));
  let seenSame = false,
    seenOther = false;
  for (const x of fa)
    for (const y of fb) {
      if (x.word || y.word || (x.cls || 'count') !== (y.cls || 'count')) continue;
      if (x.per?.list.length !== 1 || y.per?.list.length !== 1) continue;
      const p = x.per.list[0],
        q = y.per.list[0];
      if (!same(p, q)) {
        seenOther = true;
        continue;
      }
      // two rows can only be compared cell by cell when the cells are certain: no blank inside a number, the same column
      if (x.table && y.table) {
        if (key(x.line).replace(/\*/g, '') === key(y.line).replace(/\*/g, '')) {
          seenSame = true;
          continue;
        }
        if (
          (x.n > 1 && /(?:^|\s)\d{1,3} \d{3}(?!\S)/.test(x.line + ' ' + y.line)) ||
          (/\d \d{3}$/.test(x.line.trim()) !== /\d \d{3}$/.test(y.line.trim()) && x.n !== y.n) ||
          (x.per.how !== 'spalte' && x.n !== y.n) ||
          (x.per.how !== 'spalte' && x.x !== y.x)
        )
          continue;
      } else if (!x.table && !y.table) {
        const ws = [x, y].map(
          f =>
            new Set(
              scan(f.text.slice(...f.sent))
                .filter(z => z.kind === 'figure')
                .map(z => z.value)
            )
        );
        if (ws[0].size > 2 && ws[0].has(y.value) && ws[1].has(x.value)) {
          seenSame = true;
          continue;
        }
      }
      const wx = cwords(ctx(x, A)),
        wy = cwords(ctx(y, B)),
        sx = new Set(wx),
        sy = new Set(wy),
        common = [...sx].filter(w => sy.has(w)).length,
        sim = common / Math.max(1, Math.min(sx.size, sy.size)),
        jac = common / Math.max(1, new Set([...sx, ...sy]).size);
      const px = placesIn(ctx(x, A)).map(z => z.n),
        py = placesIn(ctx(y, B)).map(z => z.n),
        samePlace = (!px.length && !py.length) || px.some(z => py.includes(z));
      if (
        eq(x.value, y.value) ||
        valueMatch({ ...x, approx: 'rund' }, y.value) ||
        valueMatch({ ...y, approx: 'rund' }, x.value)
      ) {
        if (sim > 0.5) seenSame = true;
        continue;
      }
      if (
        sim < 0.6 ||
        jac < 0.35 ||
        common < 2 ||
        !samePlace ||
        (x.noun && y.noun && stem(x.noun) !== stem(y.noun))
      )
        continue;
      const tx = c.a.text + ' ' + (x.table ? x.hints.text : x.text.slice(...x.sent)),
        ty = c.b.text + ' ' + (y.table ? y.hints.text : y.text.slice(...y.sent));
      const [older, newer] = A.date <= B.date ? [A, B] : [B, A],
        v = compareSources(older, newer).find(
          o =>
            !o.same &&
            o.why &&
            ((eq(o.x.value, x.value) && eq(o.y.value, y.value)) ||
              (eq(o.x.value, y.value) && eq(o.y.value, x.value)))
        );
      if (v) return note(...v.why);
      const stand = t => (t.match(/Stand:?\s*([^);]{4,30}\d{4})/) || [])[1],
        s1 = stand(tx),
        s2 = stand(ty);
      if (PRELIM.test(tx) !== PRELIM.test(ty))
        return note('neuer_stand', 'Eine der beiden Zahlen war vorläufig.');
      if (s1 && s2 && key(s1) !== key(s2))
        return note('neuer_stand', 'Beide Zahlen haben einen anderen Datenstand.');
      if (p.b > A.date || p.b > B.date)
        return note(
          'neuer_stand',
          'Der Zeitraum war bei einer der Antworten noch nicht abgeschlossen.'
        );
      return {
        ...base,
        kind: 'widerspruch',
        show: 'warnung',
        verified: true,
        period: p.label,
        a: { ...c.a, drs: A.drs, date: A.date, value: x.raw, period: p.label },
        b: { ...c.b, drs: B.drs, date: B.date, value: y.raw, period: q.label },
        reason: `Beide Antworten nennen für ${p.label} unterschiedliche Werte (${x.raw} und ${y.raw}).`
      };
    }
  if (seenSame) return { ...base, reason: 'gleicher Wert' };
  if (seenOther) return note('neuer_stand', 'Die Zahlen gelten für verschiedene Zeiträume.');
  if (!fa.filter(f => !f.word).length && !fb.filter(f => !f.word).length) {
    const wa = new Set(cwords(c.a.text)),
      wb = new Set(cwords(c.b.text)),
      com = [...wa].filter(w => wb.has(w)).length,
      sim = com / Math.max(1, Math.min(wa.size, wb.size)),
      days = Math.abs(Date.parse(A.date) - Date.parse(B.date)) / 864e5;
    if (
      c.kind === 'widerspruch' &&
      sim >= 0.6 &&
      com >= 4 &&
      NEG.test(c.a.text) !== NEG.test(c.b.text) &&
      days <= 366
    )
      return {
        ...base,
        show: 'warnung',
        verified: true,
        a: { ...c.a, drs: A.drs, date: A.date },
        b: { ...c.b, drs: B.drs, date: B.date },
        reason:
          'Eine Antwort bejaht, was die andere verneint; beide liegen höchstens ein Jahr auseinander.'
      };
    return note(
      c.kind === 'widerspruch' ? 'andere_abgrenzung' : c.kind || 'andere_abgrenzung',
      days > 366
        ? 'Zwischen den Antworten liegt mehr als ein Jahr.'
        : 'Ob sich die Aussagen widersprechen, lässt sich nicht sicher feststellen.'
    );
  }
  return note(
    'andere_abgrenzung',
    'Zeitraum oder Abgrenzung der Zahlen sind nicht nachweislich gleich.'
  );
}

// ───────────────────────────── where earlier answers took their figures from ─────────────────────────────
const ORIGIN = [
  /(?:Quelle|Datenquelle|Datenbasis):\s*([^\n.;]{4,110})/g,
  /((?:Arbeits|Geschäfts|Verfahrens|Fall|Zoll|Einsatz)statistik(?: de[rs] [A-ZÄÖÜ][\wÄÖÜäöüß-]+(?: [A-ZÄÖÜ][\wäöüß-]+){0,4})?)/g,
  /(Ausländerzentralregisters?(?: \(AZR\))?)/g,
  /(Polizeilichen? Kriminalstatistik(?: \(PKS\))?)/g,
  /(Statistik(?:en)? der Bundesagentur für Arbeit|Statistisches? Bundesamte?s?|Mikrozensus|Eurostat|Kriminalpolizeilichen? Meldedienste?s?(?: [^,.;]{0,50})?|Sozio-oekonomischen? Panels?(?: \(SOEP\))?|Bundeslagebild\w* [A-ZÄÖÜ][^,.;\n]{3,50}|Strafverfolgungsstatistik|Asylgeschäftsstatistik|Marktstammdatenregister|Zentrales? Fahrzeugregister|Förderkatalog|Lobbyregister|profi-Datenbank)/g
];
export function dataOrigin(text) {
  const t = norm(text),
    o = [];
  for (const r of ORIGIN)
    for (const m of t.matchAll(r)) {
      const x = m[1].replace(/\s+/g, ' ').trim();
      if (!o.some(y => y.includes(x) || x.includes(y))) o.push(x);
    }
  return o.slice(0, 5);
}
