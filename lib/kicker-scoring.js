// lib/kicker-scoring.js — field goals made: the team's season FGs a game, pulled toward the
// league's by 32 games' weight, and the chance of going over a line from a Poisson count.
//
// Field goals are close to unpredictable game to game. 864 team-games 2025-26 (week 3+, each
// from earlier weeks only), FGs made missed per game: a flat league average 1.019; the team's
// last 5 games 1.084 / 1.124 (worse than flat); season average pulled toward the league
// 1.016 / 1.013 (best, fit on one season and tested on the other). Implied points, the
// opponent's FGs allowed, kicker accuracy and wind added nothing on the other season. A Poisson
// count matches the real spread (0-4 FGs: 16/31/28/15/7% actual vs 18/31/27/15/7%).
const { poissonAtLeast } = require('./pass-scoring.js');

const FG_K = 32;
const num = v => parseFloat(v) || 0;

function projectFgMade(teamRows, team, throughWeek) {
  const reg = (teamRows || []).filter(r => r.season_type === 'REG' && Number(r.week) <= throughWeek);
  if (!reg.length) return null;
  const lg = reg.reduce((x, r) => x + num(r.fg_made), 0) / reg.length;
  const mine = reg.filter(r => r.team === team).sort((a, b) => a.week - b.week);
  const made = mine.reduce((x, r) => x + num(r.fg_made), 0), att = mine.reduce((x, r) => x + num(r.fg_att), 0);
  const recent = mine.slice(-5);
  const projected = (made + lg * FG_K) / (mine.length + FG_K);
  return {
    projected: +projected.toFixed(2),
    games: mine.length,
    seasonPerGame: mine.length ? +(made / mine.length).toFixed(2) : null,
    recentPerGame: recent.length ? +(recent.reduce((x, r) => x + num(r.fg_made), 0) / recent.length).toFixed(2) : null,
    fgPct: att ? Math.round(made / att * 100) : null,
    leaguePerGame: +lg.toFixed(2),
    over: { '0.5': fgOverChance(projected, 0.5), '1.5': fgOverChance(projected, 1.5), '2.5': fgOverChance(projected, 2.5) },
  };
}
// Chance of more than `line` FGs made, in percent.
function fgOverChance(projected, line) {
  if (projected == null || line == null) return null;
  return +(poissonAtLeast(projected, Math.floor(line) + 1) * 100).toFixed(1);
}

// The team's kicker this week: the K who kicked for the team most recently and isn't ruled out on
// ESPN's roster (or off it, when the roster loaded); else a healthy K on the roster; else null.
function teamKicker(playerRows, team, throughWeek, roster, normalizeName) {
  const ks = (playerRows || []).filter(r => r.team === team && r.position === 'K' && r.season_type === 'REG' && Number(r.week) <= throughWeek && (num(r.fg_att) + num(r.pat_att)) > 0);
  const last = new Map();
  for (const r of ks) last.set(r.player_display_name, Math.max(last.get(r.player_display_name) || 0, Number(r.week)));
  const ok = name => {
    if (!roster || Object.keys(roster).length < 30) return true;
    const e = roster[normalizeName(name)];
    return !!e && !e.definitelyOut;
  };
  for (const [name] of [...last].sort((a, b) => b[1] - a[1])) if (ok(name)) return { name, history: true };
  const onRoster = roster ? Object.values(roster).find(e => e.position === 'K' && !e.definitelyOut) : null;
  return onRoster ? { name: onRoster.displayName, history: false } : null;
}

module.exports = { projectFgMade, fgOverChance, teamKicker, FG_K };
