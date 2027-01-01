// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Holds one sentence of a draft against its sources: each figure, date and quote must stand there, for the same period, unit, row and column.
 *
 * @module services/parliamentaryAnswers/figureRules
 */
import {
  P,
  bind,
  cwords,
  deDate,
  inside,
  key,
  lab,
  mentions,
  norm,
  numberOfWord,
  placesIn,
  qText,
  same,
  scan,
  sentences,
  spanOf,
  literal,
  stem,
  wkey,
  yearP
} from './figures.js';
import { hasQuote, readSource } from './sources.js';

// ───────────────────────────── what the question asks for ─────────────────────────────
const WP = {
  16: ['2005-10-18', '2009-10-27'],
  17: ['2009-10-27', '2013-10-22'],
  18: ['2013-10-22', '2017-10-24'],
  19: ['2017-10-24', '2021-10-26'],
  20: ['2021-10-26', '2025-03-25'],
  21: ['2025-03-25', null]
};
const NW = {
  ein: 1,
  zwei: 2,
  drei: 3,
  vier: 4,
  fünf: 5,
  sechs: 6,
  sieben: 7,
  acht: 8,
  neun: 9,
  zehn: 10,
  fünfzehn: 15,
  zwanzig: 20
};
/** -> {periods:[…], current:boolean, quantity:boolean, label} */
export function askedPeriod(question, today) {
  const t = norm(qText(question)).replace(/\([^)]*(?:Bundestagsdrucksache|https?:)[^)]*\)/g, ' '),
    y = +today.slice(0, 4);
  const out = [];
  const its = scan(t, today);
  const sents = sentences(t);
  bind(t, its, sents);
  its
    .filter(x => x.kind === 'period')
    .forEach(x => {
      const pre = t.slice(Math.max(0, x.a - 60), x.a);
      if (
        x.law ||
        /(?:\bvom|Bericht\w*|Gesetz\w*|Antwort|Haushaltsplan\w*|Plenarprotokoll)\s(?:vom\s)?$/.test(
          pre
        )
      )
        return;
      let p = x.p;
      if (
        (x.date && /\bseit (?:dem )?$/.test(pre)) ||
        (/\bseit (?:dem )?$/.test(pre) && p.type !== 'since')
      )
        p = P(p.a, today, 'since', 'seit ' + p.label);
      else if (p.type === 'year' && /\bab (?:dem Jahr )?$/.test(pre))
        p = P(p.a, today, 'since', 'ab ' + p.label);
      out.push(p);
    });
  let m;
  if (
    (m = t.match(
      /(?:in den |der |während der )(?:letzten|vergangenen|zurückliegenden) (\d+|\p{L}+) (Jahren?|Monaten?|Kalenderjahren|Haushaltsjahren)/u
    ))
  ) {
    const n = +m[1] || NW[m[1].toLowerCase()];
    if (n) {
      const mon = /Monat/.test(m[2]);
      const d = new Date(
        Date.UTC(mon ? y : y - n, +today.slice(5, 7) - 1 - (mon ? n : 0), +today.slice(8))
      );
      out.push(P(mon ? d.toISOString().slice(0, 10) : `${y - n}-01-01`, today, 'since', m[0]));
    }
  }
  if (/\b(?:im )?(?:laufenden|aktuellen|diesem) (?:Kalender|Haushalts)?[Jj]ahr/.test(t))
    out.push(P(`${y}-01-01`, today, 'since', `laufendes Jahr ${y}`));
  if (
    /\b(?:im )?(?:vergangenen|letzten|vorigen|zurückliegenden) (?:Kalender|Haushalts)?[Jj]ahr\b/.test(
      t
    )
  )
    out.push(yearP(y - 1));
  for (const w of t.matchAll(/(\d{2})\. (?:Legislaturperiode|Wahlperiode)/g))
    if (WP[w[1]]) out.push(P(WP[w[1]][0], WP[w[1]][1] || today, 'since', w[0]));
  if (
    /(?:dieser|laufenden|aktuellen|gegenwärtigen) (?:Legislatur|Wahl)periode|seit Beginn der (?:Legislatur|Wahl)periode|seit (?:dem )?Amtsantritt der (?:aktuellen |jetzigen )?Bundesregierung/.test(
      t
    )
  ) {
    const w = Object.values(WP)
      .filter(([a]) => a <= today)
      .at(-1);
    out.push(P(w[0], today, 'since', 'laufende Wahlperiode'));
  }
  if (
    /seit (?:Beginn |dem Beginn )?(?:dem |ihrem |der |ihrer |seiner )?(?:Amts(?:zeit|antritt|übernahme)|Regierungswechsel)/.test(
      t
    ) &&
    !out.some(p => p.type === 'since')
  ) {
    const g = [['2013-12-17'], ['2018-03-14'], ['2021-12-08'], ['2025-05-06']]
      .filter(([a]) => a <= today)
      .at(-1);
    out.push(P(g[0], today, 'since', 'seit Amtsantritt der Bundesregierung am ' + deDate(g[0])));
  }
  const current =
    /\b(?:zuletzt|aktuell\w*|derzeit\w*|gegenwärtig\w*|momentan\w*|zurzeit|zur Zeit|heute|heutigen|zum jetzigen|jetzt|bislang|bisher)\b/.test(
      t
    );
  const quantity =
    /\b(?:wie viele?|wieviele?|wie hoch|wie groß|in welche[rm] (?:Höhe|Umfang)|welche (?:Summe|Kosten|Zahl|Anzahl|Ausgaben|Mittel)|anzahl|höhe|aufschlüssel\w*|wie oft|wie häufig|prozentual\w*|wie (?:hat|haben) sich\b[^?]*(?:entwickelt|verändert))\b/i.test(
      t
    );
  return {
    periods: out,
    current,
    quantity,
    label: [...new Set(out.map(p => p.label))].join(', ') || (current ? 'aktueller Stand' : '')
  };
}
export const fits = (p, A, today) =>
  A.periods.some(x => inside(p, x)) ||
  (A.current && p.b >= new Date(Date.parse(today) - 92 * 864e5).toISOString().slice(0, 10)) ||
  (!A.periods.length && !A.current);

