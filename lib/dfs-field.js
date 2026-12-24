// lib/dfs-field.js — an estimate of the contest field for a DK Showdown slate: projected ownership
// and how many copies of a lineup the field is likely to have.
//
// Each simulated entrant builds the optimal lineup from our projections with his own noise
// (lognormal, sigma 0.5 on every player). On three real contests (2026 wk 15: SF@LAC 78,896
// entries, CHI@BUF 19,672, DET@MIN 59,187) that reproduced the field's shape: top captain 20-36%
// (real 21-32%), top three captains ~50-70% (real 52-58%), the ten most common lineups 3-7% of
// entries (real 3.5-6%). The owner's lineups had 11-33 copies each in those fields, which is why
// the builder now discounts lineups the field is likely to share (see lib/dfs-sim.js).

const { optimizeLineup } = require('./dfs-optimizer.js');

const SIGMA = 0.5;
const ENTRANTS = 250;
const cache = new Map(); // same pool + projections → same estimate (warm function instances)

function mulberry32(a) { return () => { a |= 0; a = (a + 0x6D2B79F5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
const normal = rng => { let u = 0; while (u === 0) u = rng(); return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * rng()); };
const lineupKey = (cptId, flexIds) => cptId + '|' + [...flexIds].sort().join(',');

// pool: projected players (id, points, salary, pos, team). Returns { cptOwn, flexOwn, own, copies }.
function estimateField(pool, { entrants = ENTRANTS, sigma = SIGMA, seed = 11 } = {}) {
  const usable = pool.filter(p => p.points > 0);
  const sig = usable.map(p => `${p.id}:${p.points.toFixed(2)}:${p.salary}`).sort().join(';') + `|${entrants}|${sigma}`;
  if (cache.has(sig)) return cache.get(sig);
  const rng = mulberry32(seed);
  const counts = new Map(), cpt = {}, flex = {};
  let n = 0;
  for (let e = 0; e < entrants; e++) {
    const noisy = usable.map(p => ({ ...p, points: Math.max(0.01, p.points * Math.exp(sigma * normal(rng))) }));
    const l = optimizeLineup(noisy, {});
    if (!l) continue;
    n++;
    const k = lineupKey(l.captain.id, l.flex.map(p => p.id));
    counts.set(k, (counts.get(k) || 0) + 1);
    cpt[l.captain.id] = (cpt[l.captain.id] || 0) + 1;
    for (const p of l.flex) flex[p.id] = (flex[p.id] || 0) + 1;
  }
  const frac = o => Object.fromEntries(Object.entries(o).map(([id, c]) => [id, c / Math.max(n, 1)]));
  const cptOwn = frac(cpt), flexOwn = frac(flex);
  const own = {};
  for (const p of usable) own[p.id] = (cptOwn[p.id] || 0) + (flexOwn[p.id] || 0);
  // Expected copies of a lineup in a field of `contestSize`: its share in the simulated field when it
  // shows up there, otherwise captain share × each flex share (a floor for rarer builds).
  const copies = (cptId, flexIds, contestSize) => {
    const c = counts.get(lineupKey(cptId, flexIds));
    if (c) return (c / n) * contestSize;
    return contestSize * (cptOwn[cptId] || 0) * flexIds.reduce((x, id) => x * (flexOwn[id] || 0), 1);
  };
  const out = { cptOwn, flexOwn, own, copies, entrants: n };
  if (cache.size > 50) cache.clear();
  cache.set(sig, out);
  return out;
}

module.exports = { estimateField, lineupKey };
