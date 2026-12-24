// Field-simulation backtest. usage: node field-bt.js <repo> <slates.json> <from> <to> <out.json>
const [repo, file, from, to, outFile] = process.argv.slice(2);
const fs = require('fs');
const { simLineups, simulate, choleskyFor, CORRELATION, mulberry32 } = require(repo + '/lib/dfs-sim.js');
const { optimizeLineup, optimizeLineups } = require(repo + '/lib/dfs-optimizer.js');
const { genField } = require('./field-gen.js');
const slates = JSON.parse(fs.readFileSync(file)).slice(Number(from), Number(to));
const N = 50000, FEE = 3, POOL = 0.85 * N * FEE, COUNT = 20, SIGMA = [[1, 0.5]];
// Payout by finishing place (DK-style, top-heavy; about 23% of the field paid).
const TIERS = [[1, 1, 0.10], [2, 2, 0.05], [3, 3, 0.03], [4, 5, 0.015], [6, 10, 0.008], [11, 25, 0.003], [26, 100, 0.0008], [101, 500, 0.00022], [501, 2500, 0.00006]];
let paid = TIERS.reduce((x, [a, b, f]) => x + (b - a + 1) * f * POOL, 0);
const MINCASH = 2 * FEE, cashTo = Math.min(Math.floor(N * 0.23), 2500 + Math.floor((POOL - paid) / MINCASH));
const payAt = r => { for (const [a, b, f] of TIERS) if (r >= a && r <= b) return f * POOL; return r <= cashTo ? MINCASH : 0; };
const payBlock = (first, size) => { let s = 0; for (let r = first; r < first + size; r++) s += payAt(r); return s / size; };
const key = l => l.captain.id + '|' + l.flex.map(p => p.id).sort().join(',');
const scoreOf = (cpt, flex, val) => 1.5 * val(cpt) + flex.reduce((x, p) => x + val(p), 0);