// ───────────────────────────── one figure of the draft against one source ─────────────────────────────
export const eq = (a, b) => Math.abs(a - b) <= 1e-9 * Math.max(1, Math.abs(a), Math.abs(b));
function stepOf(f) {
  if (f.dec) return f.scale * 10 ** -f.dec;
  const s = String(Math.abs(Math.round(f.mant))),
    z = s.length > 1 ? s.length - s.replace(/0+$/, '').length : 0;
  return f.scale * 10 ** z;
}
/** 'exact' | 'rounded' | 'bound' | null */
export function valueMatch(f, v) {
  if (eq(f.value, v)) return 'exact';
  if (f.word && f.mant < 13) return null;
  const st = stepOf(f),
    r = Math.round(v / st + 1e-9) * st;
  if (
    st > 1e-9 &&
    eq(r, f.value) &&
    Math.abs(v) >= st &&
    Math.abs(v - f.value) <= 0.06 * Math.abs(v)
  )
    return 'rounded';
  const a = f.approx || '';
  const rel = Math.abs(f.value - v) / Math.max(1e-9, Math.abs(v));
  if (/knapp|fast|nahezu|weniger als|unter|bis zu/.test(a) && f.value > v && rel < 0.06)
    return 'bound';
  if (/^gut|über|mehr als|mindestens/.test(a) && f.value < v && rel < 0.1) return 'bound';
  return null;
}
export const pr = (code, level, msg, token) => ({ code, level, msg, ...(token ? { token } : {}) });
export const perText = l => (l && l.length ? l.map(p => p.label).join(' / ') : 'ohne Zeitangabe');

