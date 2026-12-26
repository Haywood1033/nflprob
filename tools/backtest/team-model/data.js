// Data folder (H in data.js) is from the original session: nflverse games.csv + stats_team_week / stats_player_week 2018-2026.
// Shared data for the team-model rebuild: games 2018-2026 with lines, per team-game observations.
const fs = require('fs'), path = require('path');
const ps = require('/home/user/nflprob/lib/player-stats.js');
const H = '/tmp/claude-0/s/748655264595/scratchpad/hist';
const csv = f => ps.parseCSV(fs.readFileSync(path.join(H, f), 'utf8'));
const MAP = { OAK: 'LV', SD: 'LAC', STL: 'LA' };
const ab = t => MAP[t] || t;
const n = v => { const x = parseFloat(v); return Number.isFinite(x) ? x : null; };
function load() {
  const games = csv('games.csv').filter(g => +g.season >= 2018 && g.game_type === 'REG' && g.home_score !== '')
    .map(g => ({ id: g.game_id, season: +g.season, week: +g.week, home: ab(g.home_team), away: ab(g.away_team),
      hs: +g.home_score, as: +g.away_score, spread: n(g.spread_line), total: n(g.total_line), hml: n(g.home_moneyline), aml: n(g.away_moneyline),
      neutral: g.location === 'Neutral', hRest: n(g.home_rest), aRest: n(g.away_rest), wind: n(g.wind), roof: g.roof, div: g.div_game === '1',
      hQb: g.home_qb_name, aQb: g.away_qb_name, hQbId: g.home_qb_id, aQbId: g.away_qb_id }));
  const obs = []; // one per team per game: offense efficiency and points
  const qb = []; // QB game rows: season, week, team, id, name, dropbacks, epa
  for (let y = 2018; y <= 2026; y++) {
    const T = csv(`stats_team_week_${y}.csv`).filter(r => r.season_type === 'REG');
    for (const r of T) {
      const plays = (n(r.attempts) || 0) + (n(r.carries) || 0) + (n(r.sacks_suffered) || 0);
      if (!plays) continue;
      obs.push({ season: y, week: +r.week, team: ab(r.team), opp: ab(r.opponent_team), plays,
        epa: ((n(r.passing_epa) || 0) + (n(r.rushing_epa) || 0)) / plays });
    }
    for (const r of csv(`stats_player_week_${y}.csv`)) {
      if (r.season_type !== 'REG' || r.position !== 'QB') continue;
      const db = (n(r.attempts) || 0) + (n(r.sacks_suffered) || 0);
      if (db < 1) continue;
      qb.push({ season: y, week: +r.week, team: ab(r.team), id: r.player_id, name: r.player_display_name, db, epa: n(r.passing_epa) || 0 });
    }
  }
  // points per team-game from games
  const pts = new Map();
  for (const g of games) { pts.set(`${g.season}|${g.week}|${g.home}`, { pf: g.hs, pa: g.as, home: !g.neutral }); pts.set(`${g.season}|${g.week}|${g.away}`, { pf: g.as, pa: g.hs, home: false }); }
  for (const o of obs) { const p = pts.get(`${o.season}|${o.week}|${o.team}`); o.pf = p ? p.pf : null; o.home = p ? p.home : false; }
  return { games, obs: obs.filter(o => o.pf != null), qb };
}
module.exports = { load, ab };
