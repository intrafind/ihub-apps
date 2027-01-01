// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Checks a whole draft sentence by sentence and lists what only the ministry can add.
 *
 * @module services/parliamentaryAnswers/checkDraft
 */
import { cwords, deDate, inside, key, norm, qText, same, scan, yearP } from './figures.js';
import { hasQuote, nearQuote, readSource } from './sources.js';
import {
  FORMAL,
  GOV,
  NEG,
  NOKNOW,
  asOfFits,
  askedPeriod,
  checkText,
  fits,
  perText,
  pr
} from './figureRules.js';
import { checkConflict, dataOrigin, findConflicts, overlaps } from './conflicts.js';

// ───────────────────────────── the check ─────────────────────────────
export function checkDraft(draft, sources, { question = '', today, title = '', intro = '' } = {}) {
  today ||= new Date().toISOString().slice(0, 10);
  const byId = Object.fromEntries(sources.map(s => [s.id, s])),
    q = qText(question),
    asked = askedPeriod(question, today),
    qi = scan(q, today),
    ti = scan(title + '. ' + intro, today);
  const env = {
    qNums: Array.isArray(question) ? question.map((x, i) => +x?.n || i + 1) : [],
    today,
    asked,
    sources,
    qKey: key(q + title + intro),
    qPlain: norm(`${q} ${title} ${intro}`),
    qFigures: [...qi, ...ti].filter(x => x.kind === 'figure'),
    qPeriods: qi.filter(x => x.kind === 'period').map(x => x.p),
    titlePeriods: ti.filter(x => x.kind === 'period').map(x => x.p),
    drsAll: new Set(
      [...sources.map(s => s.drs), ...qi, ...ti].flatMap(x =>
        typeof x === 'string' ? [x] : x.kind === 'drs' ? [x.drs] : []
      )
    )
  };
  const st = { carry: null, brokenBefore: false },
    gaps = [],
    covered = [];
  const outS = draft.sentences.map(s => {
    const src = s.src.map(i => byId[i]).filter(Boolean),
      problems = [];
    const un = s.src.filter(i => !byId[i]);
    if (un.length)
      problems.push(pr('source_unknown', 'error', `Die Quelle ${un.join(', ')} gibt es nicht.`));
    const good = [],
      late1 = [];
    for (const x of s.quote) {
      if (src.some(y => hasQuote(readSource(y), x))) good.push(x);
      else late1.push(x);
    }
    const plain = !scan(s.text, today).some(x => x.kind === 'figure');
    for (const x of late1)
      if (key(x).length > 2) {
        // period or subject quoted from the question, the title or the date of the same source: fine next to a quote from the answer, never enough for a figure
        if (src.some(y => readSource(y).hkey.includes(key(x)))) {
          if (!good.length)
            problems.push(
              pr(
                'quote_context_only',
                'error',
                `Das Zitat steht nur in Frage, Titel oder Datum der Quelle, nicht in der Antwort: „${short(x)}“`
              )
            );
          continue;
        }
        if (plain && src.some(y => nearQuote(readSource(y), x))) {
          good.push(x);
          problems.push(
            pr(
              'quote_shortened',
              'warn',
              `Das Zitat lässt einzelne Wörter der Quelle aus: „${short(x)}“`
            )
          );
          continue;
        }
        const el = sources.find(y => hasQuote(readSource(y), x));
        problems.push(
          pr(
            'quote_not_in_source',
            'error',
            el
              ? `Das Zitat steht in ${el.id}, nicht in ${s.src.join(', ') || 'der angegebenen Quelle'}: „${short(x)}“`
              : `Das Zitat steht so in keiner Quelle: „${short(x)}“`
          )
        );
      }
    const r = checkText(s.text, src, good, env, st, s.calc);
    problems.push(...r.problems);
    const formal = FORMAL.test(s.text),
      nk = NOKNOW.test(s.text);
    if (!src.length && !formal && !problems.some(p => p.code === 'no_source'))
      problems.push(
        nk
          ? pr(
              'claims_no_knowledge',
              'error',
              'Ob der Bundesregierung Erkenntnisse vorliegen, kann nur das Haus sagen.'
            )
          : pr(
              'statement_no_source',
              'warn',
              'Aussage ohne Quelle; bitte bestätigen oder streichen.'
            )
      );
    else if (nk && src.length)
      problems.push(
        good.some(x => NEG.test(x))
          ? pr(
              'confirm_no_knowledge',
              'warn',
              `So lautete die Antwort vom ${deDate(src[0].date)}; bitte bestätigen, dass das weiter gilt.`
            )
          : pr(
              'claims_no_knowledge',
              'error',
              'Die Quelle sagt nicht, dass keine Erkenntnisse vorliegen.'
            )
      );
    else if (src.length && !formal && !good.length && !s.quote.length)
      problems.push(
        pr(
          'no_quote',
          r.checks.length ? 'warn' : 'warn',
          'Zu diesem Satz fehlt ein wörtliches Zitat aus der Quelle.'
        )
      );
    else if (
      src.length &&
      good.length &&
      !nk &&
      !formal &&
      NEG.test(s.text) &&
      !good.some(x => NEG.test(x) || /\bun\p{L}+|(?:^|\s)0(?:\s|$)|entfällt|entfallen|–/u.test(x))
    )
      problems.push(
        pr(
          'negation',
          r.checks.length ? 'error' : 'warn',
          'Der Satz verneint etwas, das Zitat nicht.'
        )
      );
    if (src.length && !formal && !nk && good.length) {
      const old = src.reduce((m, y) => (y.date > m ? y.date : m), ''),
        late = r.items.find(
          x =>
            x.kind === 'period' &&
            x.p.b > old &&
            x.p.type !== 'since' &&
            Date.parse(today) - Date.parse(old) > 45 * 864e5
        );
      if (late && !env.asked.periods.some(p => inside(late.p, p) && late.p.b <= old))
        problems.push(
          pr(
            'plan_may_have_changed',
            'warn',
            `„${late.raw}“ lag bei der Antwort vom ${deDate(old)} noch in der Zukunft; Frist oder Planung können sich geändert haben.`,
            late.raw
          )
        );
      else if (
        !r.checks.length &&
        (Date.parse(today) - Date.parse(old) > 730 * 864e5 || GOV.some(g => old < g && today >= g))
      )
        problems.push(
          pr(
            'old_source',
            'warn',
            `Die Quelle ist vom ${deDate(old)}${GOV.some(g => old < g && today >= g) ? ' und stammt von einer früheren Bundesregierung' : ''}; bitte bestätigen, dass die Aussage weiter gilt.`
          )
        );
    }
    // a figure for another period than the one asked for needs its own year in the same sentence
    for (const c of r.checks) {
      if (c.calc || !c.clean) continue;
      const f = c.f,
        inh = f.per?.how === 'vorsatz';
      if (asOfFits(f, c.periods, c.cand, byId[c.src].date)) continue;
      if (c.periods.length && !fits(c.periods[0], asked, today) && (inh || !f.per))
        problems.push(
          pr(
            'period_not_named',
            inh ? 'warn' : 'error',
            `${f.show} gilt für ${perText(c.periods)}; der Satz muss das selbst sagen, denn gefragt ist ${asked.label || 'ein anderer Zeitraum'}.`,
            f.show
          )
        );
    }
    const P2 = dedupe(problems),
      ok = !P2.some(p => p.level === 'error');
    if (ok)
      for (const c of r.checks)
        if (c.periods?.length === 1)
          covered.push({ p: c.periods[0], f: c.f, src: c.src, cand: c.cand });
    st.brokenBefore = !ok;
    let gap = null;
    if (!ok) {
      const why = P2.find(p => p.level === 'error');
      gap = `[Lücke: ${gapWhat(s, r)} – bitte im Haus prüfen und ergänzen]`;
      gaps.push({ s, why, r });
    }
    return {
      ...s,
      quote: s.quote,
      quoteOk: good,
      ok,
      problems: P2,
      gap,
      calc: ok && s.calc ? s.calc : null,
      periods: [...new Set(r.checks.flatMap(c => (c.periods || []).map(p => p.label)))]
    };
  });
  const oneFig = (g, name) => {
    const s = byId[g?.src];
    const problems = [];
    if (!s)
      return {
        ok: false,
        problems: [pr('source_unknown', 'error', `Die Quelle ${g?.src || '(leer)'} gibt es nicht.`)]
      };
    const quotes = g.quote ? [].concat(g.quote).filter(x => hasQuote(readSource(s), x)) : [];
    if (g.quote && !quotes.length)
      problems.push(
        pr(
          'quote_not_in_source',
          'error',
          `Das Zitat steht so nicht in ${s.id}: „${short(g.quote)}“`
        )
      );
    const txt =
      `${g.label || g.what || name || ''} ${g.period ? '(' + g.period + ')' : ''}: ${g.value} ${g.unit || ''}`.trim();
    const body =
      g.period && scan(String(g.period), today).some(x => x.kind === 'period')
        ? `${g.label || ''} ${g.period}: ${g.value} ${g.unit || ''}`
        : txt;
    const r = checkText(body.trim(), [s], quotes, env, { carry: null }, null);
    problems.push(
      ...r.problems.filter(
        p =>
          !['row_not_named', 'figure_not_in_quote'].includes(p.code) ||
          (g.quote && p.code === 'figure_not_in_quote')
      )
    );
    if (!r.figures.length)
      problems.push(pr('figure_not_in_source', 'error', 'Der Wert ist keine lesbare Zahl.'));
    return { ok: !problems.some(p => p.level === 'error'), problems: dedupe(problems), r, s };
  };
  const figures = draft.figures.map(g => {
    const { ok, problems } = oneFig(g);
    return { ...g, ok, problems };
  });
  const ministry = draft.ministry
    .map(m => {
      const o = {
        what: m.what,
        why: m.why || '',
        origin: m.origin || null,
        last_known: null,
        auto: false,
        problems: []
      };
      if (m.last_known && m.last_known.value != null && String(m.last_known.value).trim() !== '') {
        const c = oneFig({ ...m.last_known, label: '' });
        if (c.ok) {
          o.last_known = { ...m.last_known, drs: c.s.drs, date: c.s.date };
          o.origin ||= dataOrigin(c.s.araw || c.s.a)[0] || null;
        } else o.problems = c.problems;
      }
      if (o.origin && !sources.some(s => overlap(o.origin, (s.a || '') + (s.araw || '')) > 0.6)) {
        o.origin = null;
        o.problems.push(
          pr('source_unknown', 'warn', 'Die genannte Datenquelle steht in keiner früheren Antwort.')
        );
      }
      return o;
    })
    .filter(m => m.what);
  ministry.push(...mergeGaps(gaps, ministry));
  addMissingPeriods(ministry, asked, covered, byId, today);
  const conf = draft.conflicts.map(c => checkConflict(c, byId));
  const conflicts = conf.filter(c => c.show);
  // contradictions the program finds itself: only those about a figure of the draft or about what was asked
  const qw = new Set(cwords(q + ' ' + title)),
    near = c => {
      const S = byId[c.b.src],
        w = new Set(cwords(`${S.q} ${S.title}`)),
        k = [...qw].filter(x => w.has(x)).length;
      return k / Math.max(1, Math.min(qw.size, w.size));
    };
  const used = c =>
    outS.some(
      s =>
        s.ok &&
        s.src.some(i => i === c.a.src || i === c.b.src) &&
        c.figs.some(f => s.text.includes(f.raw))
    );
  const auto = findConflicts(sources)
    .map(c => ({ c, u: used(c), n: near(c) }))
    .filter(
      o =>
        o.u ||
        (o.n >= 0.4 &&
          (o.n >= 0.8 ||
            !asked.periods.length ||
            asked.periods.some(p => o.c.figs.some(f => overlaps(f.per.list[0], p)))))
    )
    .sort((a, b) => b.u - a.u || b.n - a.n);
  const per2 = new Map();
  for (const { c } of auto) {
    const k = [c.a.src, c.b.src].sort().join();
    if (conflicts.length >= 5 || (per2.size >= 3 && !per2.has(k)) || per2.has(k)) continue;
    per2.set(k, 1);
    const old = conflicts.findIndex(
      m =>
        [m.a.src, m.b.src].sort().join() === k &&
        [m.a.text, m.b.text].every(t =>
          [c.a.value, c.b.value].some(v => String(t).includes(v.split(' ')[0]))
        )
    );
    const { figs: _figs, ...rest } = c;
    if (old >= 0) {
      if (conflicts[old].show !== 'warnung') conflicts[old] = rest;
    } else conflicts.push(rest);
  }
  const reuse = draft.reuse && byId[draft.reuse.src] ? { ...draft.reuse } : null;
  const okN = outS.filter(s => s.ok).length,
    errs = outS.flatMap(s => s.problems.filter(p => p.level === 'error'));
  let status = draft.status;
  if (!okN) status = 'nur_ressort';
  else if (status === 'beantwortbar' && (gaps.length || ministry.length)) status = 'teilweise';
  return {
    status,
    sentences: outS,
    figures,
    ministry,
    conflicts,
    reuse,
    asked: { label: asked.label, current: asked.current, quantity: asked.quantity },
    stats: {
      sentences: outS.length,
      ok: okN,
      rejected: outS.length - okN,
      warnings: outS.reduce((n, s) => n + s.problems.filter(p => p.level === 'warn').length, 0),
      figures: figures.length,
      figuresOk: figures.filter(f => f.ok).length,
      conflictsDropped: conf.length - conflicts.length,
      codes: errs.reduce((o, p) => ((o[p.code] = (o[p.code] || 0) + 1), o), {}),
      repairable: errs.length > 0,
      score: okN - 2 * (outS.length - okN) + 0.1 * figures.filter(f => f.ok).length
    }
  };
}
const short = s => (String(s).length > 90 ? String(s).slice(0, 87) + '…' : String(s));
const dedupe = l =>
  l.filter((p, i) => l.findIndex(x => x.code === p.code && x.msg === p.msg) === i);
