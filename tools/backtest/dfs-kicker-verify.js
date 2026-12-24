// Paths (repo, D) are from the original session; adjust before running.
// The shipped DFS kicker projection (projectOneRow, on/off) on every 2025-26 team-game wk 3+.
const repo = '/home/user/nflprob', D = '/tmp/claude-0/s/748655264595/scratchpad/d2';
const fs = require('fs'), ps = require(repo + '/lib/player-stats.js'), csv = f => ps.parseCSV(fs.readFileSync(f, 'utf8'));
const { recencyWindow } = require(repo + '/lib/recency-window.js'), { computeTeamEfficiency } = require(repo + '/lib/nflverse.js');
const dp = require(repo + '/lib/dfs-projections.js'), cal = require(repo + '/lib/calibration.js').withDefaultDfsCalibration(null);
const { dfsGameContext } = require(repo + '/lib/dfs-game-context.js');
const n = (r, f) => parseFloat(r[f]) || 0;
const kPts = r => 3 * (n(r, 'fg_made_0_19') + n(r, 'fg_made_20_29') + n(r, 'fg_made_30_39')) + 4 * n(r, 'fg_made_40_49') + 5 * (n(r, 'fg_made_50_59') + n(r, 'fg_made_60_')) + n(r, 'pat_made');
const games = csv(D + '/games.csv'), res = { off: [], on: [] }, by = { 2025: { off: [], on: [] }, 2026: { off: [], on: [] } };
for (const season of [2025, 2026]) {
  const T = csv(`${D}/stats_team_week_${season}.csv`).filter(r => r.season_type === 'REG'), P = csv(`${D}/stats_player_week_${season}.csv`).filter(r => r.season_type === 'REG');
  for (const g of games.filter(x => +x.season === season && x.game_type === 'REG' && x.home_score !== '')) {
    const week = +g.week, tw = week - 1; if (week < 3) continue; const home = g.home_team, away = g.away_team, win = recencyWindow(tw);
    if (!computeTeamEfficiency(T, home, tw, win) || !computeTeamEfficiency(T, away, tw, win)) continue;
    const prior = P.filter(r => (r.team === home || r.team === away) && +r.week <= tw);
    const { implied } = dfsGameContext({ teamRows: T, playerRows: prior, games, season, week, home, away, lastN: win, cal });
    const { byNormName, byNormNameNoSuffix } = dp.buildNameIndex(prior); const playerRowsFor = dp.makePlayerRowsFor(byNormName, byNormNameNoSuffix);
    const projectors = dp.createGameProjectors({ playerRowsAll: prior, teamRows: T, implied, home, away, throughWeek: tw, lastN: win, playerRowsFor });
    const ctx = { home, away, projectors, benchedQbNote: () => null, staleRoleNote: () => null, unmodeledTeammates: () => [], cal, playerRowsFor, throughWeek: tw };
    for (const team of [home, away]) {
      const act = T.find(r => r.team === team && +r.week === week); if (!act) continue;
      for (const on of [false, true]) { dp.setKickerSeason(on); const pr = dp.projectOneRow({ id: 'k', name: team + ' K', position: 'K', teamAbbrev: team, salary: 0, status: '' }, ctx); const e = Math.abs(pr.points - kPts(act)); res[on ? 'on' : 'off'].push(e); by[season][on ? 'on' : 'off'].push(e); }
    }
  }
}
dp.setKickerSeason(true);
const m = x => (x.reduce((a, b) => a + b, 0) / x.length).toFixed(3);
console.log(res.on.length, 'team-games | DK kicker miss: off', m(res.off), 'on', m(res.on), '| 2025', m(by[2025].off), '->', m(by[2025].on), '| 2026', m(by[2026].off), '->', m(by[2026].on));
