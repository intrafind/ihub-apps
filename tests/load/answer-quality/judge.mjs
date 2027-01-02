// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

// Blind judging of the answers of collect.mjs; the rules are in judging.md.
// node judge.mjs pack   OUT.json answers.jsonl
// node judge.mjs sheets OUT.json pairs.jsonl DIR    writes DIR/pass1-01.txt ..., DIR/pass2-01.txt ...
// node judge.mjs score  OUT.json pairs.jsonl DIR    needs DIR/pass?-??.verdict.txt; prints and writes result.txt
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { bootstrap, verdict } from './stats.mjs';
const [, , cmd, outFile, ...rest] = process.argv,
  sha = t => crypto.createHash('sha256').update(t).digest('hex'),
  bit = t => parseInt(sha(t).slice(0, 2), 16) % 2,
  questionHash = r => sha(JSON.stringify([r.question, r.knownAnswer, r.history]));
const MARGIN = 0.05,
  PER_SHEET = 30;
// No usable known answer; chosen from question, chat and known answer alone, before any answer existed.
const UNUSABLE = [
  15, 23, 25, 35, 55, 57, 66, 87, 88, 117, 119, 141, 148, 150, 158, 170, 191, 192, 200, 215, 222
];
// Which answer is x and which is y follows from the question's id, so the sheets show no version.
if (cmd === 'pack') {
  const answers = fs
    .readFileSync(rest[0], 'utf8')
    .split('\n')
    .filter(Boolean)
    .map(l => JSON.parse(l));
  const pairs = {},
    questions = {};
  for (const r of answers) {
    const label = (r.version === 'current') !== Boolean(bit('return ' + r.id)) ? 'x' : 'y';
    (pairs[sha(r.id).slice(0, 10)] ||= {})[label] =
      r.text + (r.finishReason === 'length' ? ' [cut off]' : '');
    questions[sha(r.id).slice(0, 10)] = questionHash(r);
  }
  const stats = Object.fromEntries(
    ['current', 'passages'].map(v => {
      const l = answers.filter(r => r.version === v);
      const avg = f => Math.round(l.reduce((sum, r) => sum + f(r), 0) / l.length);
      return [
        v,
        {
          promptTokens: avg(r => r.usage?.prompt_tokens || 0),
          answerTokens: avg(r => r.usage?.completion_tokens || 0),
          ms: avg(r => r.ms)
        }
      ];
    })
  );
  fs.writeFileSync(
    outFile,
    JSON.stringify({
      promptHash: answers[0].promptHash,
      model: answers[0].model,
      answers: answers.length,
      stats,
      questions,
      pairs
    })
  );
  console.log(`${answers.length} answers, model ${answers[0].model}`);
  process.exit();
}
const [pairsFile, dir] = rest,
  data = JSON.parse(fs.readFileSync(outFile)),
  all = fs
    .readFileSync(pairsFile, 'utf8')
    .trim()
    .split('\n')
    .map(l => JSON.parse(l));
if (all[0].promptHash !== data.promptHash)
  console.log(
    'NOTE: the prompts differ from the pairs file (another checkout); questions are matched by id.'
  );
// An id can stand for another question after a change of the seed or the data.
for (const r of all) {
  const asked = data.questions?.[sha(r.id).slice(0, 10)];
  if (asked && asked !== questionHash(r))
    throw new Error(`${r.id}: the answers belong to another question than the pairs file`);
}
const rows = all
  .filter((_, i) => !UNUSABLE.includes(i))
  .map(r => ({ ...r, a: data.pairs[sha(r.id).slice(0, 10)] }))
  .filter(r => r.a?.x !== undefined && r.a?.y !== undefined);