const overlap = (a, b) => {
  const w = cwords(a);
  if (!w.length) return 0;
  const k = ' ' + cwords(b).join(' ') + ' ';
  return w.filter(x => k.includes(' ' + x)).length / w.length;
};
/** What a sentence is about, for the list of open points: its first two telling nouns with their adjective left out. */
const DULL =
  /^(?:Bundesregierung|Bund|Deutschland|Stand|Antwort|Rahmen|Jahr\p{L}*|Hinblick|Angaben?|Auskunft|Kenntnis|Fragen?|Bundesministeri\p{L}+|Halbjahr|Quartal|Zeitraum|Höhe|Zahl|Prozent|Euro|Januar|Februar|März|April|Mai|Juni|Juli|August|September|Oktober|November|Dezember|Nach|Die|Der|Das|Den|Dem|Des|Ein|Eine|Im|In|Am|An|Auf|Mit|Für|Zu|Zur|Zum|Bei|Seit|Von|Vom|Es|Dies\p{L}*|Darüber|Hierzu|Dabei|Dazu|Ob|Wie|Durch|Aus|Über|Unter|Bis|Als|Auch|So|Sie|Er|Zudem|Derzeit|Aktuell|Weitere|Ferner|Insgesamt|Grundsätzlich)$/u;
export function topic(t) {
  const n = [
    ...new Set([...norm(t).matchAll(/(?<![\p{L}\d-])\p{Lu}[\p{L}\d-]{2,}/gu)].map(m => m[0]))
  ].filter(w => !DULL.test(w));
  if (!n.length) return `„${short(t)}“`;
  return `„${n.slice(0, 3).join(', ')}“`;
}
/** One line for all sentences of a kind that were not taken over; nothing if the draft already hands the point to the ministry. */
function mergeGaps(gaps, ministry) {
  const said = ministry.map(m => m.what + ' ' + m.why).join(' '),
    by = new Map();
  for (const g of gaps) {
    const n = cwords(g.s.text).length ? overlap(gapTopic(g), said) : 0;
    if (n >= 0.6) continue;
    const what = gapWhat(g.s, g.r),
      fig = !!g.r.figures[0],
      k = fig ? what : 'text';
    if (!by.has(k)) by.set(k, { fig, what: [], why: [] });
    const e = by.get(k);
    e.what.push(what);
    e.why.push(g.why.msg);
  }
  return [...by.values()].map(e => ({
    what:
      (e.fig
        ? e.what[0]
        : 'Aussage zu ' +
          [...new Set(e.what.map(w => w.replace(/^Aussage zu /, '')))].slice(0, 3).join(' und ')) +
      ' prüfen',
    why:
      (e.why.length > 1
        ? `${e.why.length} Entwurfssätze wurden nicht übernommen: `
        : 'Der Entwurfssatz wurde nicht übernommen: ') + [...new Set(e.why)].slice(0, 2).join(' '),
    origin: null,
    last_known: null,
    auto: true,
    problems: []
  }));
}
const gapTopic = g =>
  topic(g.s.text) +
  ' ' +
  g.r.items
    .filter(x => x.kind === 'period')
    .map(x => x.p.label)
    .join(' ');
