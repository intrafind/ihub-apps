// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Cuts the sources to what fits the prompt, and reads what the model answered.
 *
 * @module services/parliamentaryAnswers/draftText
 */
import { dataOrigin } from './conflicts.js';
import { askedPeriod } from './figureRules.js';
import { PRINT, cwords, deDate, norm, qText, sentences } from './figures.js';

const safe = s =>
  norm(s)
    .replace(PRINT, '')
    .replace(/<\/?\s*(?:quelle|frage|titel|vorbemerkung|quellen)\b[^>]*>/gi, ' ');
/** The part of a long answer that matters for the question; tables keep their head. */
export function excerpt(raw, q, cap) {
  const t = safe(raw).trim();
  if (t.length <= cap) return t;
  const L = t.split('\n');
  const W = new Set(cwords(q)),
    Y = new Set(qText(q).match(/\b20\d\d\b/g) || []);
  if (L.length < 4) {
    // no line breaks: cut into sentences
    const s = sentences(t).map(([a, b]) => t.slice(a, b));
    return pickBlocks(
      s.map(x => [x]),
      x => x.join(''),
      W,
      Y,
      cap,
      ' '
    );
  }
  const B = [];
  let b = [];
  for (const l of L) {
    b.push(l);
    if (b.length >= 14 || (/[.:]$/.test(l) && b.length >= 5)) {
      B.push(b);
      b = [];
    }
  }
  if (b.length) B.push(b);
  return pickBlocks(B, x => x.join('\n'), W, Y, cap, '\n');
}
function pickBlocks(B, j, W, Y, cap, sep) {
  const sc = B.map((b, i) => {
    const t = j(b),
      w = new Set(cwords(t));
    let s = 0;
    for (const x of W) if (w.has(x)) s++;
    for (const y of Y) if (t.includes(y)) s += 1;
    return { i, s: s + (i < 2 ? 100 : 0), n: t.length };
  });
  const use = new Set();
  let n = 0;
  for (const x of [...sc].sort((a, b) => b.s - a.s || a.i - b.i)) {
    if (n + x.n > cap && use.size) continue;
    use.add(x.i);
    n += x.n;
    const p = x.i - 1;
    if (
      p >= 0 &&
      !use.has(p) &&
      /^\S.{0,30}\s[\d.,\s–-]+$/m.test(B[x.i][0] || '') &&
      n + sc[p].n < cap
    ) {
      use.add(p);
      n += sc[p].n;
    }
  }
  let out = '',
    last = -1;
  for (const i of [...use].sort((a, b) => a - b)) {
    if (i !== last + 1 && last >= 0) out += sep + '[…]';
    out += (out ? sep : '') + j(B[i]);
    last = i;
  }
  return (last < B.length - 1 ? out + sep + '[…]' : out).slice(0, cap + 400);
}
// ───────────────────────────── parser ─────────────────────────────
function firstObject(t) {
  for (let i = t.indexOf('{'); i >= 0; i = t.indexOf('{', i + 1)) {
    let d = 0,
      s = false;
    for (let j = i; j < t.length; j++) {
      const c = t[j];
      if (s) {
        if (c === '\\') j++;
        else if (c === '"') s = false;
      } else if (c === '"') s = true;
      else if (c === '{') d++;
      else if (c === '}' && !--d) {
        const x = t.slice(i, j + 1);
        if (/"(?:sentences|status|ministry)"/.test(x)) return x;
        break;
      }
    }
  }
  const i = t.indexOf('{');
  return i < 0 ? null : t.slice(i);
}
function tolerant(x) {
  const T = [
    y => y,
    y => y.replace(/,\s*(?=[}\]])/g, ''),
    y => fixStrings(y.replace(/,\s*(?=[}\]])/g, '')),
    y => close(fixStrings(y))
  ];
  for (const f of T) {
    try {
      return JSON.parse(f(x));
    } catch {
      /* next */
    }
  }
  return null;
}
/** Raw line breaks and unescaped quotation marks inside strings. */
function fixStrings(x) {
  let o = '',
    s = false;
  for (let i = 0; i < x.length; i++) {
    const c = x[i];
    if (!s) {
      if (c === '"') s = true;
      o += c;
      continue;
    }
    if (c === '\\') {
      const n = x[i + 1];
      o += /["\\/bfnrtu]/.test(n || '') ? c + n : '\\\\' + (n ?? '');
      i++;
    } else if (c === '\n') o += '\\n';
    else if (c === '\r') continue;
    else if (c === '\t') o += '\\t';
    else if (c === '"') {
      if (
        /^\s*(?:[,}\]:]|$)/.test(x.slice(i + 1, i + 40)) &&
        !/^\s*,\s*(?!["{[\]}\-\d]|null|true|false)/.test(x.slice(i + 1, i + 40))
      ) {
        s = false;
        o += c;
      } else o += '\\"';
    } else o += c;
  }
  return o;
}
/** A reply that was cut off: keep the complete elements. */
function close(x) {
  for (let cut = x.length, k = 0; k < 400 && cut > 20; k++) {
    const st = [];
    let s = false;
    const y = x.slice(0, cut);
    for (let i = 0; i < y.length; i++) {
      const c = y[i];
      if (s) {
        if (c === '\\') i++;
        else if (c === '"') s = false;
      } else if (c === '"') s = true;
      else if (c === '{' || c === '[') st.push(c);
      else if (c === '}' || c === ']') st.pop();
    }
    const z =
      y.replace(/,\s*$/, '') +
      (s ? '"' : '') +
      st
        .reverse()
        .map(c => (c === '{' ? '}' : ']'))
        .join('');
    if (!s)
      try {
        JSON.parse(z);
        return z;
      } catch {
        /* shorter */
      }
    cut = Math.max(x.lastIndexOf('}', cut - 1), x.lastIndexOf(']', cut - 1)) + (k ? 0 : 1);
  }
  return x;
}
const arr = x => (Array.isArray(x) ? x : x == null || x === '' ? [] : [x]);
const str = x => (x == null ? '' : typeof x === 'object' ? '' : String(x).trim());
const srcIds = x => arr(x).flatMap(s => String(s).match(/S\d+/g) || []);
export function parseDraft(modelText) {
  const t = String(modelText ?? '')
      .replace(/^\ufeff/, '')
      .replace(/```(?:json|JSON)?/g, ''),
    x = firstObject(t),
    d = x && tolerant(x);
  if (!d || typeof d !== 'object' || !('sentences' in d || 'ministry' in d || 'status' in d))
    throw Object.assign(new Error('The answer holds no readable draft'), {
      code: 'DRAFT_UNREADABLE'
    });
  const side = o => ({ text: str(o?.text), src: srcIds(o?.src)[0] || '', period: str(o?.period) }),
    nul = s => (/^(?:null|keine|-|–|unbekannt)?$/i.test(s) ? null : s);
  const lk = o =>
    o && typeof o === 'object' && str(o.value)
      ? {
          value: str(o.value),
          unit: str(o.unit),
          period: str(o.period),
          src: srcIds(o.src)[0] || ''
        }
      : null;
  return {
    status: ['beantwortbar', 'teilweise', 'nur_ressort'].includes(d.status)
      ? d.status
      : 'teilweise',
    sentences: arr(d.sentences)
      .map(s =>
        typeof s === 'string'
          ? { text: s, src: [], quote: [], calc: null }
          : {
              text: str(s?.text).replace(/(?<=[\p{L}\d.])\*+(?!\p{L})/gu, ''),
              src: [...new Set(srcIds(s?.src))],
              quote: arr(s?.quote).map(str).filter(Boolean),
              calc:
                s?.calc && s.calc.op
                  ? { op: str(s.calc.op), parts: arr(s.calc.parts).map(str) }
                  : null
            }
      )
      .filter(s => s.text),
    figures: arr(d.figures)
      .filter(f => f && typeof f === 'object')
      .map(f => ({
        label: str(f.label),
        value: str(f.value),
        unit: str(f.unit),
        period: str(f.period),
        src: srcIds(f.src)[0] || '',
        quote: str(arr(f.quote)[0])
      })),
    ministry: arr(d.ministry).map(m =>
      typeof m === 'string'
        ? { what: m, why: '', origin: null, last_known: null }
        : {
            what: str(m?.what),
            why: str(m?.why),
            origin: nul(str(m?.origin)),
            last_known: lk(m?.last_known)
          }
    ),
    conflicts: arr(d.conflicts)
      .filter(c => c && c.a && c.b)
      .map(c => ({
        topic: str(c.topic),
        a: side(c.a),
        b: side(c.b),
        kind: ['widerspruch', 'neuer_stand', 'andere_abgrenzung'].includes(c.kind)
          ? c.kind
          : 'andere_abgrenzung',
        why: str(c.why)
      })),
    reuse:
      d.reuse && srcIds(d.reuse.src)[0]
        ? {
            src: srcIds(d.reuse.src)[0],
            fit: ['gleiche_frage', 'aehnliche_frage', 'nur_thema'].includes(d.reuse.fit)
              ? d.reuse.fit
              : 'nur_thema'
          }
        : null
  };
}

/** The most characters of all earlier answers together that one draft reads. */
const MATERIAL_CHARS = 42_000;

/** A value as an attribute of a source: one line, no straight quotation mark. */
const attribute = value => safe(value).replace(/"/g, '„').replace(/\s+/g, ' ').trim();

/**
 * What the model reads to draft one answer: the question and the earlier
 * answers, the best with the most room.
 *
 * @param {Object} params
 * @param {{n: number, text: string}} params.question
 * @param {{title: string, intro: string, today: string}} params.inquiry
 * @param {Array<Object>} params.sources
 * @returns {string}
 */
export function materialOf({ question, inquiry, sources }) {
  const asked = askedPeriod(question, inquiry.today);
  const shares = sources.map((_, index) => (index === 0 ? 2.2 : index < 3 ? 1.4 : 1));
  const total = shares.reduce((sum, share) => sum + share, 0);
  let left = MATERIAL_CHARS;
  const blocks = sources.map((source, index) => {
    const room = Math.floor((MATERIAL_CHARS * shares[index]) / total);
    const text = excerpt(source.araw, question.text, Math.max(1500, Math.min(left, room)));
    left -= text.length;
    const origin = dataOrigin(source.araw).slice(0, 3).join('; ');
    const attributes = [
      `id="${source.id}"`,
      source.drs && `drucksache="${attribute(source.drs)}"`,
      source.n && `frage="${attribute(source.n)}"`,
      `datum="${deDate(source.date)}"`,
      `titel="${attribute(source.title)}"`,
      origin && `herkunft_der_zahlen="${attribute(origin)}"`
    ].filter(Boolean);
    const earlier = source.q ? `FRAGE: ${excerpt(source.q, question.text, 1400)}\n` : '';
    return `<quelle ${attributes.join(' ')}>\n${earlier}ANTWORT:\n${text}\n</quelle>`;
  });
  const period = asked.label || 'keiner genannt';
  const current = asked.current && asked.periods.length > 0 ? ' (und aktueller Stand)' : '';
  return [
    `Heute ist der ${deDate(inquiry.today)}.`,
    inquiry.title && `<titel>${safe(inquiry.title)}</titel>`,
    inquiry.intro && `<vorbemerkung>${safe(inquiry.intro)}</vorbemerkung>`,
    `<frage>\n${question.n}. ${safe(question.text)}\n</frage>`,
    `Gefragter Zeitraum laut Frage: ${period}${current}.`,
    `<quellen>\n${blocks.join('\n\n') || '(keine frühere Antwort gefunden)'}\n</quellen>`
  ]
    .filter(Boolean)
    .join('\n');
}