function candidates(f, S) {
  const o = [];
  for (const c of S.figures) {
    let v = c.value,
      sc = 1,
      viaScale = true;
    if (c.table && c.scale === 1 && f.scale !== 1) {
      if (c.hints.scale === f.scale && Math.abs(c.mant) < 1e5) sc = f.scale;
      else viaScale = false;
    } else if (
      c.table &&
      c.scale === 1 &&
      c.hints.scale !== 1 &&
      f.scale === 1 &&
      f.cls === 'money' &&
      !valueMatch(f, v)
    )
      sc = c.hints.scale;
    let how = valueMatch(f, v * sc);
    if (!how && !viaScale && eq(f.mant, c.mant)) {
      o.push({ c, how: 'exact', scaleBad: true });
      continue;
    }
    if (!how && !c.table && eq(f.mant, c.mant) && f.scale !== c.scale) {
      o.push({ c, how: 'exact', scaleBad: true });
      continue;
    }
    if (how)
      o.push({
        c,
        how,
        scaleBad:
          c.table &&
          c.scale === 1 &&
          c.hints.scale !== 1 &&
          f.scale === 1 &&
          sc === 1 &&
          f.cls === 'money' &&
          c.hints.euro
      });
  }
  return o;
}
function judge(f, k, S, src, env) {
  const { c, how, scaleBad } = k,
    out = [],
    tok = f.show;
  const uf = f.cls,
    uc = c.cls;
  // unit
  const odd = scaleBad && c.table && c.hints.scale >= 1e6 && Math.abs(c.mant) >= 1e5; // "in Mio. €" above figures that are plainly full euros
  if (odd)
    out.push(
      pr(
        'unit_unclear',
        'warn',
        `Die Tabelle nennt als Einheit ${tableUnit(c)}, der Wert ${c.raw} passt dazu nicht; bitte Einheit klären.`,
        tok
      )
    );
  const bad =
    (scaleBad && !odd) ||
    (uf === 'money' && (c.table ? !c.hints.euro && uc !== 'money' : uc !== 'money')) ||
    (uf === 'percent' && (c.table ? !c.hints.pct && uc !== 'percent' : uc !== 'percent')) ||
    (uf === 'pp' && uc !== 'pp' && !(c.table && /punkt/i.test(c.hints.text))) ||
    (/^cur/.test(uf || '') && uf !== uc && !c.table) ||
    (uf === 'count' && ['money', 'percent', 'pp'].includes(uc)) ||
    (uf == null && ['percent', 'pp'].includes(uc) && !c.table && !c.capUnit);
  if (bad)
    out.push(
      pr(
        'unit_mismatch',
        'error',
        `Die Einheit von ${tok} stimmt nicht mit der Quelle überein (dort: ${c.raw} ${c.unit || (c.table ? tableUnit(c) : 'ohne Einheit')}).`,
        tok
      )
    );
  else if (uf == null && (uc === 'money' || (c.capUnit && c.cls)))
    out.push(
      pr(
        'unit_unclear',
        'warn',
        `Bei ${tok} fehlt die Einheit; in der Quelle steht ${c.raw} ${c.unit || 'Euro'}.`,
        tok
      )
    );
  else if (uf === 'count' && c.table && c.hints.euro && !c.hints.words.includes(stem(f.noun)))
    out.push(
      pr(
        'unit_unclear',
        'warn',
        `Die Tabelle enthält Euro-Beträge; bitte prüfen, ob ${tok} eine Anzahl ist.`,
        tok
      )
    );
  if (uf === 'count' && c.prose && c.noun && !bad) {
    const nf = stem(f.noun),
      nc = stem(c.noun);
    if (nf !== nc && !nf.includes(nc) && !nc.includes(nf)) {
      const seg = c.text.slice(c.sent[0], c.sent[1]);
      if (
        S.nouns.some(
          x =>
            x.s === nf &&
            x.f !== c &&
            x.f.sent &&
            x.f.sent[0] === c.sent[0] &&
            !eq(x.f.value, c.value)
        ) &&
        !new RegExp(`${literal(c.raw)}[^.,;]{0,60}${literal(f.noun.slice(0, 5))}`).test(seg)
      )
        out.push(
          pr(
            'unit_mismatch',
            'error',
            `In der Quelle steht ${c.raw} ${c.noun}, nicht ${f.noun}.`,
            tok
          )
        );
    }
  }
  // rounding
  if (how === 'rounded' && !f.approx)
    out.push(
      pr(
        'rounded_unmarked',
        'error',
        `${tok} ist gerundet (Quelle: ${c.raw} ${c.unit || ''}) und nicht mit „rund“ gekennzeichnet.`.replace(
          ' )',
          ')'
        ),
        tok
      )
    );
  else if (
    how === 'rounded' &&
    /knapp|fast|nahezu|weniger|unter/.test(f.approx) &&
    f.value < c.value
  )
    out.push(
      pr(
        'rounded_wrong',
        'error',
        `„${f.approx} ${tok}“ passt nicht: Die Quelle nennt ${c.raw}.`,
        tok
      )
    );
  else if (how === 'rounded' && /^gut|über|mehr als|mindestens/.test(f.approx) && f.value > c.value)
    out.push(
      pr(
        'rounded_wrong',
        'error',
        `„${f.approx} ${tok}“ passt nicht: Die Quelle nennt ${c.raw}.`,
        tok
      )
    );
  else if (how === 'exact' && !f.approx && c.approx && !f.word)
    out.push(
      pr(
        'approx_dropped',
        'warn',
        `Die Quelle schreibt „${c.approx} ${c.raw}“; das Wort „${c.approx}“ fehlt.`,
        tok
      )
    );
  // period
  const sp = (c.per?.list || []).filter((p, i, A) => A.findIndex(x => same(x, p)) === i),
    fp = asOfFits(f, sp, c, src.date) ? [f.asOf] : f.per?.list || [];
  const DUR =
    /^(?:Jahr|Monat|Tag|Woche|Stunde|Minute|Lebensjahr|Kilometer|Meter|Hektar|Grad|Uhr|km|Stundenkilometer|Seite|Prozentsatz)/.test(
      f.noun || ''
    ) ||
    (f.word && f.mant < 13);
  if (sp.length) {
    if (fp.length) {
      const all =
        sp.length > 1 &&
        ((fp.length === sp.length && fp.every(x => sp.some(y => same(x, y)))) ||
          (fp.length === 1 && same(fp[0], spanOf([...sp].sort((x, y) => (x.a < y.a ? -1 : 1))))));
      const m = all ? { r: 0 } : fp.map(x => rel(x, sp, c)).sort((a, b) => a.r - b.r)[0];
      if (m.r >= 3)
        out.push(
          pr(
            m.r === 3 ? 'part_year' : 'wrong_year',
            'error',
            m.r === 3
              ? `${tok} gilt laut Quelle nur für ${perText(sp)}, nicht für ${perText(fp)}.`
              : `${tok} gehört in der Quelle zu ${perText(sp)}, nicht zu ${perText(fp)}.`,
            tok
          )
        );
      else if (sp.length > 1 && !all)
        out.push(
          pr(
            'period_unclear',
            DUR ? 'warn' : 'error',
            `Die Quelle nennt an dieser Stelle mehrere Zeiträume (${perText(sp)}); dass ${tok} zu ${perText(fp)} gehört, ist nicht sicher.`,
            tok
          )
        );
      else if (m.r === 2)
        out.push(
          pr('reporting_date', 'warn', `${tok} ist in der Quelle ein Wert zum ${perText(sp)}.`, tok)
        );
    } else if (!DUR || sp.length === 1) {
      const ok =
        sp.length === 1 &&
        env.asked.periods.some(x => same(x, sp[0])) &&
        env.asked.periods.length === 1;
      if (!ok)
        out.push(
          pr(
            'period_not_named',
            DUR || c.per.how === 'anfrage' ? 'warn' : 'error',
            `${tok} gilt laut Quelle für ${perText(sp)}; der Satz nennt den Zeitraum nicht.`,
            tok
          )
        );
    }
  } else if (!DUR && fp.length) {
    const sy = src.date.slice(0, 4),
      okDoc = fp.some(p => p.b >= src.date.slice(0, 4) + '-01-01' && p.a <= src.date);
    if (!okDoc || !fp.some(p => p.a.slice(0, 4) === sy || p.b >= src.date))
      out.push(
        pr(
          'wrong_year',
          'error',
          `Die Quelle vom ${deDate(src.date)} nennt für ${tok} keinen Zeitraum; ${perText(fp)} ist nicht belegt.`,
          tok
        )
      );
    else if (!fp.some(p => p.type === 'day' && p.a === src.date))
      out.push(
        pr(
          'period_ambiguous',
          'warn',
          `Die Quelle nennt für ${tok} keinen Zeitraum; gemeint ist wohl der Stand vom ${deDate(src.date)}.`,
          tok
        )
      );
  } else if (!DUR && !fp.length) {
    const fresh = Date.parse(env.today) - Date.parse(src.date) < 200 * 864e5;
    if (!fresh || env.asked.quantity)
      out.push(
        pr(
          fresh ? 'period_ambiguous' : 'period_not_named',
          fresh || (!env.asked.quantity && !env.asked.current && !env.asked.periods.length)
            ? 'warn'
            : 'error',
          `Die Quelle nennt für ${tok} keinen Zeitraum. Bitte den Stand dazuschreiben (Antwort vom ${deDate(src.date)}).`,
          tok
        )
      );
  }
  // row, column, place
  const seg = f.seg || '',
    sent = f.sentText || '';
  if (c.table) {
    const own = mentions(sent, c.row);
    if (!own) {
      const other = [...c.rows]
        .filter(l => l !== c.row && mentions(seg, l))
        .sort((a, b) => b.length - a.length)[0];
      const ownPlace = placesIn(lab(c.row))[0]?.n,
        segPl = placesIn(seg)
          .map(p => p.n)
          .filter(p => p !== 'Deutschland');
      if (other && !wkey(c.row).includes(wkey(other)))
        out.push(
          pr(
            'wrong_row',
            'error',
            `${tok} steht in der Quelle in der Zeile „${c.row}“, nicht bei „${lab(other)}“.`,
            tok
          )
        );
      else if (ownPlace && segPl.length && !segPl.includes(ownPlace))
        out.push(
          pr(
            'wrong_row',
            'error',
            `${tok} steht in der Quelle in der Zeile „${lab(c.row)}“, nicht bei „${segPl[0]}“.`,
            tok
          )
        );
      else if (
        !c.tot &&
        c.row &&
        !/^\d+$/.test(c.row) &&
        !scan(c.row).some(x => x.kind === 'period') &&
        !cwords(c.row).some(w => cwords(sent).includes(w))
      )
        out.push(
          pr(
            'row_not_named',
            'warn',
            `${tok} steht in der Quelle in der Zeile „${c.row}“; der Satz nennt das nicht.`,
            tok
          )
        );
    }
    if (c.cols && c.col) {
      const o = c.cols.filter(l => wkey(l) !== wkey(c.col) && mentions(seg, l));
      if (!mentions(sent, c.col) && o.length)
        out.push(
          pr(
            'wrong_column',
            'error',
            `${tok} steht in der Quelle in der Spalte „${c.col}“, nicht bei „${o[0]}“.`,
            tok
          )
        );
    } else if (!c.cols && c.n > 1) {
      const hp = [...new Set(placesIn(c.head).map(p => p.n))],
        sg = placesIn(seg)
          .map(p => p.n)
          .filter(p => hp.includes(p));
      if (hp.length > 1 && sg.length) {
        if (hp.length === c.n) {
          if (hp[c.x] !== sg[0] && !sg.includes(hp[c.x]))
            out.push(
              pr(
                'wrong_column',
                'error',
                `${tok} steht in der Quelle in der Spalte „${hp[c.x]}“, nicht bei „${sg[0]}“.`,
                tok
              )
            );
        } else
          out.push(
            pr(
              'period_ambiguous',
              'warn',
              `Die Spalte von ${tok} lässt sich nicht sicher zuordnen; bitte in der Tabelle prüfen.`,
              tok
            )
          );
      }
    }
  } else if (c.prose) {
    const fpz = placesIn(seg)
        .map(p => p.n)
        .filter(p => p !== 'Deutschland'),
      src0 = c.text.slice(c.sent[0], c.sent[1]);
    if (fpz.length) {
      const segS = nearSeg(c, S),
        pl = placesIn(segS)
          .map(p => p.n)
          .filter(p => p !== 'Deutschland');
      if (pl.length && !fpz.some(p => pl.includes(p)))
        out.push(
          pr(
            'wrong_entity',
            'error',
            `${tok} bezieht sich in der Quelle auf ${pl.join(', ')}, nicht auf ${fpz[0]}.`,
            tok
          )
        );
      else if (
        !pl.length &&
        !placesIn(src0).some(p => fpz.includes(p.n)) &&
        !S.names.includes(key(fpz[0]))
      )
        out.push(pr('wrong_entity', 'error', `Die Quelle nennt ${fpz[0]} nicht.`, tok));
    }
  }
  return out;
}
/** "Nach dem Stand der Antwort vom 8. Oktober 2025 …": counts as the period of a figure that names no other one, if the source gives none or the same */
export const asOfFits = (f, sp, c, date) =>
  !!f.asOf &&
  f.asOf.a === date &&
  (!f.per || f.per.how === 'vorsatz') &&
  (!sp.length || rel(f.asOf, sp, c).r < 3);
