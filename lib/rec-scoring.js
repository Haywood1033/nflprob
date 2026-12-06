// lib/rec-scoring.js — Receiving yards projection model
const { byGameTeam } = require('./indexing.js');
const { recentGames, weightedAgg, detectRoleChangeWeek, weightedAggWithRoleChange } = require('./recency-window.js');
const LG_YPT = { WR: 7.89, TE: 7.33, RB: 5.80 }; // 2025 league yards per target
const K_YPT = 60;
// League catch rate (receptions per target), 2025; stable in 2026 (.78/.62/.72). A player's own
// rate is pulled toward it with the weight of K_CATCH targets.
const LG_CATCH = { WR: 0.623, TE: 0.723, RB: 0.781 };
const K_CATCH = 50;

function regress(actual, lgAvg, sample, k) {
  if (!sample) return lgAvg;
  return (actual * sample + lgAvg * k) / (sample + k);
}

// positions: WR/TE by default (DFS and the backtest); the receiving props add RBs.
const LG_TEAM_TARGETS = 31;
let TEAM_VOLUME = 'season';
function setTeamVolume(mode) { TEAM_VOLUME = mode; } // backtest switch: 'season' | 'weighted'
// Season average per game through throughWeek, shrunk toward the league average by `k` games.
function teamSeasonVolume(byWeek, throughWeek, lg, k = 4) {
  const v = Object.entries(byWeek).filter(([w]) => throughWeek < 1 || Number(w) <= throughWeek).map(([, x]) => x);
  return (v.reduce((a, b) => a + b, 0) + lg * k) / (v.length + k);
}

function computeRecUsage(rows, playerName, teamFilter, throughWeek, lastN = 5, { positions = ['WR', 'TE'] } = {}) {
  const candidateRows = rows.filter(r => r.player_display_name === playerName && r.team === teamFilter
    && r.season_type === 'REG' && positions.includes(r.position));
  const playerRows = recentGames(candidateRows, throughWeek, lastN);

  if (!playerRows.length) return null;

  const games = playerRows.length;
  const position = playerRows[0].position;
  const targets = playerRows.reduce((s, r) => s + (parseFloat(r.targets) || 0), 0);
  const recYards = playerRows.reduce((s, r) => s + (parseFloat(r.receiving_yards) || 0), 0);
  const receptions = playerRows.reduce((s, r) => s + (parseFloat(r.receptions) || 0), 0);

  const { weightedGames, sums } = weightedAgg(playerRows, ['targets', 'receiving_yards']);

  // Target SHARE of the team's own total, recency-weighted the same way — distinguishes "this
  // player's own role shrank" from "the team just threw less that particular week" (game
  // script, weather), which a raw per-game target count can't tell apart on its own.
  const teamGroupRows = rows.filter(r => r.team === teamFilter && r.season_type === 'REG' && (r.position === 'WR' || r.position === 'TE' || r.position === 'RB'));
  const teamTargetsByWeek = {};
  teamGroupRows.forEach(r => { teamTargetsByWeek[r.week] = (teamTargetsByWeek[r.week] || 0) + (parseFloat(r.targets) || 0); });
  const shareRows = playerRows
    .map(r => ({ week: r.week, share: teamTargetsByWeek[r.week] ? (parseFloat(r.targets) || 0) / teamTargetsByWeek[r.week] : null, teamTargets: teamTargetsByWeek[r.week] || 0 }))
    .filter(r => r.share != null);
  // See lib/recency-window.js's detectRoleChangeWeek — same reasoning as lib/rush-scoring.js:
  // a receiver/back back from injury (or a new arrival) changes who the REAL current target
  // competition is mid-window; weight weeks at/after that more heavily so this player's share
  // reflects the current passing-game pecking order, not a blend still mostly anchored on the
  // weeks before that person was targeted at all.
  const roleChangeWeek = detectRoleChangeWeek(teamGroupRows, throughWeek, lastN, r => parseFloat(r.targets) || 0);
  const shareAgg = weightedAggWithRoleChange(shareRows, ['share', 'teamTargets'], roleChangeWeek);
  const recentShare = shareAgg.weightedGames ? shareAgg.sums.share / shareAgg.weightedGames : null;
  // The team's targets a game: its season average (every game, not just his), pulled toward the
  // league's ~31 by 4 games. A recency-weighted average over his own games let one blowout swing it
  // (TB 2026 wk 12: 45 targets in a 38-20 loss made the team look like 40+ a game). Team targets
  // per game, predicted from earlier weeks: 2025 6.07 → 5.81 missed, 2026 7.00 → 6.51.
  const teamWeightedTargetsPerGame = shareAgg.weightedGames ? (TEAM_VOLUME === 'season' ? teamSeasonVolume(teamTargetsByWeek, throughWeek, LG_TEAM_TARGETS) : shareAgg.sums.teamTargets / shareAgg.weightedGames) : null;

  const perGameYards = playerRows.map(r => parseFloat(r.receiving_yards) || 0);
  const mean = perGameYards.reduce((a, b) => a + b, 0) / games;
  const variance = perGameYards.reduce((s, y) => s + (y - mean) ** 2, 0) / games;
  const stdDev = Math.sqrt(variance);

  const last3 = playerRows.slice(0, 3);
  const hotGames = last3.filter(r => (parseFloat(r.receiving_yards) || 0) >= 75).length;

  return {
    games, team: teamFilter, position, targets, recYards, receptions, stdDev, recentMean: mean, hotGames,
    weightedGames, weightedTargets: sums.targets, weightedRecYards: sums.receiving_yards,
    recentShare, teamWeightedTargetsPerGame,
  };
}

