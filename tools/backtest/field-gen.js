// Simulated DK Showdown field: each entrant optimizes our projections with his own noise
// (multiplicative, lognormal with a per-entrant sigma drawn from a mixture), standard rules.
const { optimizeLineup } = require(process.argv[2] + '/lib/dfs-optimizer.js');
function mulberry32(a) { return () => { a |= 0; a = (a + 0x6D2B79F5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
const normal = rng => { let u = 0; while (u === 0) u = rng(); return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * rng()); };
function genField(pool, n, { sigmas = [[1, 0.3]], seed = 11 } = {}) {
  const rng = mulberry32(seed); const out = new Map();
  for (let e = 0; e < n; e++) {
    let u = rng(), sig = sigmas[sigmas.length - 1][1];
    for (const [w, sg] of sigmas) { if (u < w) { sig = sg; break; } u -= w; }
    const p = pool.map(x => ({ ...x, points: Math.max(0.01, x.points * Math.exp(sig * normal(rng))) }));
    const l = optimizeLineup(p, {});
    if (!l) continue;
    const key = l.captain.id + '|' + l.flex.map(q => q.id).sort().join(',');
    const o = out.get(key) || { cpt: l.captain.id, flex: l.flex.map(q => q.id), n: 0 }; o.n++; out.set(key, o);
  }
  return [...out.values()];
}
module.exports = { genField, mulberry32 };
if (require.main === module) {
  const fs = require('fs');
  const S = JSON.parse(fs.readFileSync(process.argv[3]));
  const games = [['SF', 'LAC'], ['CHI', 'BUF'], ['DET', 'MIN']];
  const configs = JSON.parse(process.argv[4]);
  for (const cfg of configs) {
    const line = [];
    for (const [a, h] of games) {
      const s = S.find(x => x.season === 2026 && x.week === 15 && x.home === h && x.away === a);
      const f = genField(s.pool, 800, { sigmas: cfg });
      const tot = f.reduce((x, o) => x + o.n, 0);
      const cpt = {}; for (const o of f) cpt[o.cpt] = (cpt[o.cpt] || 0) + o.n;
      const cs = Object.values(cpt).sort((x, y) => y - x); const ls = f.map(o => o.n).sort((x, y) => y - x);
      line.push(`${a}@${h}: top cpt ${(100 * cs[0] / tot).toFixed(0)}% top3 ${(100 * (cs[0] + cs[1] + cs[2]) / tot).toFixed(0)}% top10 lineups ${(100 * ls.slice(0, 10).reduce((x, y) => x + y, 0) / tot).toFixed(1)}%`);
    }
    console.log(JSON.stringify(cfg), '|', line.join(' | '));
  }
}