// Candidates like lib/dfs-sim.js: the best allowed-captain lineup in each of 150 simulated games + the optimizer's.
function candidates(pool, rng) {
  const usable = pool.filter(p => p.points > 0);
  const L = choleskyFor(usable, CORRELATION), idx = new Map(usable.map((p, i) => [p.id, i]));
  const top = new Set(usable.filter(p => !['K', 'DST'].includes(p.pos)).sort((a, b) => b.points - a.points).slice(0, 4).map(p => p.id));
  const c = new Map();
  for (const l of optimizeLineups(usable, { count: COUNT, maxExposure: 0.35, noCaptainPositions: ['K', 'DST'], captainTopN: 4 })) c.set(key(l), { cpt: l.captain.id, flex: l.flex.map(p => p.id) });
  for (const d of simulate(usable, L, 150, rng)) {
    const w = usable.map((p, i) => ({ ...p, points: Math.max(d[i], 0.01) }));
    let best = null;
    for (const cp of w.filter(p => top.has(p.id))) { const l = optimizeLineup(w, { captainLockId: cp.id }); if (l && (!best || l.totalPoints > best.totalPoints)) best = l; }
    if (best) c.set(key(best), { cpt: best.captain.id, flex: best.flex.map(p => p.id) });
  }
  return { list: [...c.values()], usable, L, idx };
}
// Greedy pick of COUNT lineups maximizing summed per-world value, exposure cap rising if short, min 2 unique.
function pick(list, value, worlds) {
  const chosen = [], exp = {}, taken = new Set(), got = new Float64Array(worlds);
  for (let cap = 7; chosen.length < COUNT && cap <= COUNT; cap += 3) {
    while (chosen.length < COUNT) {
      let bi = -1, bg = -1;
      for (let i = 0; i < list.length; i++) {
        if (taken.has(i)) continue;
        const ids = [list[i].cpt, ...list[i].flex];
        if (ids.some(id => (exp[id] || 0) >= cap)) continue;
        if (chosen.some(j => ids.filter(id => [list[j].cpt, ...list[j].flex].includes(id)).length > 4)) continue;
        let g = 0; const v = value[i]; for (let s = 0; s < worlds; s++) if (v[s] > got[s]) g += v[s] - got[s];
        if (g > bg) { bg = g; bi = i; }
      }
      if (bi < 0) break;
      taken.add(bi); chosen.push(bi); for (let s = 0; s < worlds; s++) got[s] = Math.max(got[s], value[bi][s]);
      for (const id of [list[bi].cpt, ...list[bi].flex]) exp[id] = (exp[id] || 0) + 1;
    }
  }
  return chosen.map(i => list[i]);
}
const out = [];
slates.forEach((s, si) => {
  const actual = new Map(s.pool.map(p => [p.id, p.actual]));
  const act = id => actual.get(id) ?? 0;
  // The real field (hidden from the strategies): 800 entrants standing for N.
  const field = genField(s.pool, 800, { sigmas: SIGMA, seed: 1000 + si });
  const fScores = field.map(o => ({ pts: scoreOf(o.cpt, o.flex, act), copies: o.n * N / 800, key: o.cpt + '|' + [...o.flex].sort().join(',') }));
  fScores.sort((a, b) => b.pts - a.pts);
  const fieldCopies = new Map(fScores.map(f => [f.key, f.copies]));
  const result = (lineups) => {
    let pay = 0, best = 0, win = 0, top01 = 0, top1 = 0, cash = 0, copies = 0;
    for (const l of lineups) {
      const pts = scoreOf(l.cpt, l.flex, act); best = Math.max(best, pts);
      let higher = 0, tied = 0; for (const f of fScores) { if (f.pts > pts + 1e-9) higher += f.copies; else if (Math.abs(f.pts - pts) < 1e-9) tied += f.copies; }
      const same = fieldCopies.get(l.cpt + '|' + [...l.flex].sort().join(',')) || 0; copies += same;
      const first = Math.round(higher) + 1, size = Math.max(1, Math.round(tied) + 1);
      pay += payBlock(first, size);
      if (first === 1) win += 1 / size; if (first <= N * 0.001) top01++; if (first <= N * 0.01) top1++; if (first <= cashTo) cash++;
    }
    return { pay, roi: pay / (COUNT * FEE) - 1, best, win, top01, top1, cash, copies: copies / lineups.length };
  };
  const rng = mulberry32(77 + si);
  const ourErr = mulberry32(9000 + si); const nrm = () => { let u = 0; while (u === 0) u = ourErr(); return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * ourErr()); };
  const OURSIG = Number(process.env.OURSIG || 0);
  const ours = s.pool.map(p => ({ ...p, points: Math.max(0.01, p.points * Math.exp(OURSIG * nrm())) }));
  // A: the current builder.
  const A = simLineups(ours, { count: COUNT, maxExposure: 0.35, noCaptainPositions: ['K', 'DST'], captainTopN: 4, minUnique: 2 }).map(l => ({ cpt: l.captain.id, flex: l.flex.map(p => p.id) }));
  // B / C: the strategy's own estimate of the field (different seed, 400 entrants) and fresh simulated games.
  const est = genField(ours, 400, { sigmas: SIGMA, seed: 5000 + si });
  const estN = est.reduce((x, o) => x + o.n, 0);
  const cptOwn = {}, flexOwn = {}; for (const o of est) { cptOwn[o.cpt] = (cptOwn[o.cpt] || 0) + o.n / estN; for (const f of o.flex) flexOwn[f] = (flexOwn[f] || 0) + o.n / estN; }
  const { list, usable, L, idx } = candidates(ours, rng);
  const W = 1000, worlds = simulate(usable, L, W, rng);
  const val = (id, w) => (idx.has(id) ? worlds[w][idx.get(id)] : 0);
  const estCopies = list.map(c => { const k = c.cpt + '|' + [...c.flex].sort().join(','); const inEst = est.find(o => o.cpt + '|' + [...o.flex].sort().join(',') === k); return inEst ? inEst.n * N / estN : N * (cptOwn[c.cpt] || 0) * c.flex.reduce((x, f) => x * (flexOwn[f] || 0), 1); });
  const candScore = list.map(c => Float64Array.from({ length: W }, (_, w) => 1.5 * val(c.cpt, w) + c.flex.reduce((x, f) => x + val(f, w), 0)));
  const bestPer = Float64Array.from({ length: W }, (_, w) => Math.max(...candScore.map(v => v[w])));
  const fieldMax = Float64Array.from({ length: W }, (_, w) => Math.max(...est.map(o => 1.5 * val(o.cpt, w) + o.flex.reduce((x, f) => x + val(f, w), 0))));
  // B: near-top coverage, discounted by predicted copies.
  const B = pick(list, candScore.map((v, i) => Float64Array.from(v, (x, w) => (x >= 0.95 * bestPer[w] ? 1 / (1 + estCopies[i]) : 0))), W);
  // C: contest simulation: a lineup is worth something in a simulated game only if it beats the estimated field's best, split with its predicted copies.
  const C = pick(list, candScore.map((v, i) => Float64Array.from(v, (x, w) => (x >= fieldMax[w] ? 1 / (1 + estCopies[i]) : 0))), W);
  out.push({ season: s.season, week: s.week, game: s.away + '@' + s.home, A: result(A), B: result(B), C: result(C) });
  console.error(si, (out[out.length - 1].A.roi).toFixed(2), (out[out.length - 1].B.roi).toFixed(2), (out[out.length - 1].C.roi).toFixed(2));
});
fs.writeFileSync(outFile, JSON.stringify(out));