const tableUnit = c =>
  c.cls === 'percent'
    ? 'Prozent'
    : c.scale !== 1
      ? [c.scale === 1e6 ? 'Mio.' : c.scale === 1e9 ? 'Mrd.' : 'Tsd.', c.hints.euro ? 'Euro' : '']
          .join(' ')
          .trim()
      : [
          c.hints.scale === 1e6
            ? 'Mio.'
            : c.hints.scale === 1e9
              ? 'Mrd.'
              : c.hints.scale === 1e3
                ? 'Tsd.'
                : '',
          c.hints.euro ? 'Euro' : ''
        ]
          .join(' ')
          .trim() || 'laut Tabelle';
export function nearSeg(c, S) {
  const F = S.figures
      .filter(x => x.prose && x.text === c.text && x.sent[0] === c.sent[0])
      .sort((a, b) => a.a - b.a),
    i = F.indexOf(c);
  if (
    i > 0 &&
    /^[^(]{0,3}\(\s*(?:im Jahr )?[\d.\s\p{L}]{0,24}:?\s*$/u.test(c.text.slice(F[i - 1].b, c.a))
  )
    return nearSeg(F[i - 1], S);
  return c.text.slice(i > 0 ? F[i - 1].b : c.sent[0], i + 1 < F.length ? F[i + 1].a : c.sent[1]);
}
/** 0 same, 1 same with looser wording, 2 reporting date inside the named year, 3 part of the named period, 4 other */
function rel(x, sp, c) {
  let r = 4;
  for (const s of sp) {
    if (same(x, s)) return { r: 0 };
    if (x.type === 'since' && s.type === 'since' && x.a === s.a) r = Math.min(r, 0);
    else if (x.type === 'since' && s.a === x.a && s.type === 'range') r = Math.min(r, 1);
    else if (s.type === 'day' && inside(s, x))
      r = Math.min(
        r,
        x.type === 'year' || x.type === 'month' || x.type === 'quarter' || x.type === 'half' ? 2 : 4
      );
    else if (
      (x.type === 'day' && s.type === 'month' && inside(x, s)) ||
      (x.type === 'day' && s.type === 'year' && x.b === s.b)
    )
      r = Math.min(r, 1);
    else if (inside(s, x) && s.type !== 'year') r = Math.min(r, 3);
    else if (inside(s, x) || inside(x, s))
      r = Math.min(r, /^(?:frage|anfrage)$/.test(c?.per?.how) && inside(x, s) ? 1 : 3);
  }
  return { r };
}

// ───────────────────────────── a sentence of the draft ─────────────────────────────
export const NOKNOW =
  /(?:liegen|verfügt)[^.]*(?:keine|nicht)[^.]*(?:Erkenntnisse|Informationen|Daten|Angaben|Kenntnisse|vor)|(?:wird|werden)[^.]*nicht[^.]*(?:erfasst|erhoben)|keine (?:eigenen |weiteren )?(?:Erkenntnisse|Informationen|Kenntnis)/;
export const FORMAL =
  /^(?:Zu |Die )?(?:Fragen? \d|Die (?:Fragen|Teilfragen)|Der Fragenkomplex)[^.]*(?:gemeinsam|zusammen(?:gefasst)?)[^.]*beantwortet\.?$|^Es wird auf (?:die )?(?:Antwort|Vorbemerkung)|^Auf (?:die )?(?:Antwort|Vorbemerkung)[^.]*(?:verwiesen|Bezug genommen)/;
export const GOV = ['2013-12-17', '2018-03-14', '2021-12-08', '2025-05-06']; // first day of each new federal government
// "Auf die Antwort zu Frage 3 wird verwiesen", "Anlage 2*", "nachfolgende Tabelle": true in the old paper, wrong in a new one
const POINTER =
  /\b(?:Antwort(?:en)?|Ausführungen|Angaben|Tabelle|Auflistung)\s+(?:der Bundesregierung\s+)?(?:zu|auf) (?:den |die |der )?(?:Teil|Schriftliche[nr]? )?[Ff]ragen?\s+\d|\b(?:siehe|s\.|vgl\.|vergleiche|wird auf|Auf|auf)\s+(?:die |den |der )?(?:Antwort(?:en)?|Frage|Vorbemerkung)\b|\bVorbemerkung der Bundesregierung\b|\bAnlagen?\s*(?:\d|\*|[A-Z]\b)|\b(?:beigefügte[nr]?|anliegende[nr]?|der|die|den) Anlagen?\b|\b(?:nachfolgend|nachstehend|folgend|unten ?stehend|oben ?stehend|obig|beigefügt|anliegend|vorstehend)\w*\s+(?:\w+\s+)?(?:Tabelle|Übersicht|Auflistung|Aufstellung|Darstellung|Grafik|Liste)\w*|\bTabellen?\s+\d|\b(?:siehe|s\.) (?:oben|unten|o\.|u\.)|\bwie (?:bereits )?(?:oben|in der Antwort zu)/;
const JOINTRX = /[Ff]ragen?\s[^.]*(?:gemeinsam|zusammen(?:gefasst)?)[^.]*beantwortet/;
export const NEG = /\b(?:kein\w*|nicht|nie|weder|ohne|null|lediglich nicht)\b/i;

const LIMITED_AGE = /\p{Lu}[\p{L}-]+\s+(?:über|ab|unter|bis)\s+$/u; // "Kinder unter 6 Jahren"
/** Whether the question names this range, in digits or words: "von sechs bis unter 14 Jahren". */
const askedRange = (question, from, to) =>
  [...question.matchAll(/([\p{L}\d]+)\s?(?:bis|–|-)\s?(?:unter\s)?([\p{L}\d]+)/gu)].some(
    ([, a, b]) => (numberOfWord(a) ?? Number(a)) === from && (numberOfWord(b) ?? Number(b)) === +to
  );
// A limit that describes a group: "Betriebe mit mehr als 50 Personen", not "es waren mehr als 50".
const LIMITED_GROUP =
  /(?<!\p{L})(?:mit|ohne|von|bei|für|ab|aus|in|an)\s+(?:über|mehr als|mindestens|bis zu|weniger als|unter)\s+$/u;
const GROUP = /(?<!\p{L})(?:mit|ohne|von|bei|für|zwischen)\s+$/u; // "mit 10 bis 50 Personen"
const NO_DATA =
  /\b(?:Angaben?|Daten|Erkenntnisse?|Informationen|Kenntnis\w*|Statistik\w*|Zahlen|Auskunft|Übersicht\w*)\b|\bnicht\b[^.]*\b(?:erfasst|erhoben|bekannt|vor|möglich|ermittelt)\b/i;
const NONE_OF =
  /(?<!\p{L})(?:[Kk]ein(?:e[rnms]?)?|[Nn]ull)\s+((?:\p{Ll}[\p{L}-]*\s+){0,3})(\p{Lu}[\p{L}-]+)([^,;.]*)/gu;
const VERB = /(?<!\p{L})\p{Ll}{4,}(?:t|en)(?!\p{L})/gu; // "bewilligt", "abgewiesen"
/** Whether a quote states that there were none of what the figure counts, not that nothing is known. */
function saysNone(quote, f, t, env) {
  if (NO_DATA.test(quote)) return false;
  // "keine Anträge bewilligt"; not "nicht alle Anträge", "keine neuen Anträge", "keine Anträge abgelehnt".
  const verbs = /^[^,;.]*/.exec(t.slice(f.b))[0].match(VERB) ?? [];
  const none = [...norm(quote).matchAll(NONE_OF)].some(
    ([, adjectives, noun, rest]) =>
      (!f.noun || stem(noun) === stem(f.noun)) &&
      adjectives.split(/\s+/).every(word => t.includes(word.replace(/e[nrms]?$/, ''))) &&
      verbs.every(verb => (adjectives + rest).includes(verb))
  );
  if (!none) return false;
  const said = scan(quote, env.today).filter(x => x.kind === 'period');
  const asked = f.per?.list ?? [];
  return (
    !said.length ||
    !asked.length ||
    asked.every(p => said.some(x => inside(p, x.p) || inside(x.p, p)))
  );
}
/** A year with a counted noun behind it, mostly after another period: "Im Jahr 2024 wurden 2025 Anträge …". */
function countLikeYears(t, items) {
  return items.flatMap(x => {
    if (x.kind !== 'period' || !/^\d{4}$/.test(x.raw)) return [];
    const from = Math.max(0, t.slice(0, x.a).search(/[^.;]*$/));
    const before = t.slice(from, x.a);
    if (YEAR_BEFORE.test(before)) return [];
    // Without a period in front, only a noun right behind the year makes it a count: "2024 Anträge
    // wurden bewilligt", but "2024 wurden Anträge bewilligt" and "Haushalt 2024 Mittel".
    const second = items.some(y => y.kind === 'period' && y.a >= from && y.b < x.a);
    if (!second && /\p{Lu}[\p{L}-]*\s+$/u.test(before)) return [];
    const noun = (second ? COUNTED : COUNTED_NEXT).exec(t.slice(x.b));
    return noun ? [t.slice(x.a, x.b) + noun[0]] : [];
  });
}
const COUNTED = /^\s(?:\p{Ll}[\p{L}-]*\s){0,2}\p{Lu}[\p{L}-]{2,}/u;
const COUNTED_NEXT =
  /^\s(?:(?:neue|weitere|offene|\p{Ll}+(?:liche|ische|ige))\s){0,2}\p{Lu}[\p{L}-]{2,}/u;
const YEAR_BEFORE =
  /(?:\d|[,(/–-]|\b(?:und|oder|bis|von|vom|in|im|ab|seit|für|zu|zum|gegenüber|nach|vor|Jahr\p{L}*|Ende|Anfang|Mitte|Stand|\p{L}*jahr\p{L}*|sowie|auf|Haushalt|Quartal))\s*$/u;

export function checkText(text, src, quotes, env, st, calc) {
  const problems = [],
    add = (...a) => problems.push(pr(...a)),
    t = norm(text).replace(/\n/g, ' ');
  const it = scan(t, env.today),
    ss = sentences(t);
  const { figures, carry } = bind(t, it, ss, { carry: st.carry });
  const own = figures.some(f => f.per && f.per.how === 'vorsatz');
  if (own && st.brokenBefore) for (const f of figures) if (f.per?.how === 'vorsatz') f.per = null;
  st.carry = it.some(x => x.kind === 'period') || !st.carry ? carry : st.carry;
  const Ss = src.map(readSource),
    checks = [];
  const qk = quotes.map(key);
  const numeric =
    figures.length || it.some(x => ['period', 'ref', 'drs', 'act', 'daymon'].includes(x.kind));
  if (!src.length) {
    if (numeric && !FORMAL.test(t)) {
      const w = it.filter(
        x =>
          x.kind !== 'ques' &&
          !(x.kind === 'period' && env.asked.periods.some(p => inside(x.p, p))) &&
          !(x.kind === 'drs' && env.drsAll.has(x.drs))
      );
      if (w.length) add('no_source', 'error', `„${w[0].raw}“ steht ohne Quelle.`, w[0].raw);
    }
  }
  if (src.length)
    for (const words of countLikeYears(t, it))
      if (!Ss.some(S => S.names.includes(key(words))))
        add(
          'figure_not_in_source',
          'error',
          `„${words}“ liest sich wie eine Anzahl und steht so in keiner der angegebenen Quellen.`,
          words
        );
  const mains = figures.filter(f => f);
  mains.forEach(f => {
    const s = f.sent,
      F = mains.filter(g => g.sent[0] === s[0]),
      j = F.indexOf(f);
    f.sentText = t.slice(s[0], s[1]);
    let b = t.slice(j > 0 ? F[j - 1].b : s[0], f.a),
      a = t.slice(f.b, j + 1 < F.length ? F[j + 1].a : s[1]);
    const cut = a.search(/[;,]|\bund\b/);
    f.seg =
      b + ' ' + (placesIn(b).length && j + 1 < F.length ? (cut >= 0 ? a.slice(0, cut) : a) : a);
    f.show = t.slice(f.a, f.b).trim();
  });
  const comparedWith = f => {
    const [from, to] = f.sent;
    const named = it.filter(x => x.kind === 'period' && x.cmp && x.a >= from && x.b <= to);
    if (named.length > 0) return named.map(x => x.p);
    const year = f.per?.list.length === 1 && f.per.list[0].type === 'year' && f.per.list[0];
    return year && /\bVorjahr/.test(t.slice(from, to)) ? [yearP(+year.a.slice(0, 4) - 1)] : [];
  };
  const calcOk =
    calc && src.length ? checkCalc(calc, mains, src, Ss, qk, comparedWith, problems) : null;
  if (src.length)
    for (const f of mains) {
      if (calcOk && calcOk.result === f) {
        checks.push({ f, src: src[0].id, calc: true });
        continue;
      }
      let best = null;
      src.forEach((s, n) => {
        for (const k of candidates(f, Ss[n])) {
          const p = judge(f, k, Ss[n], s, env),
            e = p.filter(x => x.level === 'error').length,
            inQ = qk.some(q => q.includes(key(k.c.raw)));
          const sc =
            e * 100 + (inQ ? 0 : 10) + (k.how === 'exact' ? 0 : 3) + p.length + (k.c.dense ? 2 : 0);
          if (!best || sc < best.sc) best = { sc, p, k, s, inQ };
        }
      });
      if (!best) {
        // zero may be written as a word in the source
        if (
          f.value === 0 &&
          src.some((s, n) => quotes.some(q => saysNone(q, f, t, env) && hasQuote(Ss[n], q)))
        )
          continue;
        const inQuestion = env.qFigures.some(
          g => eq(g.value, f.value) && (g.cls === f.cls || !f.cls || !g.cls || g.cls === 'count')
        );
        if (inQuestion) {
          // "mit mehr als 100 Beschäftigten" and "6 bis unter 14 Jahre" repeat what was asked about;
          // "317 Anträge" states a fact.
          const head = t.slice(0, f.a);
          const to = /^\s?(?:bis|–|-)\s?(?:unter\s)?(\d+)/u.exec(t.slice(f.b));
          const from = /([\p{L}\d]+)\s?(?:bis|–|-)\s?(?:unter\s)?$/u.exec(head);
          const start = from ? head.slice(0, from.index) : head;
          const group =
            LIMITED_GROUP.test(head) ||
            (/^Jahr/.test(f.noun) && LIMITED_AGE.test(head)) ||
            ((to || from) && (GROUP.test(start) || /^Jahr/.test(f.noun)));
          const limit =
            group &&
            (to
              ? askedRange(env.qPlain, f.value, to[1])
              : from
                ? askedRange(env.qPlain, numberOfWord(from[1]) ?? Number(from[1]), f.value)
                : env.qFigures.some(g => eq(g.value, f.value) && g.approx === f.approx));
          add(
            limit ? 'statement_no_source' : 'figure_not_in_source',
            limit ? 'warn' : 'error',
            `${f.show} stammt aus der Frage, nicht aus einer Quelle.`,
            f.show
          );
          continue;
        }
        if (f.word && f.mant < 13 && !f.noun && !f.cls && f.scale === 1) continue;
        const parts = sumParts(f, src, Ss, qk);
        if (parts)
          add(
            'sum_unmarked',
            'error',
            `${f.show} steht in keiner Quelle, ist aber die Summe aus ${parts.join(' + ')}. Eigene Berechnungen müssen als solche angegeben werden.`,
            f.show
          );
        else
          add(
            'figure_not_in_source',
            'error',
            `${f.show} steht in keiner der angegebenen Quellen (${src.map(s => s.id).join(', ')}).`,
            f.show
          );
        continue;
      }
      problems.push(...best.p);
      const pp = best.k.c.per;
      checks.push({
        f,
        src: best.s.id,
        period: pp && pp.list.length === 1 ? pp.list[0] : null,
        periods: pp?.list || [],
        cand: best.k.c,
        clean: !best.p.some(x => x.level === 'error')
      });
      if (qk.length && !best.inQ && !f.word)
        add(
          'figure_not_in_quote',
          'warn',
          `${f.show} steht in der Quelle, aber nicht im angegebenen Zitat.`,
          f.show
        );
    }
  // everything else with digits
  if (src.length)
    for (const x of it) {
      if (x.kind === 'period') {
        const ok =
          Ss.some(
            (S, n) =>
              S.periods.some(
                p =>
                  same(p, x.p) ||
                  (x.p.type === 'since' && p.a === x.p.a) ||
                  (x.p.type !== 'day' && inside(p, x.p)) ||
                  (x.p.type === 'year' && p.a <= x.p.b && p.b >= x.p.a)
              ) ||
              src[n].date === x.p.a ||
              (x.p.type === 'year' && src[n].date.slice(0, 4) === x.p.label) ||
              (x.p.type === 'month' && src[n].date.slice(0, 7) === x.p.a.slice(0, 7))
          ) ||
          env.asked.periods.some(p => inside(x.p, p) || inside(p, x.p)) ||
          env.qPeriods.some(p => same(p, x.p)) ||
          x.p.a === env.today ||
          env.titlePeriods.some(p => same(p, x.p));
        if (!ok)
          add(
            x.date ? 'date_not_in_source' : 'year_not_in_source',
            'error',
            `„${x.raw}“ kommt in den angegebenen Quellen nicht vor.`,
            x.raw
          );
      } else if (x.kind === 'daymon') {
        if (!Ss.some(S => S.names.includes(key(x.raw))))
          add(
            'date_not_in_source',
            'error',
            `„${x.raw}“ kommt in den angegebenen Quellen nicht vor.`,
            x.raw
          );
      } else if (x.kind === 'ref' || x.kind === 'act') {
        const ok =
          x.nums.every(n => Ss.some(S => S.refs.has(n))) ||
          env.qKey.includes(key(x.raw)) ||
          Ss.some(S => S.names.includes(key(x.raw)));
        if (!ok)
          add(
            'ref_not_in_source',
            'error',
            `„${x.raw}“ kommt in den angegebenen Quellen nicht vor.`,
            x.raw
          );
      } else if (x.kind === 'ordinal') {
        if (
          !Ss.some(S => S.refs.has(x.nums[0]) || S.names.includes(key(x.raw))) &&
          !env.qKey.includes(key(x.raw)) &&
          !/^(?:19|20|21)\.$/.test(x.raw)
        )
          add(
            'ref_not_in_source',
            'warn',
            `„${x.raw}“ kommt in den angegebenen Quellen nicht vor.`,
            x.raw
          );
      } else if (x.kind === 'name') {
        if (!Ss.some(S => S.names.includes(key(x.raw))) && !env.qKey.includes(key(x.raw)))
          add(
            'ref_not_in_source',
            // "12Anträge" is a count without its blank, "5G" is a name.
            /^\d+\p{L}{4,}/u.test(x.raw) ? 'error' : 'warn',
            `„${x.raw}“ kommt in den angegebenen Quellen nicht vor.`,
            x.raw
          );
      }
    }
  if (JOINTRX.test(t)) {
    const n = it.filter(x => x.kind === 'ques').flatMap(x => x.nums);
    if (env.qNums.length < 2 || !n.every(x => env.qNums.includes(x)))
      add(
        'internal_reference',
        'error',
        'Der Satz zur gemeinsamen Beantwortung stammt aus einer früheren Antwort; er passt nicht zu den Nummern dieser Anfrage.'
      );
  } else if (POINTER.test(t) && !it.some(x => x.kind === 'drs'))
    add(
      'internal_reference',
      'error',
      `„${t.match(POINTER)[0].trim()}“ verweist auf eine Stelle der früheren Drucksache. Bitte den Inhalt selbst nennen oder die Bundestagsdrucksache angeben.`
    );
  // printed papers and question numbers
  for (const x of it)
    if (x.kind === 'drs') {
      if (!Ss.some(S => S.drs.has(x.drs)) && !env.drsAll.has(x.drs))
        add(
          'drs_not_in_source',
          'error',
          `Drucksache ${x.drs} ist nicht unter den Quellen.`,
          x.raw
        );
      else {
        const q = it.filter(y => y.kind === 'ques' && y.b < x.a && x.a - y.b < 220).at(-1),
          s = env.sources.find(z => z.drs === x.drs);
        if (
          q &&
          s &&
          !q.nums.every(n =>
            env.sources.some(
              z =>
                z.drs === x.drs &&
                (z.n === n || (z.grp || []).includes(n) || readSource(z).ques.has(n))
            )
          )
        )
          add(
            'drs_not_in_source',
            'error',
            `Auf Drucksache ${x.drs} ist Frage ${q.nums.join(', ')} nicht die angegebene Quelle (dort: Frage ${s.n}).`,
            q.raw
          );
      }
    }
  return { problems, checks, items: it, figures: mains };
}
function sumParts(f, src, Ss, qk) {
  const v = [];
  src.forEach((s, n) => {
    for (const c of Ss[n].figures)
      if (qk.some(q => q.includes(key(c.raw))) && c.value > 0 && !v.some(x => x.c === c))
        v.push({ c });
  });
  const V = v.slice(0, 14);
  for (let m = 3; m < 1 << V.length; m++) {
    let s = 0,
      k = 0;
    for (let i = 0; i < V.length; i++)
      if ((m >> i) & 1) {
        s += V[i].c.value;
        k++;
      }
    if (k > 1 && eq(s, f.value)) return V.filter((_, i) => (m >> i) & 1).map(x => x.c.raw);
  }
  return null;
}
const CALC = {
  summe: v => v.reduce((a, b) => a + b, 0),
  differenz: v => v[0] - v[1],
  anteil_prozent: v => (v[0] / v[1]) * 100,
  veraenderung_prozent: v => ((v[1] - v[0]) / v[0]) * 100
};
function checkCalc(calc, figs, src, Ss, qk, comparedWith, problems) {
  const op = CALC[calc.op],
    parts = (calc.parts || []).map(String);
  if (!op || parts.length < 2 || (calc.op !== 'summe' && parts.length !== 2)) {
    problems.push(pr('sum_wrong', 'error', 'Die angegebene Berechnung ist nicht nachvollziehbar.'));
    return null;
  }
  const V = [];
  for (const p of parts) {
    const f = scan(p).find(x => x.kind === 'figure' || x.kind === 'period');
    const val = f?.kind === 'figure' ? f.value : parseFloat(p.replace(/\./g, '').replace(',', '.'));
    let c = null;
    Ss.forEach(S => {
      for (const x of S.figures)
        if (
          (eq(x.value, val) || (f?.kind === 'figure' && f.scale === 1 && eq(x.mant, f.mant))) &&
          qk.some(q => q.includes(key(x.raw)))
        )
          c ||= x;
    });
    if (!c) {
      problems.push(
        pr(
          'sum_wrong',
          'error',
          `Der Summand ${p} steht in keinem der Zitate; die Berechnung ist nicht belegt.`,
          p
        )
      );
      return null;
    }
    V.push({ c, val: c.value });
  }
  const cl = new Set(
    V.map(x => x.c.cls || (x.c.table ? (x.c.hints.euro ? 'money' : 'count') : 'count'))
  );
  if (cl.size > 1) {
    problems.push(pr('sum_wrong', 'error', 'Die Berechnung mischt verschiedene Einheiten.'));
    return null;
  }
  const r = op(V.map(x => x.val));
  const percent = /prozent/.test(calc.op),
    from = V[0].c.cls || (V[0].c.table && V[0].c.hints.euro ? 'money' : null);
  const unitFits = f =>
    percent
      ? f.cls === 'percent'
      : from === 'percent' || from === 'pp'
        ? f.cls === (calc.op === 'summe' ? from : 'pp') // 12 less 10 percent are 2 percentage points
        : f.cls !== 'percent' &&
          f.cls !== 'pp' &&
          (!from || f.cls === from) &&
          (from || !V.every(x => x.c.noun) || f.cls !== 'money');
  const res = figs.find(f => {
    const st = stepOf(f);
    return (
      eq(f.value, r) ||
      (V.every(x => x.c.table && x.c.hints.scale === f.scale) && eq(f.mant, r)) ||
      eq(Math.abs(r), f.value) ||
      (/prozent/.test(calc.op) &&
        f.dec <= 2 &&
        eq(Math.round(Math.abs(r) / 10 ** -f.dec) * 10 ** -f.dec, f.value)) ||
      (f.approx && eq(Math.round(r / st) * st, f.value))
    );
  });
  if (res && !unitFits(res)) {
    problems.push(
      pr(
        'sum_wrong',
        'error',
        `${res.show} hat nicht die Einheit, die die Berechnung ergibt.`,
        res.show
      )
    );
    return null;
  }
  if (!res) {
    problems.push(
      pr(
        'sum_wrong',
        'error',
        `Nachgerechnet ergibt sich ${r.toLocaleString('de-DE', { maximumFractionDigits: 2 })}, das steht nicht im Satz.`
      )
    );
    return null;
  }
  const per = V.flatMap(x => (x.c.per?.list.length === 1 ? [x.c.per.list[0]] : []));
  if (
    res.per?.list.length === 1 &&
    per.length === V.length &&
    /summe|anteil/.test(calc.op) &&
    !per.every(p => inside(p, res.per.list[0]) || same(p, res.per.list[0]))
  ) {
    problems.push(
      pr(
        'wrong_year',
        'error',
        `Die Summanden gehören zu ${[...new Set(per.map(p => p.label))].join(', ')}, der Satz nennt ${perText(res.per.list)}.`
      )
    );
    return null;
  }
  const isPart = p => per.some(q => inside(q, p) || inside(p, q));
  const compared = comparedWith(res);
  if (
    res.per?.list.length &&
    per.length === V.length &&
    /differenz|veraenderung/.test(calc.op) &&
    !(res.per.list.every(isPart) && (compared.length === 0 || compared.some(isPart)))
  ) {
    problems.push(
      pr(
        'wrong_year',
        'error',
        `Die Berechnung vergleicht Werte für ${[...new Set(per.map(p => p.label))].join(', ')}, der Satz nennt ${perText([...res.per.list, ...compared])}.`
      )
    );
    return null;
  }
  return { result: res, value: r };
}
