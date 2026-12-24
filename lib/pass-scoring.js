// lib/pass-scoring.js — Passing yards projection model
const { byGameTeam } = require('./indexing.js');
const { recentGames, weightedAgg } = require('./recency-window.js');
const LG_YPA = 7.02;
const K_YPA = 100;

function regress(actual, lgAvg, sample, k) {
  if (!sample) return lgAvg;
  return (actual * sample + lgAvg * k) / (sample + k);
}

// A QB's real games: mop-up appearances (under MIN_QB_ATTEMPTS passes) drop out once he has at
// least one real game for the team. Mason Rudolph 2026 wk 14: 1 / 0 / 3-pass weeks behind Aaron
// Rodgers counted as games, so two starts (15, 29 passes) read as ~18 passes and 116 yards.
const MIN_QB_ATTEMPTS = 10;
let DROP_MOP_UP = true;
function setDropMopUp(on) { DROP_MOP_UP = !!on; } // backtest switch
function realQbGames(qbRows) {
  if (!DROP_MOP_UP) return qbRows;
  const real = qbRows.filter(r => (parseFloat(r.attempts) || 0) >= MIN_QB_ATTEMPTS);
  return real.length ? real : qbRows;
}
// Every row minus this QB's mop-up games (for season averages computed from the full row set).
function withoutMopUp(rows, playerName, teamFilter) {
  const mine = rows.filter(r => r.player_display_name === playerName && r.team === teamFilter && r.position === 'QB' && r.season_type === 'REG');
  const keep = new Set(realQbGames(mine));
  return rows.filter(r => !(r.player_display_name === playerName && r.team === teamFilter && r.position === 'QB') || keep.has(r) || r.season_type !== 'REG');
}

function computePassUsage(rows, playerName, teamFilter, throughWeek, lastN = 5) {
  const candidateRows = realQbGames(rows.filter(r => r.player_display_name === playerName && r.team === teamFilter
    && r.season_type === 'REG' && r.position === 'QB' && (throughWeek < 1 || Number(r.week) <= throughWeek)));
  const playerRows = recentGames(candidateRows, throughWeek, lastN);

  if (!playerRows.length) return null;

  const games = playerRows.length;
  const attempts = playerRows.reduce((s, r) => s + (parseFloat(r.attempts) || 0), 0);
  const passYards = playerRows.reduce((s, r) => s + (parseFloat(r.passing_yards) || 0), 0);
  const completions = playerRows.reduce((s, r) => s + (parseFloat(r.completions) || 0), 0);

  // No share concept here the way rush/rec usage has one — there's normally one starting QB,
  // not a committee splitting attempts — so just the recency-weighted rate stats.
  const { weightedGames, sums } = weightedAgg(playerRows, ['attempts', 'passing_yards']);

  const perGameYards = playerRows.map(r => parseFloat(r.passing_yards) || 0);
  const mean = perGameYards.reduce((a, b) => a + b, 0) / games;
  const variance = perGameYards.reduce((s, y) => s + (y - mean) ** 2, 0) / games;
  const stdDev = Math.sqrt(variance);

  const last3 = playerRows.slice(0, 3);
  const hotGames = last3.filter(r => (parseFloat(r.passing_yards) || 0) >= 280).length;

  return {
    games, team: teamFilter, attempts, passYards, completions, stdDev, recentMean: mean, hotGames,
    weightedGames, weightedAttempts: sums.attempts, weightedPassYards: sums.passing_yards,
  };
}

// A starter whose own passes a game (weighted, real games) run under 70% of his team's season
// average (a relief appearance, an injury-shortened start) gets half the missing passes at the
// league's yards per pass. 784 QB starts 2025-26, passing yards missed: 65.96 (mop-up dropped) →
// 62.68 (2025 66.12 → 63.34, 2026 65.74 → 61.73); all of the missing passes 62.44 but 2025 worse.
function withTeamPassVolume(usage, teamRows, team, throughWeek) {
  if (!usage || !teamRows) return usage;
  const t = teamRows.filter(r => r.team === team && r.season_type === 'REG' && Number(r.week) <= throughWeek);
  const lg = teamRows.filter(r => r.season_type === 'REG' && Number(r.week) <= throughWeek);
  if (!t.length || !lg.length) return usage;
  const sum = (rs, f) => rs.reduce((x, r) => x + (parseFloat(r[f]) || 0), 0);
  const teamAtt = sum(t, 'attempts') / t.length, lgYpa = sum(lg, 'passing_yards') / (sum(lg, 'attempts') || 1);
  const wG = usage.weightedGames ?? usage.games, wAtt = usage.weightedAttempts ?? usage.attempts;
  const myAtt = wAtt / wG;
  if (!(myAtt < 0.7 * teamAtt)) return usage;
  const extra = 0.5 * (teamAtt - myAtt);
  return { ...usage, volumeAdded: +extra.toFixed(1),
    attempts: usage.attempts + extra * usage.games, passYards: usage.passYards + extra * usage.games * lgYpa,
    weightedAttempts: wAtt + extra * wG, weightedPassYards: (usage.weightedPassYards ?? usage.passYards) + extra * wG * lgYpa };
}

