// Opponent-adjusted team ratings (weighted ridge) and game features, leak-free.
function solve(rows, lambda) { // rows: {team, opp, home, y, w}
  const O = {}, A = {}; let mu = 0, h = 0;
  const teams = new Set(); for (const r of rows) { teams.add(r.team); teams.add(r.opp); }
  for (const t of teams) { O[t] = 0; A[t] = 0; }
  const byT = {}, byO = {}; for (const r of rows) { (byT[r.team] ||= []).push(r); (byO[r.opp] ||= []).push(r); }
  for (let it = 0; it < 40; it++) {
    let s = 0, w = 0; for (const r of rows) { s += r.w * (r.y - O[r.team] - A[r.opp] - h * r.home); w += r.w; } mu = s / w;
    s = 0; w = 0; for (const r of rows) if (r.home) { s += r.w * (r.y - mu - O[r.team] - A[r.opp]); w += r.w; } h = w ? s / w : 0;
    for (const t of teams) { let a = 0, b = lambda; for (const r of byT[t] || []) { a += r.w * (r.y - mu - A[r.opp] - h * r.home); b += r.w; } O[t] = a / b; }
    for (const t of teams) { let a = 0, b = lambda; for (const r of byO[t] || []) { a += r.w * (r.y - mu - O[r.team] - h * r.home); b += r.w; } A[t] = a / b; }
  }
  return { O, A, mu, h };
}
// Ratings for every team before (season, week).
function ratings(obs, season, week, { decay, prior, lambdaE, lambdaP }) {
  const rows = [];
  for (const o of obs) {
    let w;
    if (o.season === season && o.week < week) w = Math.pow(decay, week - 1 - o.week);
    else if (o.season === season - 1) w = prior * Math.pow(decay, Math.max(0, 18 - o.week) / 3); // last season, flattened
    else continue;
    rows.push({ team: o.team, opp: o.opp, home: o.home ? 1 : 0, w, e: o.epa, p: o.pf });
  }
  const e = solve(rows.map(r => ({ ...r, y: r.e })), lambdaE), p = solve(rows.map(r => ({ ...r, y: r.p })), lambdaP);
  return { e, p };
}
// QB: named starter's EPA per dropback (all his games before this one, last season and this), pulled
// toward the league by K dropbacks, minus the team's passing EPA per dropback this season so far.
function qbFeature(qb, season, week, team, qbId, K = 300) {
  if (!qbId) return 0;
  let me = 0, mdb = 0, te = 0, tdb = 0, myTeam = 0;
  for (const r of qb) {
    const before = (r.season === season && r.week < week) || r.season === season - 1;
    if (!before) continue;
    if (r.id === qbId) { me += r.epa; mdb += r.db; }
    if (r.season === season && r.team === team) { te += r.epa; tdb += r.db; if (r.id === qbId) myTeam += r.db; }
  }
  const lg = 0.0;
  const mine = (me + lg * K) / (mdb + K);
  if (!tdb) return 0;
  const teamRate = (te + lg * 100) / (tdb + 100);
  const share = myTeam / tdb; // how much of the team's passing he already accounts for
  return (mine - teamRate) * (1 - share);
}
module.exports = { solve, ratings, qbFeature };