const german = r => r.set.startsWith('german');
// Hidden controls: the known answer against a known answer from elsewhere.
const pool = rows.filter(german),
  controls = pool
    .filter((_, i) => i % 9 === 0)
    .map((r, i) => {
      let k = (i * 9 + 37) % pool.length;
      if (pool.every(other => other.topic === r.topic))
        throw new Error('The controls need answered German questions of at least two articles');
      while (pool[k].topic === r.topic) k = (k + 1) % pool.length;
      return {
        ...r,
        id: 'control ' + r.id,
        control: true,
        a: { x: r.knownAnswer, y: pool[k].knownAnswer }
      };
    });
const items = [...rows, ...controls],
  order = p =>
    [...items].sort((a, b) => (sha(`pass ${p} ${a.id}`) < sha(`pass ${p} ${b.id}`) ? -1 : 1)),
  firstIsX = (r, p) => Boolean(bit('side ' + r.id)) !== (p === 2);
const name = (p, i) => `pass${p}-${String(Math.floor(i / PER_SHEET) + 1).padStart(2, '0')}`;
if (cmd === 'sheets') {
  fs.mkdirSync(dir, { recursive: true });
  let n = 0;
  const rubric = fs
    .readFileSync(path.join(import.meta.dirname, 'judging.md'), 'utf8')
    .split('<!-- rubric -->')[1]
    .trim();
  for (const p of [1, 2]) {
    const o = order(p);
    for (let s = 0; s < o.length; s += PER_SHEET) {
      n++;
      fs.writeFileSync(
        path.join(dir, name(p, s) + '.txt'),
        rubric +
          '\n\n' +
          o
            .slice(s, s + PER_SHEET)
            .map(
              (r, i) =>
                `=== ${s + i + 1}\nCHAT BEFORE: ${
                  r.history
                    .slice(-4)
                    .map(m => `${m.role}: ${m.content.slice(0, 300)}`)
                    .join(' / ') || '(none)'
                }\nQUESTION: ${r.question}\nKNOWN ANSWER: ${r.knownAnswer}\nSOURCE TEXT: ${r.evidence.join(' ').slice(0, 900)}\n--- ANSWER 1\n${r.a[firstIsX(r, p) ? 'x' : 'y'] || '(empty)'}\n--- ANSWER 2\n${r.a[firstIsX(r, p) ? 'y' : 'x'] || '(empty)'}`
            )
            .join('\n\n') +
          '\n'
      );
    }
  }
  console.log(`${rows.length} questions and ${controls.length} controls, ${n} sheets in ${dir}`);
  process.exit();
}
const got = new Map(items.map(r => [r.id, {}]));
for (const p of [1, 2]) {
  const o = order(p);
  for (let s = 0; s < o.length; s += PER_SHEET) {
    const seen = new Set();
    for (const m of fs
      .readFileSync(path.join(dir, name(p, s) + '.verdict.txt'), 'utf8')
      .matchAll(/^\s*(\d+)\s*\|\s*([01])\s+([01])\s*\|\s*([12=])/gm)) {
      const r = o[m[1] - 1],
        f = firstIsX(r, p);
      seen.add(+m[1]);
      got.get(r.id)[p] = {
        x: +m[f ? 2 : 3],
        y: +m[f ? 3 : 2],
        pref: m[4] === '=' ? '=' : (m[4] === '1') === f ? 'x' : 'y'
      };
    }
    const want = Math.min(PER_SHEET, o.length - s);
    if (seen.size !== want) throw new Error(`${name(p, s)}: ${seen.size} of ${want} verdicts`);
  }
}
const good = controls.flatMap(r => [1, 2].map(p => got.get(r.id)[p])),
  okGood = good.filter(v => v.x === 1).length,
  okBad = good.filter(v => v.y === 0).length,
  reliable = good.length > 0 && okGood >= 0.9 * good.length && okBad >= 0.9 * good.length;
const curIsX = r => !bit('return ' + r.id),
  side = (r, v) => ((v === 'current') === curIsX(r) ? 'x' : 'y'),
  mean = l => l.reduce((a, b) => a + b, 0) / l.length,
  P = x => (100 * x).toFixed(1);
