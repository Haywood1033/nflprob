// Paths (repo, D) are from the original session; adjust before running.
// Slate tab: team model blended with the Vegas line. Every 2025-26 game wk 3+ with a line, leak-free.
// Blend weights fit on one season, tested on the other.
const repo = '/home/user/nflprob', D = '/tmp/claude-0/s/748655264595/scratchpad/d2';
const fs = require('fs'), ps = require(repo + '/lib/player-stats.js'), csv = f => ps.parseCSV(fs.readFileSync(f, 'utf8'));
const { computeTeamEfficiency } = require(repo + '/lib/nflverse.js'), { buildGameModel, winProbFromDiff } = require(repo + '/lib/team-scoring.js');
const { recencyWindow } = require(repo + '/lib/recency-window.js'), { qbStatus } = require(repo + '/lib/qb-status.js');
const games = csv(D + '/games.csv'), X = [];
const ml2p = m => (m < 0 ? -m / (-m + 100) : 100 / (m + 100));
for (const season of [2025, 2026]) {
  const T = csv(`${D}/stats_team_week_${season}.csv`), P = csv(`${D}/stats_player_week_${season}.csv`);
  for (const g of games.filter(x => +x.season === season && x.game_type === 'REG' && x.home_score !== '' && x.spread_line !== '' && x.total_line !== '')) {
    const week = +g.week, tw = week - 1; if (week < 3) continue; const win = recencyWindow(tw);
    const h = computeTeamEfficiency(T, g.home_team, tw, win), a = computeTeamEfficiency(T, g.away_team, tw, win); if (!h || !a) continue;
    const prior = P.filter(r => +r.week <= tw);
    const m = buildGameModel(h, a, { neutralSite: g.location === 'Neutral', homeRestDays: +g.home_rest, awayRestDays: +g.away_rest,
      homeQbStatus: g.home_qb_name ? qbStatus(g.home_qb_name, prior, g.home_team, null) : 'unknown', awayQbStatus: g.away_qb_name ? qbStatus(g.away_qb_name, prior, g.away_team, null) : 'unknown' });
    const hp = ml2p(+g.home_moneyline), ap = ml2p(+g.away_moneyline);
    const act = +g.home_score - +g.away_score;
    X.push({ season, mDiff: m.diff, mTot: m.total, mWin: m.homeWinProb / 100, vDiff: +g.spread_line, vTot: +g.total_line, vWin: g.home_moneyline ? hp / (hp + ap) : null,
      act, aTot: +g.home_score + +g.away_score, homeWon: act > 0 ? 1 : act < 0 ? 0 : 0.5 });
  }
}
const mae = (A, f) => A.reduce((s, x) => s + Math.abs(f(x)), 0) / A.length;
const brier = (A, f) => A.reduce((s, x) => s + (f(x) - x.homeWon) ** 2, 0) / A.length;
const ll = (A, f) => -A.reduce((s, x) => { const p = Math.min(0.99, Math.max(0.01, f(x))); return s + (x.homeWon === 1 ? Math.log(p) : x.homeWon === 0 ? Math.log(1 - p) : 0.5 * Math.log(p * (1 - p))); }, 0) / A.length;
const W = [0, 0.25, 0.5, 0.6, 0.7, 0.75, 0.8, 0.85, 0.9, 1];
const fitTest = (name, metric, f) => {
  const line = [name.padEnd(22)];
  for (const [fit, test] of [[2025, 2026], [2026, 2025]]) {
    const F = X.filter(x => x.season === fit), T = X.filter(x => x.season === test);
    let bw = 0, bv = 1e9; for (const w of W) { const v = metric(F, x => f(x, w)); if (v < bv) { bv = v; bw = w; } }
    line.push(`fit ${fit} w=${bw} → ${test}: model ${metric(T, x => f(x, 0)).toFixed(4)} vegas ${metric(T, x => f(x, 1)).toFixed(4)} blend ${metric(T, x => f(x, bw)).toFixed(4)}`);
  }
  console.log(line.join(' | '));
};
console.log('games', X.length, 'with moneylines', X.filter(x => x.vWin != null).length);
fitTest('margin (miss)', mae, (x, w) => w * x.vDiff + (1 - w) * x.mDiff - x.act);
fitTest('total (miss)', mae, (x, w) => w * x.vTot + (1 - w) * x.mTot - x.aTot);
const XW = X.filter(x => x.vWin != null);
const keep = X; X.length = 0; X.push(...XW);
fitTest('win prob (Brier)', brier, (x, w) => w * x.vWin + (1 - w) * x.mWin);
fitTest('win prob (log loss)', ll, (x, w) => w * x.vWin + (1 - w) * x.mWin);
fitTest('win from blended margin', brier, (x, w) => winProbFromDiff(w * x.vDiff + (1 - w) * x.mDiff));
const right = (A, f) => A.filter(x => x.homeWon !== 0.5 && (f(x) > 0.5) === (x.homeWon === 1)).length / A.filter(x => x.homeWon !== 0.5).length;
for (const w of [0, 0.75, 0.85, 1]) console.log('winner right, w', w, (right(X, x => w * x.vWin + (1 - w) * x.mWin) * 100).toFixed(1) + '%');