function computePassDefenseAllowed(teamRows, defTeamEspnAbbr, throughWeek, lastN = 5, toNflverseAbbr) {
  const defTeam = toNflverseAbbr(defTeamEspnAbbr);
  const byGame = byGameTeam(teamRows);

  const weekFilter = throughWeek < 1 ? () => true : (r) => Number(r.week) <= throughWeek;
  const defGames = teamRows
    .filter(r => r.team === defTeam && r.season_type === 'REG' && weekFilter(r))
    .sort((a, b) => Number(b.week) - Number(a.week))
    .slice(0, lastN);

  if (!defGames.length) return null;

  let totalAttAllowed = 0, totalYardsAllowed = 0;
  for (const r of defGames) {
    const oppRow = byGame[r.game_id]?.[r.opponent_team];
    if (!oppRow) continue;
    totalAttAllowed += parseFloat(oppRow.attempts) || 0;
    totalYardsAllowed += parseFloat(oppRow.passing_yards) || 0;
  }
  if (!totalAttAllowed) return null;

  return {
    games: defGames.length,
    ypaAllowed: totalYardsAllowed / totalAttAllowed,
    attAllowedPerGame: totalAttAllowed / defGames.length,
  };
}

function projectPassYards(usage, defAllowed, teamImplied, ctx = {}) {
  if (!usage) return null;

  const wAttempts = usage.weightedAttempts ?? usage.attempts;
  const wGames = usage.weightedGames ?? usage.games;
  const wYards = usage.weightedPassYards ?? usage.passYards;

  const attemptsPerGame = wAttempts / wGames;
  let ypa = regress(wYards / Math.max(wAttempts, 1), LG_YPA, wAttempts, K_YPA);

  if (defAllowed) {
    const ratio = defAllowed.ypaAllowed / LG_YPA;
    ypa *= Math.max(0.90, Math.min(1.12, ratio));
  }

  let attempts = attemptsPerGame;
  if (teamImplied != null) {
    const scriptMult = Math.max(0.92, Math.min(1.10, teamImplied / 22.0));
    attempts *= scriptMult;
  }

  if (ctx.weather && !ctx.weather.dome) {
    const w = ctx.weather.w || 0;
    if (w >= 20) ypa *= 0.88;
    else if (w >= 15) ypa *= 0.94;
  }

  const rawProjected = attempts * ypa;

  const SOFT_THRESHOLD = 290;
  const CEILING = 380;
  let projectedYards;
  if (rawProjected <= SOFT_THRESHOLD) {
    projectedYards = rawProjected;
  } else {
    const excess = rawProjected - SOFT_THRESHOLD;
    const maxExcess = CEILING - SOFT_THRESHOLD;
    projectedYards = SOFT_THRESHOLD + maxExcess * (1 - Math.exp(-excess / maxExcess));
  }

  const stdDev = usage.stdDev > 0 ? usage.stdDev : projectedYards * 0.35;
  const floor = Math.max(0, projectedYards - stdDev);
  const ceiling = projectedYards + stdDev;

  return {
    projected: +projectedYards.toFixed(1),
    floor: +floor.toFixed(1),
    ceiling: +ceiling.toFixed(1),
    projAttempts: +attempts.toFixed(1),
    ypa: +ypa.toFixed(2),
  };
}

function getCI(attempts) {
  if (!attempts || attempts < 1) return { tier: 'low', label: 'LOW', color: 'var(--red)' };
  if (attempts >= 120) return { tier: 'high', label: 'HIGH', color: 'var(--green)' };
  if (attempts >= 60) return { tier: 'mid', label: 'MID', color: 'var(--amber)' };
  return { tier: 'low', label: 'LOW', color: 'var(--red)' };
}

