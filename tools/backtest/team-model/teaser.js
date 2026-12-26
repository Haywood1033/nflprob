// 6-point teaser legs on closing lines, 2018-2026 regular season (nflverse spread_line = home margin).
const { load } = require('./data.js'); const D = load();
const legs = [];
for (const g of D.games) {
  if (g.spread == null) continue;
  const margin = g.hs - g.as;
  for (const side of ['home', 'away']) {
    const line = side === 'home' ? -g.spread : g.spread;  // bettor-style spread for this side (negative = favored)
    const m = side === 'home' ? margin : -margin;          // this side's margin
    const teased = line + 6;
    const res = m + teased; // >0 win, =0 push
    legs.push({ season: g.season, line, teased, res, total: g.total, home: side === 'home' });
  }
}
const rate = A => { const d = A.filter(x => x.res !== 0); const w = d.filter(x => x.res > 0).length; return `${w}/${d.length} ${(w / d.length * 100).toFixed(1)}%`; };
const wong = x => (x.line >= 1.5 && x.line <= 2.5) || (x.line <= -7.5 && x.line >= -8.5);
console.log('all teaser legs', rate(legs));
console.log('Wong legs (dog +1.5..+2.5, fav -7.5..-8.5)', rate(legs.filter(wong)));
console.log('  dogs', rate(legs.filter(x => wong(x) && x.line > 0)), ' favs', rate(legs.filter(x => wong(x) && x.line < 0)));
console.log('  total <= 49', rate(legs.filter(x => wong(x) && x.total != null && x.total <= 49)), '  total > 49', rate(legs.filter(x => wong(x) && x.total > 49)));
for (let s = 2018; s <= 2026; s++) console.log('   ', s, rate(legs.filter(x => wong(x) && x.season === s)));
console.log('break-even per leg: 2-team -120 73.9%, 2-team -110 72.4%, 3-team +160 72.4%');
const dog = x => x.line >= 1.5 && x.line <= 2.5;
console.log('dogs +1.5..+2.5 by season:', [2018,2019,2020,2021,2022,2023,2024,2025,2026].map(s => `${s} ${rate(legs.filter(x => dog(x) && x.season === s))}`).join(' | '));
console.log('dogs, total <= 49', rate(legs.filter(x => dog(x) && x.total <= 49)), '| dogs, total > 49', rate(legs.filter(x => dog(x) && x.total > 49)));
console.log('dogs +3 (teased to +9)', rate(legs.filter(x => x.line === 3)), '| dogs +1 / pk', rate(legs.filter(x => x.line >= 0 && x.line <= 1)));
