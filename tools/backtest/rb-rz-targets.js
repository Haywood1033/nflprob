// Paths (repo, D) are from the original session; adjust before running.
// RB rush yards / carries / DK points with the backfield top-up and carry cap variants (DFS path),
// every 2025-26 game wk 4+; out = didn't play (as in the expected-carries fit); no past depth charts.
const repo = '/home/user/nflprob', D = '/tmp/claude-0/s/748655264595/scratchpad/d2';
const fs = require('fs'), ps = require(repo + '/lib/player-stats.js'), csv = f => ps.parseCSV(fs.readFileSync(f, 'utf8'));
const et = require(repo + '/lib/expected-targets.js'), dp = require(repo + '/lib/dfs-projections.js');
const { computeTeamEfficiency } = require(repo + '/lib/nflverse.js'), { recencyWindow } = require(repo + '/lib/recency-window.js');
const cal = require(repo + '/lib/calibration.js').withDefaultDfsCalibration(null);
const { dfsGameContext } = require(repo + '/lib/dfs-game-context.js');
const V = { cur: [0, false], rz: [0, true], tgt3: [0.3, false], tgt6: [0.6, false], both6: [0.6, true], both3: [0.3, true] };
const rzmod = require(repo + '/lib/red-zone.js');
(async () => {
  const games = csv(D + '/games.csv'), out = [];
  for (const season of [2025, 2026]) {
    const P = csv(`${D}/stats_player_week_${season}.csv`).filter(r => r.season_type === 'REG'), T = csv(`${D}/stats_team_week_${season}.csv`);
    const snaps = await et.fetchSnapIndex(season);
    const pbp = await rzmod.fetchPbp(season); const rzBy = {};
    for (const g of games.filter(x => +x.season === season && x.game_type === 'REG' && x.home_score !== '')) {
      const week = +g.week, tw = week - 1; if (week < 4) continue; const home = g.home_team, away = g.away_team, win = recencyWindow(tw);
      if (!computeTeamEfficiency(T, home, tw, win) || !computeTeamEfficiency(T, away, tw, win)) continue;
      const prior = P.filter(r => (r.team === home || r.team === away) && +r.week <= tw);
      const now = P.filter(r => (r.team === home || r.team === away) && +r.week === week);
      const played = new Set(now.map(r => r.team + '|' + r.player_display_name));
      const { implied } = dfsGameContext({ teamRows: T, playerRows: prior, games, season, week, home, away, lastN: win, cal });
      const { byNormName, byNormNameNoSuffix } = dp.buildNameIndex(prior); const playerRowsFor = dp.makePlayerRowsFor(byNormName, byNormNameNoSuffix);
      const redZone = rzBy[tw] ||= rzmod.computeRedZoneStats(pbp, tw);
      const res = {};
      for (const [k, [ta, rzs]] of Object.entries(V)) {
        et.setRbTargetTopUp(ta); dp.setRzScaleWithRole(rzs);
        const targetModels = {};
        for (const team of [home, away]) { const isOut = n => !played.has(team + '|' + n); targetModels[team] = et.teamTargetModel({ rows: prior, team, throughWeek: tw, snaps, depth: null, isOut }); targetModels[team].carries = et.teamTargetModel({ rows: prior, team, throughWeek: tw, snaps, depth: null, isOut, field: 'carries' }); }
        const projectors = dp.createGameProjectors({ playerRowsAll: prior, teamRows: T, implied, home, away, throughWeek: tw, lastN: win, playerRowsFor, targetModels, redZone });
        const ctx = { home, away, projectors, benchedQbNote: () => null, staleRoleNote: () => null, unmodeledTeammates: () => [], cal, playerRowsFor, throughWeek: tw };
        for (const r of now.filter(r => r.position === 'RB')) {
          const pr = dp.projectOneRow({ id: r.player_id, name: r.player_display_name, position: 'RB', teamAbbrev: r.team, salary: 0, status: '' }, ctx);
          if (!(pr.points > 0)) continue;
          const st = l => { const x = pr.breakdown.stats.find(s => s[0] === l); return x ? parseFloat(x[1]) : NaN; };
          (res[r.player_id] ||= { season, vac: 0, act: { pts: dp.dkActualPoints(r), yds: +r.rushing_yards || 0, car: +r.carries || 0, rec: +r.receptions || 0, td: (+r.rushing_tds || 0) + (+r.receiving_tds || 0) }, v: {} }).v[k] = { pts: pr.points, yds: st('Rush yards'), car: st('Carries'), rec: st('Receptions'), td: st('Rush TDs') + st('Rec TDs') };
          const vs = targetModels[r.team].carries(r.player_display_name); if (vs) res[r.player_id].vac = vs.vacSame;
        }
      }
      for (const x of Object.values(res)) if (Object.keys(x.v).length === Object.keys(V).length) out.push(x);
    }
  }
  et.setRbTargetTopUp(0); dp.setRzScaleWithRole(false);
  const mae = (a, f) => (a.reduce((s, x) => s + Math.abs(f(x)), 0) / a.length).toFixed(3);
  for (const [lab, A] of [['all RB player-games', out], ['main backs out (vacated >= 0.5)', out.filter(x => x.vac >= 0.5)]]) {
    console.log(`\n${lab}: ${A.length}`);
    for (const k of Object.keys(V)) {
      const line = [k.padEnd(9), 'rec', mae(A, x => x.v[k].rec - x.act.rec), 'TD', mae(A, x => x.v[k].td - x.act.td), 'tdBias', (A.reduce((s, x) => s + x.v[k].td - x.act.td, 0) / A.length).toFixed(3), 'DK', mae(A, x => x.v[k].pts - x.act.pts)];
      for (const s of [2025, 2026]) { const q = A.filter(x => x.season === s); line.push(`${s}: rec ${mae(q, x => x.v[k].rec - x.act.rec)} DK ${mae(q, x => x.v[k].pts - x.act.pts)}`); }
      line.push('recBias ' + (A.reduce((s, x) => s + x.v[k].rec - x.act.rec, 0) / A.length).toFixed(2));
      console.log(' ', line.join(' | '));
    }
  }
})();
