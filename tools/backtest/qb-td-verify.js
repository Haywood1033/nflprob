// Confirms the shipped QB TD change reproduces the test numbers (on vs off).
const [repo, D] = process.argv.slice(2);
const fs = require('fs'), ps = require(repo + '/lib/player-stats.js'), csv = f => ps.parseCSV(fs.readFileSync(f, 'utf8'));
const { computeTeamEfficiency } = require(repo + '/lib/nflverse.js'), { recencyWindow } = require(repo + '/lib/recency-window.js');
const dp = require(repo + '/lib/dfs-projections.js'), cal = require(repo + '/lib/calibration.js').withDefaultDfsCalibration(null);
const { dfsGameContext } = require(repo + '/lib/dfs-game-context.js'), { getMarketContext } = require(repo + '/lib/vegas-lines.js');
const games = csv(D + '/games.csv'); const res = { off: [], on: [] };
for (const season of [2025, 2026]) {
  const P = csv(`${D}/stats_player_week_${season}.csv`).filter(r => r.season_type === 'REG'), T = csv(`${D}/stats_team_week_${season}.csv`);
  for (const g of games.filter(x => Number(x.season) === season && x.game_type === 'REG' && x.home_score !== '')) {
    const week = +g.week, tw = week - 1; if (week < 3) continue; const home = g.home_team, away = g.away_team, win = recencyWindow(tw);
    if (!computeTeamEfficiency(T, home, tw, win) || !computeTeamEfficiency(T, away, tw, win)) continue;
    const prior = P.filter(r => (r.team === home || r.team === away) && +r.week <= tw);
    const { implied } = dfsGameContext({ teamRows: T, playerRows: prior, games, season, week, home, away, lastN: win, cal });
    const { byNormName, byNormNameNoSuffix } = dp.buildNameIndex(prior); const playerRowsFor = dp.makePlayerRowsFor(byNormName, byNormNameNoSuffix);
    const projectors = dp.createGameProjectors({ playerRowsAll: prior, teamRows: T, implied, home, away, throughWeek: tw, lastN: win, playerRowsFor });
    const ctx = { home, away, projectors, benchedQbNote: () => null, staleRoleNote: () => null, unmodeledTeammates: () => [], cal, playerRowsFor, throughWeek: tw };
    const m = getMarketContext(games, season, week, away, home);
    for (const r of P.filter(r => (r.team === home || r.team === away) && +r.week === week && r.position === 'QB')) {
      const nm = r.team === home ? m.homeQbName : m.awayQbName; if (!nm || !r.player_display_name.toLowerCase().includes(nm.split(' ').pop().toLowerCase()) || (+r.attempts || 0) < 10) continue;
      const a = dp.dkActualPoints(r), p = {};
      for (const on of [false, true]) { dp.setQbTdPullback(on); p[on] = dp.projectOneRow({ id: r.player_id, name: r.player_display_name, position: 'QB', teamAbbrev: r.team, salary: 0, status: '' }, ctx).points; }
      if (p[false] > 0 && p[true] > 0) { res.off.push(Math.abs(p[false] - a)); res.on.push(Math.abs(p[true] - a)); }
    }
  }
}
const m = x => (x.reduce((a, b) => a + b, 0) / x.length).toFixed(3);
console.log(res.on.length, 'QB starts | DK miss off', m(res.off), 'on', m(res.on));
