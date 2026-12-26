// Paths (repo, D) are from the original session; adjust before running.
// Anytime TD chance with the team model's implied points vs Vegas implied (raw, no red-zone share).
const repo = '/home/user/nflprob', D = '/tmp/claude-0/s/748655264595/scratchpad/d2';
const fs = require('fs'), ps = require(repo + '/lib/player-stats.js'), csv = f => ps.parseCSV(fs.readFileSync(f, 'utf8'));
const { computeTeamEfficiency } = require(repo + '/lib/nflverse.js'), { buildGameModel } = require(repo + '/lib/team-scoring.js');
const { recencyWindow } = require(repo + '/lib/recency-window.js');
const td = require(repo + '/lib/td-scoring.js');
const id = x => x, games = csv(D + '/games.csv'), A = [];
for (const season of [2025, 2026]) {
  const T = csv(`${D}/stats_team_week_${season}.csv`), P = csv(`${D}/stats_player_week_${season}.csv`).filter(r => r.season_type === 'REG');
  for (const g of games.filter(x => +x.season === season && x.game_type === 'REG' && x.home_score !== '' && x.spread_line !== '' && x.total_line !== '')) {
    const week = +g.week, tw = week - 1; if (week < 3) continue; const win = recencyWindow(tw), home = g.home_team, away = g.away_team;
    const he = computeTeamEfficiency(T, home, tw, win), ae = computeTeamEfficiency(T, away, tw, win); if (!he || !ae) continue;
    const m = buildGameModel(he, ae, { neutralSite: g.location === 'Neutral' });
    const imp = { model: { [home]: m.homeImplied, [away]: m.awayImplied }, vegas: { [home]: +g.total_line / 2 + +g.spread_line / 2, [away]: +g.total_line / 2 - +g.spread_line / 2 } };
    const prior = P.filter(r => +r.week <= tw);
    for (const r of P.filter(r => (r.team === home || r.team === away) && +r.week === week && ['RB', 'WR', 'TE'].includes(r.position))) {
      const u = td.computePlayerUsage(prior, r.player_display_name, tw, win); if (!u) continue;
      const opp = r.team === home ? away : home;
      const d = td.computeDefenseAllowedToPosition(prior, opp, u.position, tw, win, id);
      const y = ((+r.rushing_tds || 0) + (+r.receiving_tds || 0)) > 0 ? 1 : 0;
      const row = { season, y };
      for (const k of ['model', 'vegas']) row[k] = td.anytimeTdProb(u, d, imp[k][r.team], {}) / 100;
      A.push(row);
    }
  }
}
const brier = (A, k) => (A.reduce((s, x) => s + (x[k] - x.y) ** 2, 0) / A.length).toFixed(4);
const ll = (A, k) => (-A.reduce((s, x) => { const p = Math.min(0.99, Math.max(0.01, x[k])); return s + (x.y ? Math.log(p) : Math.log(1 - p)); }, 0) / A.length).toFixed(4);
console.log('player-games', A.length, '| Brier model', brier(A, 'model'), 'vegas', brier(A, 'vegas'), '| log loss', ll(A, 'model'), ll(A, 'vegas'));
for (const s of [2025, 2026]) { const q = A.filter(x => x.season === s); console.log(' ', s, 'Brier', brier(q, 'model'), '→', brier(q, 'vegas'), '| log loss', ll(q, 'model'), '→', ll(q, 'vegas')); }
