// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

export function rng(seed) {
  let s = seed >>> 0 || 1;
  return () => {
    s ^= s << 13;
    s ^= s >>> 17;
    s ^= s << 5;
    return (s >>> 0) / 4294967296;
  };
}
/** Mean of v with a 95% interval, resampling whole clusters. */
export function bootstrap(rows, B = 5000) {
  const m = new Map();
  for (const { cluster, v } of rows) {
    const c = m.get(cluster) || [0, 0];
    c[0] += v;
    c[1]++;
    m.set(cluster, c);
  }
  const cs = [...m.values()],
    r = rng(7),
    out = [];
  for (let b = 0; b < B; b++) {
    let s = 0,
      n = 0;
    for (let i = 0; i < cs.length; i++) {
      const c = cs[(r() * cs.length) | 0];
      s += c[0];
      n += c[1];
    }
    out.push(s / n);
  }
  out.sort((a, b) => a - b);
  return {
    mean: rows.reduce((a, x) => a + x.v, 0) / rows.length,
    low: out[Math.floor(B * 0.025)],
    high: out[Math.floor(B * 0.975)]
  };
}
/** B against A in correctness; margin fixed before the run. A degenerate interval (no pair differs) is never enough. */
export function verdict({ low, high }, margin, clusters, discordant) {
  // Rule of three, over the articles and chats (questions of one are not independent), keeps "no difference seen in a few questions" from passing as proof.
  const floor = discordant === 0 ? -3 / clusters : low;
  if (Math.min(low, floor) > -margin) return 'NON-INFERIOR';
  if (high < -margin) return 'WORSE THAN THE MARGIN';
  return 'INCONCLUSIVE';
}
