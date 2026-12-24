// Paths (repo, D) are from the original session; adjust before running.
// Players who missed the team's latest game, no "recent" role but a season role, not listed
// Out/Doubtful/IR that week: zero (current) vs projected on the season (the fix). Actual = DK
// points, 0 if no stat line (active but no touches). 2025-26 wk 4+.
const repo = '/home/user/nflprob', D = '/tmp/claude-0/s/748655264595/scratchpad/d2';
const fs = require('fs'), ps = require(repo + '/lib/player-stats.js'), csv = f => ps.parseCSV(fs.readFileSync(f, 'utf8'));
const { recencyWindow, recentGames } = require(repo + '/lib/recency-window.js'), { computeTeamEfficiency } = require(repo + '/lib/nflverse.js');
const dp = require(repo + '/lib/dfs-projections.js'), cal = require(repo + '/lib/calibration.js').withDefaultDfsCalibration(null);
const { dfsGameContext } = require(repo + '/lib/dfs-game-context.js');
const games = csv(D + '/games.csv'), out = [];
for (const season of [2025, 2026]) {
  const P = csv(`${D}/stats_player_week_${season}.csv`).filter(r => r.season_type === 'REG'), T = csv(`${D}/stats_team_week_${season}.csv`);
  const inj = new Map(); for (const r of csv(`/tmp/claude-0/s/748655264595/scratchpad/inj2/injuries_${season}.csv`)) inj.set(`${r.week}|${r.gsis_id}`, r.report_status);
  for (const g of games.filter(x => +x.season === season && x.game_type === 'REG' && x.home_score !== '')) {
    const week = +g.week, tw = week - 1; if (week < 4) continue; const home = g.home_team, away = g.away_team, win = recencyWindow(tw);
    if (!computeTeamEfficiency(T, home, tw, win) || !computeTeamEfficiency(T, away, tw, win)) continue;
    const prior = P.filter(r => (r.team === home || r.team === away) && +r.week <= tw);
    let ctx = null;
    for (const team of [home, away]) for (const pos of ['RB', 'WR', 'TE']) {
      const atPos = prior.filter(r => r.team === team && r.position === pos);
      if (!atPos.length) continue;
      const teamLast = Math.max(...atPos.map(r => +r.week));
      const byName = new Map(); for (const r of atPos) (byName.get(r.player_display_name) || byName.set(r.player_display_name, []).get(r.player_display_name)).push(r);
      for (const [name, all] of byName) {
        const last = Math.max(...all.map(r => +r.week)); if (last >= teamLast) continue; // not stale
        const roleIn = rs => { const per = f => rs.reduce((x, r) => x + (+r[f] || 0), 0) / rs.length; return pos === 'RB' ? per('carries') + per('targets') >= 8 : per('targets') >= 3; };
        let rows = recentGames(all, tw, win); if (!rows.length) rows = all;
        if (roleIn(rows) || !roleIn(all)) continue; // only the cases the fix changes
        const st0 = inj.get(`${week}|${all[0].player_id}`); if (st0 === undefined) continue; // not on this week's report
        const st = st0 || 'cleared';
        if (/Out|Doubtful|Injured Reserve/i.test(st)) continue; // DK would list him out
        if (!ctx) {
          const { implied } = dfsGameContext({ teamRows: T, playerRows: prior, games, season, week, home, away, lastN: win, cal });
          const { byNormName, byNormNameNoSuffix } = dp.buildNameIndex(prior); const playerRowsFor = dp.makePlayerRowsFor(byNormName, byNormNameNoSuffix);
          ctx = { home, away, projectors: dp.createGameProjectors({ playerRowsAll: prior, teamRows: T, implied, home, away, throughWeek: tw, lastN: win, playerRowsFor }), benchedQbNote: () => null, staleRoleNote: () => 'stale', returningRoleNote: () => 'returning', unmodeledTeammates: () => [], cal, playerRowsFor, throughWeek: tw };
        }
        const pr = dp.projectOneRow({ id: 'x', name, position: pos, teamAbbrev: team, salary: 0, status: '' }, ctx);
        const act = P.find(r => r.player_display_name === name && r.team === team && +r.week === week);
        out.push({ season, week, name, team, pos, status: st || 'none', proj: pr.points, actual: act ? dp.dkActualPoints(act) : 0, played: !!act, lastWeek: last });
      }
    }
  }
}
fs.writeFileSync('/tmp/claude-0/s/748655264595/scratchpad/ret.json', JSON.stringify(out));
const m = (a, f) => (a.reduce((s, x) => s + f(x), 0) / a.length).toFixed(2);
console.log('cases', out.length, '| had a stat line', out.filter(x => x.played).length, '| avg projected', m(out, x => x.proj), 'avg actual', m(out, x => x.actual));
console.log('miss: zero (current)', m(out, x => Math.abs(x.actual)), '| projected (fix)', m(out, x => Math.abs(x.proj - x.actual)));
for (const s of [2025, 2026]) { const q = out.filter(x => x.season === s); console.log(' ', s, q.length, 'zero', m(q, x => Math.abs(x.actual)), 'fix', m(q, x => Math.abs(x.proj - x.actual))); }
for (const st of [...new Set(out.map(x => x.status))]) { const q = out.filter(x => x.status === st); console.log('  status', st, q.length, 'played', q.filter(x => x.played).length, 'zero', m(q, x => Math.abs(x.actual)), 'fix', m(q, x => Math.abs(x.proj - x.actual))); }
console.log(out.sort((a, b) => b.proj - a.proj).slice(0, 15).map(x => `${x.season} wk${x.week} ${x.name} ${x.pos} last wk${x.lastWeek} [${x.status}] proj ${x.proj} actual ${x.actual.toFixed(1)}`).join('\n'));
