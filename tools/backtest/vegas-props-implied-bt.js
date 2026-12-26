// Paths (repo, D) are from the original session; adjust before running.
// Props tabs' yardage with the team model's implied points vs Vegas implied totals (raw projections).
const repo = '/home/user/nflprob', D = '/tmp/claude-0/s/748655264595/scratchpad/d2';
const fs = require('fs'), ps = require(repo + '/lib/player-stats.js'), csv = f => ps.parseCSV(fs.readFileSync(f, 'utf8'));
const { computeTeamEfficiency } = require(repo + '/lib/nflverse.js'), { buildGameModel } = require(repo + '/lib/team-scoring.js');
const { recencyWindow } = require(repo + '/lib/recency-window.js');
const pass = require(repo + '/lib/pass-scoring.js'), rush = require(repo + '/lib/rush-scoring.js'), rec = require(repo + '/lib/rec-scoring.js');
const id = x => x, games = csv(D + '/games.csv'), R = { pass: [], rush: [], rec: [] };
for (const season of [2025, 2026]) {
  const T = csv(`${D}/stats_team_week_${season}.csv`), P = csv(`${D}/stats_player_week_${season}.csv`).filter(r => r.season_type === 'REG');
  for (const g of games.filter(x => +x.season === season && x.game_type === 'REG' && x.home_score !== '' && x.spread_line !== '' && x.total_line !== '')) {
    const week = +g.week, tw = week - 1; if (week < 3) continue; const win = recencyWindow(tw), home = g.home_team, away = g.away_team;
    const he = computeTeamEfficiency(T, home, tw, win), ae = computeTeamEfficiency(T, away, tw, win); if (!he || !ae) continue;
    const m = buildGameModel(he, ae, { neutralSite: g.location === 'Neutral' });
    const imp = { model: { [home]: m.homeImplied, [away]: m.awayImplied }, vegas: { [home]: +g.total_line / 2 + +g.spread_line / 2, [away]: +g.total_line / 2 - +g.spread_line / 2 } };
    const prior = P.filter(r => (r.team === home || r.team === away) && +r.week <= tw);
    for (const r of P.filter(r => (r.team === home || r.team === away) && +r.week === week)) {
      const team = r.team, opp = team === home ? away : home, row = { season };
      if (r.position === 'QB' && (+r.attempts || 0) >= 10) {
        const u = pass.computePassUsage(prior, r.player_display_name, team, tw, win); if (!u) continue;
        const d = pass.computePassDefenseAllowed(T, opp, tw, win, id);
        for (const k of ['model', 'vegas']) row[k] = pass.projectPassYards(u, d, imp[k][team], {}).projected;
        R.pass.push({ ...row, act: +r.passing_yards || 0 });
      } else if (r.position === 'RB') {
        const u = rush.computeRushUsage(prior, r.player_display_name, team, tw, win); if (!u) continue;
        const d = rush.computeRushDefenseAllowed(T, opp, tw, win, id);
        for (const k of ['model', 'vegas']) row[k] = rush.projectRushYards(u, d, imp[k][team]).projected;
        R.rush.push({ ...row, act: +r.rushing_yards || 0 });
      } else if (r.position === 'WR' || r.position === 'TE') {
        const u = rec.computeRecUsage(prior, r.player_display_name, team, tw, win); if (!u) continue;
        const d = rec.computeRecDefenseAllowed(T, opp, tw, win, id);
        for (const k of ['model', 'vegas']) row[k] = rec.projectRecYards(u, d, imp[k][team]).projected;
        R.rec.push({ ...row, act: +r.receiving_yards || 0 });
      }
    }
  }
}
const mae = (A, k) => (A.reduce((s, x) => s + Math.abs(x[k] - x.act), 0) / A.length).toFixed(2);
for (const [n, A] of Object.entries(R)) console.log(n.padEnd(5), A.length, 'model implied', mae(A, 'model'), '| vegas implied', mae(A, 'vegas'), '|', [2025, 2026].map(s => { const q = A.filter(x => x.season === s); return `${s}: ${mae(q, 'model')} → ${mae(q, 'vegas')}`; }).join(' · '));
