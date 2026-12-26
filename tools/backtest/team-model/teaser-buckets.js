const { load } = require('./data.js'); const D = load(); const legs = [];
for (const g of D.games) { if (g.spread == null) continue; const margin = g.hs - g.as;
  for (const side of ['home', 'away']) { const line = side === 'home' ? -g.spread : g.spread; const m = side === 'home' ? margin : -margin; legs.push({ line, res: m + line + 6, total: g.total }); } }
const rate = A => { const d = A.filter(x => x.res !== 0); const w = d.filter(x => x.res > 0).length; return { w, n: d.length, p: +(w / d.length * 100).toFixed(1) }; };
const B = [['dog +0.5 to +1', x => x.line > 0 && x.line <= 1], ['pick 0', x => x.line === 0], ['dog +1.5 to +2.5', x => x.line >= 1.5 && x.line <= 2.5], ['dog +3', x => x.line === 3], ['dog +3.5 to +6.5', x => x.line >= 3.5 && x.line <= 6.5], ['dog +7+', x => x.line >= 7],
  ['fav -1 to -1.5', x => x.line < 0 && x.line >= -1.5], ['fav -2 to -3', x => x.line <= -2 && x.line >= -3], ['fav -3.5 to -7', x => x.line <= -3.5 && x.line >= -7], ['fav -7.5 to -8.5', x => x.line <= -7.5 && x.line >= -8.5], ['fav -9+', x => x.line <= -9]];
for (const [n, f] of B) { const a = rate(legs.filter(f)), lo = rate(legs.filter(x => f(x) && x.total <= 49)), hi = rate(legs.filter(x => f(x) && x.total > 49)); console.log(n.padEnd(18), `${a.w}/${a.n} ${a.p}%`, '| total<=49', `${lo.w}/${lo.n} ${lo.p}%`, '| >49', `${hi.w}/${hi.n} ${hi.p}%`); }