function getPassSignals(usage, defAllowed, projection) {
  const signals = [
    { key: 'usage',   active: (usage.attempts / usage.games) >= 32, label: 'High Volume' },
    { key: 'matchup', active: !!defAllowed && defAllowed.ypaAllowed > LG_YPA * 1.10, label: 'Favorable Matchup' },
    { key: 'hot',     active: usage.hotGames >= 2, label: 'Hot Streak' },
    { key: 'script',  active: projection.projAttempts >= 36, label: 'Pass-Heavy Script' },
    { key: 'conf',    active: getCI(usage.attempts).tier !== 'low', label: 'Sample Confidence' },
  ];
  const count = signals.filter(s => s.active).length;
  const hasConfidence = signals.find(s => s.key === 'conf').active;

  // A badge is a claim worth betting on, so it requires a real sample behind it (hasConfidence)
  // on top of clearing a higher bar of the signal count — thresholds raised from 2/3/4-of-5 to
  // 3/4/5-of-5 after "badge overload" feedback made Best Plays too noisy to use.
  let badge = null;
  if (hasConfidence) {
    if (count >= 5)      badge = { tier: 'Elite',    label: '🏆 Top Signals',   color: 'var(--amber)' };
    else if (count >= 4) badge = { tier: 'All-Star', label: '⭐ High Signals',  color: 'var(--blue)' };
    else if (count >= 3) badge = { tier: 'Value',    label: '💡 Solid Signals', color: 'var(--purple)' };
  }

  return { signals, count, badge, ci: getCI(usage.attempts) };
}


// ── Passing touchdowns ──────────────────────────────────────────────────────────────────
// His season TDs per pass (real games only), pulled toward the league rate by 200 passes, × his
// passes a game, × the team's implied points / 23 (clamped 0.75-1.3). 820 named-QB starts 2025-26,
// leak-free: TDs a game missed 1.032 (plain recent average) -> 0.930, no bias (see CLAUDE.md).
const PASS_TD_K = 200, PASS_TD_IMPLIED_AVG = 23;
function projectPassTds({ seasonRows, attPerGame, lgTdRate, implied }) {
  if (!(attPerGame > 0) || !(lgTdRate > 0)) return null;
  const sum = f => (seasonRows || []).reduce((x, r) => x + (parseFloat(r[f]) || 0), 0);
  let rate = (sum('passing_tds') + PASS_TD_K * lgTdRate) / (sum('attempts') + PASS_TD_K);
  if (implied != null) rate *= Math.max(0.75, Math.min(1.3, implied / PASS_TD_IMPLIED_AVG));
  return attPerGame * rate;
}
// League TDs per pass from team week rows through throughWeek.
function leagueTdRate(teamRows, throughWeek) {
  const t = (teamRows || []).filter(r => r.season_type === 'REG' && Number(r.week) <= throughWeek);
  const sum = f => t.reduce((x, r) => x + (parseFloat(r[f]) || 0), 0);
  return sum('attempts') ? sum('passing_tds') / sum('attempts') : null;
}
// P(X >= k) for a Poisson count with mean l.
function poissonAtLeast(l, k) {
  if (k <= 0) return 1;
  let p = Math.exp(-l), c = 0;
  for (let i = 0; i < k; i++) { c += p; p *= l / (i + 1); }
  return Math.max(0, 1 - c);
}
// Chance he throws more than `line` TDs. A plain Poisson on the projection ran too extreme (low
// projections hit more often than it said, high ones less), so the mean is pulled 40% toward the
// league's 1.5 a start first. Fit on one season, tested on the other (Brier, lower is better):
// over 1.5 0.2392 -> 0.2362 (2026), 0.2453 -> 0.2409 (2025); a flat league rate 0.2475 / 0.2482.
const PASS_TD_MEAN = 1.5, PASS_TD_SHRINK = 0.6;
function passTdOverChance(projected, line) {
  if (projected == null || line == null) return null;
  return poissonAtLeast(PASS_TD_MEAN + PASS_TD_SHRINK * (projected - PASS_TD_MEAN), Math.floor(line) + 1);
}

module.exports = { projectPassTds, leagueTdRate, poissonAtLeast, passTdOverChance, withTeamPassVolume, realQbGames, withoutMopUp, setDropMopUp, MIN_QB_ATTEMPTS, computePassUsage, computePassDefenseAllowed, projectPassYards, getPassSignals, getCI, LG_YPA };