function computeRecDefenseAllowed(teamRows, defTeamEspnAbbr, throughWeek, lastN = 5, toNflverseAbbr) {
  const defTeam = toNflverseAbbr(defTeamEspnAbbr);
  const byGame = byGameTeam(teamRows);

  const weekFilter = throughWeek < 1 ? () => true : (r) => Number(r.week) <= throughWeek;
  const defGames = teamRows
    .filter(r => r.team === defTeam && r.season_type === 'REG' && weekFilter(r))
    .sort((a, b) => Number(b.week) - Number(a.week))
    .slice(0, lastN);

  if (!defGames.length) return null;

  let totalTargetsAllowed = 0, totalYardsAllowed = 0;
  for (const r of defGames) {
    const oppRow = byGame[r.game_id]?.[r.opponent_team];
    if (!oppRow) continue;
    totalTargetsAllowed += parseFloat(oppRow.targets) || 0;
    totalYardsAllowed += parseFloat(oppRow.receiving_yards) || 0;
  }
  if (!totalTargetsAllowed) return null;

  return {
    games: defGames.length,
    yptAllowed: totalYardsAllowed / totalTargetsAllowed,
    targetsAllowedPerGame: totalTargetsAllowed / defGames.length,
  };
}

function projectRecYards(usage, defAllowed, teamImplied) {
  if (!usage) return null;
  const lgYpt = LG_YPT[usage.position] || 7.6;

  const wTargets = usage.weightedTargets ?? usage.targets;
  const wGames = usage.weightedGames ?? usage.games;
  const wYards = usage.weightedRecYards ?? usage.recYards;

  // Share-based volume (recent share of team targets × the team's own recent targets/game) is
  // the primary estimate when available — see rush-scoring.js's projectRushYards for the same
  // reasoning. Falls back to the recency-weighted raw average otherwise.
  const targetsPerGame = (usage.recentShare != null && usage.teamWeightedTargetsPerGame != null)
    ? usage.recentShare * usage.teamWeightedTargetsPerGame
    : wTargets / wGames;
  let ypt = regress(wYards / Math.max(wTargets, 1), lgYpt, wTargets, K_YPT);

  if (defAllowed) {
    const ratio = defAllowed.yptAllowed / lgYpt;
    ypt *= Math.max(0.85, Math.min(1.20, ratio));
  }

  let targets = targetsPerGame;
  if (teamImplied != null) {
    const scriptMult = Math.max(0.90, Math.min(1.15, teamImplied / 22.0));
    targets *= scriptMult;
  }

  const projectedYards = targets * ypt;
  const catchRate = regress(usage.receptions / Math.max(usage.targets, 1), LG_CATCH[usage.position] || 0.65, usage.targets, K_CATCH);

  const stdDev = usage.stdDev > 0 ? usage.stdDev : projectedYards * 0.4;
  const floor = Math.max(0, projectedYards - stdDev);
  const ceiling = projectedYards + stdDev;

  return {
    projected: +projectedYards.toFixed(1),
    floor: +floor.toFixed(1),
    ceiling: +ceiling.toFixed(1),
    projTargets: +targets.toFixed(1),
    projReceptions: +(targets * catchRate).toFixed(1),
    catchRate: +catchRate.toFixed(3),
    ypt: +ypt.toFixed(2),
  };
}

function getCI(targets) {
  if (!targets || targets < 1) return { tier: 'low', label: 'LOW', color: 'var(--red)' };
  if (targets >= 40) return { tier: 'high', label: 'HIGH', color: 'var(--green)' };
  if (targets >= 18) return { tier: 'mid', label: 'MID', color: 'var(--amber)' };
  return { tier: 'low', label: 'LOW', color: 'var(--red)' };
}

function getRecSignals(usage, defAllowed, projection) {
  const usageThreshold = usage.position === 'WR' ? 7 : 5;
  const signals = [
    { key: 'usage',   active: (usage.targets / usage.games) >= usageThreshold, label: 'High Usage' },
    { key: 'matchup', active: !!defAllowed && defAllowed.yptAllowed > (LG_YPT[usage.position] || 7.6) * 1.10, label: 'Favorable Matchup' },
    { key: 'hot',     active: usage.hotGames >= 2, label: 'Hot Streak' },
    { key: 'volume',  active: projection.projTargets >= 8, label: 'Featured Target' },
    { key: 'conf',    active: getCI(usage.targets).tier !== 'low', label: 'Sample Confidence' },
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

  return { signals, count, badge, ci: getCI(usage.targets) };
}

module.exports = { setTeamVolume, teamSeasonVolume, computeRecUsage, computeRecDefenseAllowed, projectRecYards, getRecSignals, getCI, LG_YPT, LG_CATCH };