function gapWhat(s, r) {
  const f = r.figures[0];
  if (f) {
    const per = r.items.find(x => x.kind === 'period');
    return `Angabe zu ${f.noun || (f.cls === 'money' ? 'Betrag' : f.cls === 'percent' ? 'Anteil' : 'Zahl')}${per ? ' (' + per.p.label + ')' : ''}`;
  }
  return `Aussage zu ${topic(s.text)}`;
}

function addMissingPeriods(ministry, asked, covered, byId, today) {
  if (!asked.quantity || !(asked.periods.length || asked.current)) return;
  const said = ministry.map(m => m.what + ' ' + m.why).join(' '),
    sp = askedPeriod(ministry.map(m => m.what).join('. '), today).periods;
  let want = [];
  const ty = +today.slice(0, 4);
  for (const p of asked.periods) {
    const y1 = +p.a.slice(0, 4),
      y2 = Math.min(+p.b.slice(0, 4), ty);
    if (y2 - y1 > 40) continue;
    for (let y = y1; y <= y2; y++) want.push(y);
  }
  want = [...new Set(want)].filter(
    y =>
      !covered.some(c => {
        const v = yearP(y);
        return (
          inside(v, c.p) ||
          (inside(c.p, v) &&
            (c.p.type === 'year' || c.p.type === 'day' || asked.periods.some(a => same(a, c.p))))
        );
      }) &&
      !new RegExp(`\\b${y}\\b`).test(said) &&
      !sp.some(p => p.a.slice(0, 4) <= `${y}` && p.b.slice(0, 4) >= `${y}`)
  );
  const last = [...covered].sort((a, b) => (a.p.b < b.p.b ? 1 : a.p.b > b.p.b ? -1 : 0))[0];
  const lk = last
    ? {
        value: last.f.show,
        unit: '',
        period: last.p.label,
        src: last.src,
        drs: byId[last.src].drs,
        date: byId[last.src].date
      }
    : null;
  if (lk) {
    lk.value =
      (last.f.value < 0 ? '-' : '') +
      last.f.raw +
      (last.f.scale !== 1 ? ' ' + (last.f.unit.match(/^\S+/) || [''])[0] : '');
    lk.unit =
      last.f.cls === 'money' ? 'Euro' : last.f.cls === 'percent' ? 'Prozent' : last.f.noun || '';
  }
  const src = last && byId[last.src],
    org = src ? dataOrigin(src.araw || src.a)[0] || null : null;
  if (want.length) {
    const rng = [];
    for (const y of want) {
      const r = rng.at(-1);
      if (r && r[1] === y - 1) r[1] = y;
      else rng.push([y, y]);
    }
    ministry.push({
      what: `Zahlen für ${rng.map(([a, b]) => (a === b ? a : `${a} bis ${b}`)).join(', ')}`,
      why: 'Danach wird gefragt; keine der früheren Antworten belegt diesen Zeitraum im Entwurf.',
      origin: org,
      last_known: lk,
      auto: true,
      problems: []
    });
  } else if (
    asked.current &&
    !covered.some(c => fits(c.p, { periods: [], current: true }, today)) &&
    !/aktuell|derzeit|neu(?:este|er) Stand|Stand heute|fortschreib/i.test(said)
  )
    ministry.push({
      what: 'Aktueller Stand',
      why: 'Gefragt ist der heutige Stand; die früheren Antworten sind älter.',
      origin: org,
      last_known: lk,
      auto: true,
      problems: []
    });
}
