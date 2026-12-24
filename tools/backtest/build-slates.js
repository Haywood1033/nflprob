// Replay pools: every completed game (2025 wk 3-18, 2026 wk 3-latest) as a DK Showdown slate,
// leak-free (projections from prior weeks only, current projection code). Salaries approximated
// from each player's season DK average (past salary files don't exist).
// usage: node build-slates.js <repo> <dataDir> <out.json>
const [repo, D, out] = process.argv.slice(2);
const fs = require('fs');
const ps = require(repo + '/lib/player-stats.js');
const csv = f => ps.parseCSV(fs.readFileSync(f, 'utf8'));
const { computeTeamEfficiency } = require(repo + '/lib/nflverse.js');
const { recencyWindow } = require(repo + '/lib/recency-window.js');
const dp = require(repo + '/lib/dfs-projections.js');
const { withDefaultDfsCalibration } = require(repo + '/lib/calibration.js');
const { dfsGameContext } = require(repo + '/lib/dfs-game-context.js');
const { getMarketContext } = require(repo + '/lib/vegas-lines.js');
const cal = withDefaultDfsCalibration(null);
const games = csv(D + '/games.csv');
const n = (r, f) => parseFloat(r[f]) || 0;
const kPts = r => 3 * (n(r, 'fg_made_0_19') + n(r, 'fg_made_20_29') + n(r, 'fg_made_30_39')) + 4 * n(r, 'fg_made_40_49') + 5 * (n(r, 'fg_made_50_59') + n(r, 'fg_made_60_')) + n(r, 'pat_made');
const tier = a => (a <= 0 ? 10 : a <= 6 ? 7 : a <= 13 ? 4 : a <= 20 ? 1 : a <= 27 ? 0 : a <= 34 ? -1 : -4);
const dstPts = (rows, allowed) => { const s = f => rows.reduce((x, r) => x + n(r, f), 0); return s('def_sacks') + 2 * s('def_interceptions') + 2 * s('fumble_recovery_opp') + 6 * (s('def_tds') + s('fumble_recovery_tds')) + 2 * s('def_safeties') + 2 * (s('def_punt_blocks') + s('def_fg_blocks')) + tier(allowed); };
const SAL = { QB: [4800, 240], RB: [1100, 480], WR: [500, 550], TE: [600, 500], K: [4000, 90], DST: [3600, 60] };
const salaryOf = (pos, avg) => { const [a, b] = SAL[pos]; return Math.max(200, Math.min(14000, Math.round((a + b * Math.max(avg ?? 0, 0)) / 100) * 100)); };
const slates = [];
for (const season of [2025, 2026]) {
  const P = csv(`${D}/stats_player_week_${season}.csv`).filter(r => r.season_type === 'REG');
  const T = csv(`${D}/stats_team_week_${season}.csv`);
  const byTeam = new Map(); for (const r of P) (byTeam.get(r.team) || byTeam.set(r.team, []).get(r.team)).push(r);
  for (const g of games.filter(x => Number(x.season) === season && x.game_type === 'REG' && x.home_score !== '')) {
    const week = Number(g.week), tw = week - 1; if (week < 3) continue;
    const home = g.home_team, away = g.away_team, win = recencyWindow(tw);
    if (!computeTeamEfficiency(T, home, tw, win) || !computeTeamEfficiency(T, away, tw, win)) continue;
    const prior = [...(byTeam.get(home) || []), ...(byTeam.get(away) || [])].filter(r => Number(r.week) <= tw);
    const { implied } = dfsGameContext({ teamRows: T, playerRows: prior, games, season, week, home, away, lastN: win, cal });
    const { byNormName, byNormNameNoSuffix } = dp.buildNameIndex(prior);
    const playerRowsFor = dp.makePlayerRowsFor(byNormName, byNormNameNoSuffix);
    const projectors = dp.createGameProjectors({ playerRowsAll: prior, teamRows: T, implied, home, away, throughWeek: tw, lastN: win, playerRowsFor });
    const ctx = { home, away, projectors, benchedQbNote: () => null, staleRoleNote: () => null, unmodeledTeammates: () => [], cal, playerRowsFor, throughWeek: tw };
    const market = getMarketContext(games, season, week, away, home);
    const wk = [...(byTeam.get(home) || []), ...(byTeam.get(away) || [])].filter(r => Number(r.week) === week);
    const pool = [];
    for (const r of wk) {
      if (!['QB', 'RB', 'WR', 'TE', 'K'].includes(r.position)) continue;
      if (r.position === 'QB') { const nm = r.team === home ? market.homeQbName : market.awayQbName; if (nm && !r.player_display_name.toLowerCase().includes(nm.split(' ').pop().toLowerCase())) continue; }
      const hist = prior.filter(x => x.player_display_name === r.player_display_name && x.team === r.team && x.position === r.position).map(x => r.position === 'K' ? kPts(x) : dp.dkActualPoints(x));
      const avg = hist.length ? hist.reduce((a, b) => a + b, 0) / hist.length : 0;
      const pr = dp.projectOneRow({ id: r.player_id, name: r.player_display_name, position: r.position, teamAbbrev: r.team, salary: 0, status: '' }, ctx);
      if (!(pr.points > 0)) continue;
      pool.push({ id: r.player_id, name: r.player_display_name, pos: r.position, team: r.team, salary: salaryOf(r.position, avg), points: pr.points, sd: pr.sd, actual: r.position === 'K' ? kPts(r) : dp.dkActualPoints(r), recRole: pr.recRole });
    }
    for (const [team, allowed] of [[home, Number(g.away_score)], [away, Number(g.home_score)]]) {
      const pr = dp.projectOneRow({ id: 'DST-' + team, name: team + ' DST', position: 'DST', teamAbbrev: team, salary: 0, status: '' }, ctx);
      const weeks = [...new Set(prior.filter(x => x.team === team).map(x => Number(x.week)))];
      const hist = weeks.map(w => { const gg = games.find(x => Number(x.season) === season && Number(x.week) === w && (x.home_team === team || x.away_team === team)); return gg ? dstPts(prior.filter(x => x.team === team && Number(x.week) === w), gg.home_team === team ? Number(gg.away_score) : Number(gg.home_score)) : null; }).filter(v => v != null);
      const avg = hist.length ? hist.reduce((a, b) => a + b, 0) / hist.length : 5;
      pool.push({ id: 'DST-' + team, name: team + ' DST', pos: 'DST', team, salary: salaryOf('DST', avg), points: Math.max(pr.points, 0.5), sd: pr.sd, actual: dstPts(wk.filter(x => x.team === team), allowed) });
    }
    if (pool.length < 12) continue;
    slates.push({ season, week, home, away, total: market.totalLine, spread: market.spreadLine, implied, pool });
  }
  console.error('season', season, slates.length);
}
fs.writeFileSync(out, JSON.stringify(slates));
console.error('slates', slates.length);
