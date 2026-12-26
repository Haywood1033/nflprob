// Rebuilt team model vs the closing line. Params tuned on 2019-2022, judged on 2023-2026.
const { load } = require('./data.js'), { ratings, qbFeature } = require('./model.js');
const D = load();
const P = JSON.parse(process.argv[2] || '{"decay":0.9,"prior":0.3,"lambdaE":2,"lambdaP":2}');
const cache = new Map();
const R = (s, w) => { const k = s + '|' + w; if (!cache.has(k)) cache.set(k, ratings(D.obs, s, w, P)); return cache.get(k); };
const rows = [];
for (const g of D.games) {
  if (g.season < 2019 || g.spread == null || g.total == null) continue;
  const r = R(g.season, g.week);
  const get = (x, t) => x[t] ?? 0;
  const eH = get(r.e.O, g.home) + get(r.e.A, g.away), eA = get(r.e.O, g.away) + get(r.e.A, g.home);
  const pH = get(r.p.O, g.home) + get(r.p.A, g.away), pA = get(r.p.O, g.away) + get(r.p.A, g.home);
  const qH = qbFeature(D.qb, g.season, g.week, g.home, g.hQbId), qA = qbFeature(D.qb, g.season, g.week, g.away, g.aQbId);
  const rest = Math.max(-7, Math.min(7, (g.hRest ?? 7) - (g.aRest ?? 7)));
  const windy = g.roof === 'outdoors' && (g.wind ?? 0) >= 15 ? 1 : 0, dome = /dome|closed/.test(g.roof) ? 1 : 0;
  rows.push({ g, season: g.season, week: g.week,
    xm: [1, eH - eA, pH - pA, g.neutral ? 0 : 1, qH - qA, rest],
    xt: [1, eH + eA, pH + pA, windy, qH + qA, dome],
    margin: g.hs - g.as, totalPts: g.hs + g.as, vM: g.spread, vT: g.total });
}
function ols(X, y, ridge = 1e-6) { const k = X[0].length, A = Array.from({ length: k }, () => Array(k).fill(0)), b = Array(k).fill(0);
  X.forEach((x, i) => { for (let a = 0; a < k; a++) { b[a] += x[a] * y[i]; for (let c = 0; c < k; c++) A[a][c] += x[a] * x[c]; } }); for (let a = 1; a < k; a++) A[a][a] += ridge;
  for (let i = 0; i < k; i++) { let p = i; for (let j = i + 1; j < k; j++) if (Math.abs(A[j][i]) > Math.abs(A[p][i])) p = j; [A[i], A[p]] = [A[p], A[i]]; [b[i], b[p]] = [b[p], b[i]];
    for (let j = i + 1; j < k; j++) { const f = A[j][i] / A[i][i]; for (let c = i; c < k; c++) A[j][c] -= f * A[i][c]; b[j] -= f * b[i]; } }
  const x = Array(k).fill(0); for (let i = k - 1; i >= 0; i--) { let s = b[i]; for (let c = i + 1; c < k; c++) s -= A[i][c] * x[c]; x[i] = s / A[i][i]; } return x; }
const dot = (a, b) => a.reduce((s, v, i) => s + v * b[i], 0);
// rolling origin: each test season fit on all earlier seasons (from 2019)
const out = [];
for (const test of [2021, 2022, 2023, 2024, 2025, 2026]) {
  const tr = rows.filter(r => r.season < test), te = rows.filter(r => r.season === test);
  const bm = ols(tr.map(r => r.xm), tr.map(r => r.margin)), bt = ols(tr.map(r => r.xt), tr.map(r => r.totalPts));
  for (const r of te) out.push({ ...r, mM: dot(bm, r.xm), mT: dot(bt, r.xt), bm });
}
const mae = (A, f) => (A.reduce((s, x) => s + Math.abs(f(x)), 0) / A.length);
const ats = (A, lo) => { const B = A.filter(x => Math.abs(x.mM - x.vM) >= lo && x.margin !== x.vM); const w = B.filter(x => Math.sign(x.mM - x.vM) === Math.sign(x.margin - x.vM)).length; return [w, B.length]; };
const ou = (A, lo) => { const B = A.filter(x => Math.abs(x.mT - x.vT) >= lo && x.totalPts !== x.vT); const w = B.filter(x => Math.sign(x.mT - x.vT) === Math.sign(x.totalPts - x.vT)).length; return [w, B.length]; };
const report = (label, A) => {
  const f = ([w, n]) => `${w}/${n} ${(n ? w / n * 100 : 0).toFixed(1)}%`;
  console.log(`${label.padEnd(10)} n=${A.length} margin MAE model ${mae(A, x => x.mM - x.margin).toFixed(2)} vegas ${mae(A, x => x.vM - x.margin).toFixed(2)} | total model ${mae(A, x => x.mT - x.totalPts).toFixed(2)} vegas ${mae(A, x => x.vT - x.totalPts).toFixed(2)} | ATS 0+ ${f(ats(A, 0))} 2+ ${f(ats(A, 2))} 3+ ${f(ats(A, 3))} 5+ ${f(ats(A, 5))} | O/U 2+ ${f(ou(A, 2))} 4+ ${f(ou(A, 4))}`);
};
report('2021-22', out.filter(x => x.season <= 2022));
report('2023-26', out.filter(x => x.season >= 2023));
for (const s of [2023, 2024, 2025, 2026]) report(String(s), out.filter(x => x.season === s));
if (process.env.DUMP) require('fs').writeFileSync(process.env.DUMP, JSON.stringify(out.map(x => ({ season: x.season, week: x.week, id: x.g.id, mM: x.mM, mT: x.mT, vM: x.vM, vT: x.vT, margin: x.margin, totalPts: x.totalPts, hml: x.g.hml, aml: x.g.aml }))));
console.log('coef (last fit) margin', out[out.length - 1].bm.map(v => v.toFixed(2)).join(', '));