const words = t => t.toLowerCase().match(/[\p{L}\p{N}]+/gu) || [],
  recall = (known, text) => {
    const w = new Set(words(text)),
      k = [...new Set(words(known))];
    return k.length ? k.filter(x => w.has(x)).length / k.length : 0;
  };
const d = rows.map(r => {
  const g = got.get(r.id),
    same = r.a.x === r.a.y,
    c = v => mean([1, 2].map(p => (same ? (g[p].x + g[p].y) / 2 : g[p][side(r, v)]))),
    cur = c('current'),
    pas = c('passages'),
    stable = g[1].pref === g[2].pref ? g[1].pref : '=';
  return {
    cluster: r.topic,
    set: r.set,
    cur,
    pas,
    v: pas - cur,
    pref: same || stable === '=' ? 0.5 : stable === side(r, 'passages') ? 1 : 0,
    agree: same || (g[1].x === g[2].x && g[1].y === g[2].y),
    auto: german(r)
      ? [
          recall(r.knownAnswer, r.a[side(r, 'current')]) >= 0.7,
          recall(r.knownAnswer, r.a[side(r, 'passages')]) >= 0.7
        ]
      : null,
    sent: r.sent
  };
});
const ci = bootstrap(d),
  pr = bootstrap(d.map(x => ({ cluster: x.cluster, v: x.pref }))),
  au = d.filter(x => x.auto),
  auto = bootstrap(au.map(x => ({ cluster: x.cluster, v: x.auto[1] - x.auto[0] }))),
  disc = d.filter(x => x.v).length,
  cnt = v => d.filter(x => x.pref === v).length;
const opposed = (ci.low > 0 && auto.high < 0) || (ci.high < 0 && auto.low > 0),
  clusters = new Set(d.map(x => x.cluster)).size,
  conclusion = !reliable
    ? 'NONE, the judge fails its controls or has none'
    : opposed
      ? 'NONE, the automatic check clearly points the other way'
      : verdict(ci, MARGIN, clusters, disc);
const line = (l, t) =>
  `  ${t}: ${l.length} questions, current ${P(mean(l.map(x => x.cur)))} %, passages ${P(mean(l.map(x => x.pas)))} %`;
const txt = [
  `Model ${data.model}; ${d.length} questions judged twice, ${all.length - UNUSABLE.length - rows.length} without both answers, ${UNUSABLE.length} excluded beforehand`,
  `Correct: current ${P(mean(d.map(x => x.cur)))} %, passages ${P(mean(d.map(x => x.pas)))} %; difference ${P(ci.mean)} points, 95% interval ${P(ci.low)} to ${P(ci.high)}; ${disc} questions differ`,
  ...[...new Set(d.map(x => x.set))].map(s =>
    line(
      d.filter(x => x.set === s),
      s
    )
  ),
  `Preferred in both orders: passages ${cnt(1)}, current ${cnt(0)}, no stable preference ${cnt(0.5)}; share for passages ${P(pr.mean)} % [${P(pr.low)}-${P(pr.high)}]`,
  `Automatic check, German questions (at least 70 % of the known answer's words): current ${P(mean(au.map(x => +x.auto[0])))} %, passages ${P(mean(au.map(x => +x.auto[1])))} %; difference ${P(auto.mean)} [${P(auto.low)} to ${P(auto.high)}]`,
  `Judge: known answers accepted ${okGood}/${good.length}, foreign answers rejected ${okBad}/${good.length}; the two passes agree on ${d.filter(x => x.agree).length}/${d.length}`,
  `Means per answer: ${JSON.stringify(data.stats)}`,
  `VERDICT at the margin of ${P(MARGIN)} points: ${conclusion}`
].join('\n');
fs.writeFileSync(path.join(dir, 'result.txt'), txt + '\n');
console.log(txt);
