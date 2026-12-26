const X = require('./out.json');
const mae = (A, f) => A.reduce((s, x) => s + Math.abs(f(x)), 0) / A.length;
for (const [key, act, v] of [['mM', 'margin', 'vM'], ['mT', 'totalPts', 'vT']]) {
  const line = [key === 'mM' ? 'margin' : 'total '];
  for (const test of [2023, 2024, 2025, 2026]) {
    const tr = X.filter(x => x.season < test), te = X.filter(x => x.season === test);
    let bw = 0, bv = 1e9; for (let w = 0; w <= 0.5; w += 0.05) { const m = mae(tr, x => w * x[key] + (1 - w) * x[v] - x[act]); if (m < bv) { bv = m; bw = w; } }
    line.push(`${test}: w=${bw.toFixed(2)} vegas ${mae(te, x => x[v] - x[act]).toFixed(3)} blend ${mae(te, x => bw * x[key] + (1 - bw) * x[v] - x[act]).toFixed(3)}`);
  }
  console.log(line.join(' | '));
}
