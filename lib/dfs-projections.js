// lib/dfs-projections.js — converts an uploaded DK salary sheet into DK-scored fantasy point
// projections, built from the SAME per-player models the rest of the app uses (pass/rush/rec
// yards, anytime-TD rate) wherever a model exists, with simple recency-average fallbacks (same
// recentGames() windowing, just without the full regression/defense-adjustment treatment) for
// the pieces nothing in this app currently models: passing TDs, QB rushing, RB receiving
// (computeRecUsage hard-filters to WR/TE), DST, and kickers.
//
// Two entry points share everything below this point:
//   buildDfsProjections()    — DK Showdown: one game, every uploaded player plays in it.
//   buildClassicProjections() — DK Classic: a full multi-game slate, each player in THEIR OWN
//     game (grouped from the per-row away/home abbreviations the client already parses out of
//     the salary file's Game Info column, same way Showdown parses it from the header row).
// The per-position projector functions (projectQB/projectRusher/etc.) and the staleness checks
// (benchedQbNote/staleRoleNote) don't care how many games are in play — they're built once per
// GAME (createGameProjectors) and once per SLATE (buildStalenessChecks) respectively, and
// projectOneRow() ties a single uploaded row to whichever game context it belongs to.

const { fetchPlayerWeekStats, toNflverseAbbr } = require('./player-stats.js');
const { fetchTeamWeekStats, computeTeamEfficiency } = require('./nflverse.js');
const { buildGameModel } = require('./team-scoring.js');
const { computePassUsage, computePassDefenseAllowed, projectPassYards, getCI: getPassCI, realQbGames, projectPassTds } = require('./pass-scoring.js');
const { computeRushUsage, computeRushDefenseAllowed, projectRushYards, getCI: getRushCI } = require('./rush-scoring.js');
const { computeRecUsage, computeRecDefenseAllowed, projectRecYards, getCI: getRecCI } = require('./rec-scoring.js');
const { computePlayerUsage, LG: TD_LG } = require('./td-scoring.js');
const { recencyWindow, recentGames } = require('./recency-window.js');
const { loadCalibration, applyDfsCalibration, withDefaultDfsCalibration } = require('./calibration.js');
const { resolveStarter, same } = require('./qb-starter.js');
const { fetchGames } = require('./nflverse-games.js');
const { getMarketContext } = require('./vegas-lines.js');
const { dfsGameContext, forecastWeather } = require('./dfs-game-context.js');
const { fetchTeamRoster, getRosterEntry, normalizeName: rosterName } = require('./roster.js');
const { fetchNflverseRoster, nflverseRosterNote, departedFrom } = require('./nflverse-roster.js');
const { teamTargetModel, fetchSnapIndex, fetchDepthIndex } = require('./expected-targets.js');
const { fetchPbp, computeRedZoneStats, playerRedZoneShare } = require('./red-zone.js');

// Expected TDs with red-zone role (RBs): TDs = c0 + c1·(TDs from his per-carry/target rates)
// + c2·(red-zone touch share × team implied points) + c3·(inside-10 share × implied). Fitted by
// least squares on 2025-26 player-games (play-by-play red-zone shares through the prior week).
// Tested on the other season: RB DK points RMSE 6.799 → 6.737, MAE 4.671 → 4.661. TEs (5.219 →
// 5.223) and WRs (6.349 → 6.361) got slightly worse, so they keep their per-target rates.
const RZ_TD_COEF = { RB: [0.03704, 0.23306, 0.0636, -0.00005] };
function redZoneTds(pos, tdCur, share, implied) {
  const c = RZ_TD_COEF[pos];
  if (!c || implied == null) return tdCur;
  return Math.max(0, c[0] + c[1] * tdCur + c[2] * (share?.rzTouchShare || 0) * implied + c[3] * (share?.inside10Share || 0) * implied);
}

function regress(actual, lgAvg, sample, k) {
  if (!sample) return lgAvg;
  return (actual * sample + lgAvg * k) / (sample + k);
}

// Loose name match: DK's "Name" field and nflverse's player_display_name are usually
// identical, but periods/apostrophes/spacing occasionally differ.
function normalizeName(name) {
  return (name || '').toLowerCase().replace(/[.'’]/g, '').replace(/\s+/g, ' ').trim();
}

// Strips a trailing generational suffix (Jr./Sr./II/III/IV/V). Used only as a team-scoped
// fallback below, not folded into normalizeName() itself — lib/roster.js deliberately leaves
// suffixes in its own normalization because two real players can share a base name across
// DIFFERENT teams (the suffix is the only thing telling them apart there). Here the fallback
// is always scoped to the uploaded player's own team, so that risk doesn't apply — it only
// catches DK and nflverse disagreeing on whether ONE player's own suffix is present at all.
function stripSuffix(name) {
  return (name || '').replace(/\s+(jr|sr|ii|iii|iv|v)\.?$/i, '').trim();
}

// Finds the most recent REG-season week a team has real data for. Used to infer "which week is
// this upload FOR" directly from the data itself — the week right after the last one a team
// actually has box scores for.
function lastCompletedWeek(playerRows, teamAbbr) {
  const weeks = playerRows
    .filter(r => r.team === teamAbbr && r.season_type === 'REG')
    .map(r => Number(r.week));
  return weeks.length ? Math.max(...weeks) : 0;
}

function dkPassPoints(passYds, passTds, ints) {
  let p = passYds * 0.04 + passTds * 4 - ints * 1;
  if (passYds >= 300) p += 3;
  return p;
}
function dkRushPoints(rushYds, rushTds, fumblesLost) {
  let p = rushYds * 0.1 + rushTds * 6 - fumblesLost * 1;
  if (rushYds >= 100) p += 3;
  return p;
}
function dkRecPoints(receptions, recYds, recTds, fumblesLost) {
  let p = receptions * 1 + recYds * 0.1 + recTds * 6 - fumblesLost * 1;
  if (recYds >= 100) p += 3;
  return p;
}
function dkDstPoints(sacks, ints, fumRec, defTds, safeties, blocks, pointsAllowed) {
  let p = sacks * 1 + ints * 2 + fumRec * 2 + defTds * 6 + safeties * 2 + blocks * 2;
  if (pointsAllowed <= 0) p += 10;
  else if (pointsAllowed <= 6) p += 7;
  else if (pointsAllowed <= 13) p += 4;
  else if (pointsAllowed <= 20) p += 1;
  else if (pointsAllowed <= 27) p += 0;
  else if (pointsAllowed <= 34) p -= 1;
  else p -= 4;
  return p;
}
function dkKickerPoints(fg019, fg2029, fg3039, fg4049, fg50, patMade) {
  return fg019 * 3 + fg2029 * 3 + fg3039 * 3 + fg4049 * 4 + fg50 * 5 + patMade * 1;
}

// DK points a player actually scored in one nflverse week row (QB/RB/WR/TE), including the
// pieces the projection leaves out (2-point conversions, return TDs, sack fumbles), since the
// backtest grades against the real total.
function dkActualPoints(r) {
  const n = f => parseFloat(r[f]) || 0;
  return dkPassPoints(n('passing_yards'), n('passing_tds'), n('passing_interceptions'))
    + dkRushPoints(n('rushing_yards'), n('rushing_tds'), n('rushing_fumbles_lost') + n('sack_fumbles_lost'))
    + dkRecPoints(n('receptions'), n('receiving_yards'), n('receiving_tds'), n('receiving_fumbles_lost'))
    + 2 * (n('passing_2pt_conversions') + n('rushing_2pt_conversions') + n('receiving_2pt_conversions'))
    + 6 * n('special_teams_tds');
}

// A kicker's DK points from his stat line (dkActualPoints has no kicking): FGs 3 / 4 (40-49) / 5
// (50+), extra points 1.
function dkKickerActual(r) {
  const n = f => parseFloat(r[f]) || 0;
  return 3 * (n('fg_made_0_19') + n('fg_made_20_29') + n('fg_made_30_39')) + 4 * n('fg_made_40_49') + 5 * (n('fg_made_50_59') + n('fg_made_60_')) + n('pat_made');
}

// His DK points per game so far this regular season for this team (null with no games yet) —
// the anchor the DFS calibration blends toward.
function seasonDkAverage(rows, team, throughWeek) {
  const rs = rows.filter(r => r.team === team && r.season_type === 'REG' && (throughWeek < 1 || Number(r.week) <= throughWeek));
  return rs.length ? rs.reduce((s, r) => s + dkActualPoints(r), 0) / rs.length : null;
}

// Indexes nflverse rows by normalized name once per request, instead of re-scanning the full
// ~2k-row array per uploaded player. Shared across every game in a Classic slate — this is a
// slate-wide cost, not a per-game one.
function buildNameIndex(playerRowsAll) {
  const byNormName = {};
  const byNormNameNoSuffix = {};
  for (const r of playerRowsAll) {
    const key = normalizeName(r.player_display_name);
    if (!byNormName[key]) byNormName[key] = [];
    byNormName[key].push(r);
    const noSuffixKey = normalizeName(stripSuffix(r.player_display_name));
    if (!byNormNameNoSuffix[noSuffixKey]) byNormNameNoSuffix[noSuffixKey] = [];
    byNormNameNoSuffix[noSuffixKey].push(r);
  }
  return { byNormName, byNormNameNoSuffix };
}

// Exact normalized match first (preserves a real generational suffix when both sides agree on
// it). Only when that finds NOTHING does this fall back to a suffix-insensitive match, and only
// within the same team — DK's feed and nflverse occasionally disagree on whether a player's
// Jr./Sr./II/III is present at all (e.g. nflverse's "James Cook" vs DK's "James Cook III"),
// which is a pure formatting difference for that one player, not two different people. Scoping
// to team keeps it that way: two real players sharing a base name on DIFFERENT teams still
// won't get conflated, since the exact match (or no match) is all that's tried outside the
// uploaded player's own team.
function makePlayerRowsFor(byNormName, byNormNameNoSuffix) {
  return function playerRowsFor(name, team) {
    const exact = byNormName[normalizeName(name)];
    if (exact && exact.length) return exact;
    const candidates = byNormNameNoSuffix[normalizeName(stripSuffix(name))] || [];
    return team ? candidates.filter(r => r.team === team) : [];
  };
}

// The compute*Usage() functions (lib/rush-scoring.js etc.) re-filter their input rows by an
// EXACT `r.player_display_name === playerName` match — correct and necessary when they're
// called from the main app's tabs, where the name always comes from nflverse data itself
// (self-consistent by construction). Here it isn't: `name` is whatever string DK's export
// used, which is only matched to nflverse rows via the lenient playerRowsFor() match above.
// Passing the DK name straight through re-triggers that same exact check inside
// compute*Usage() and silently discards a correctly-found player's rows the moment the two
// sources format a name even slightly differently (suffix, punctuation, spacing) — the player
// then falls back to a crude recency-average or provided-average estimate instead of the real
// model, with no error raised. Using the row's own nflverse name instead of the DK one keeps
// that inner exact-match check meaningful rather than silently self-defeating.
// Plain-language line behind an expected-targets / carries number (shown in the player's note).
function roleText(e, pos, recentPerGame, expected, unit) {
  if (!e) return '';
  const bits = [];
  if (e.depthRank) bits.push(`${pos}${e.depthRank} on the depth chart`);
  bits.push(`${Math.round(e.lastSnap * 100)}% of offensive snaps last game, ${Math.round(e.avgSnap3 * 100)}% over his last 3`);
  bits.push(`${recentPerGame.toFixed(1)} ${unit} a game lately → ${expected.toFixed(1)} expected`);
  if (e.vacSame > 0.02) bits.push(`teammates at his position who are out had ${Math.round(e.vacSame * 100)}% of the team's ${unit}`);
  return `Role: ${bits.join(' · ')}. `;
}
// The same, as label / value rows for the player panel.
function roleRows(e, pos, recentPerGame, expected, unit) {
  if (!e) return [];
  const rows = [];
  if (e.depthRank) rows.push(['Depth chart', `${pos}${e.depthRank}`]);
  rows.push(['Snaps last game', `${Math.round(e.lastSnap * 100)}%`], ['Snaps, last 3 games', `${Math.round(e.avgSnap3 * 100)}%`]);
  rows.push([`${unit[0].toUpperCase()}${unit.slice(1)} a game lately`, recentPerGame.toFixed(1)], [`Expected ${unit}`, expected.toFixed(1)]);
  if (e.vacSame > 0.02) rows.push([`Open ${unit} (teammates out)`, `${Math.round(e.vacSame * 100)}% of the team's`]);
  return rows;
}
function realName(rows, fallback) { return rows.length ? rows[0].player_display_name : fallback; }

// Builds every per-position projector for ONE game (one implied-points pair). Everything here
// is specific to that single matchup — called once per game, whether there's one game
// (Showdown) or many (Classic).
// Off switch for the season window for returners, so the backtest can measure it (see windowFor).
let SEASON_FOR_RETURNERS = true;
let QB_VOLUME_FIX = true;
const QB_EXTRA_SHARE = 0.5; // half the missing passes: 691 QB starts, average miss 6.608 → 6.547 (both seasons); new starters 7.92 → 7.27 (all of them 7.90, three quarters 7.40)
function setQbVolumeFix(on) { QB_VOLUME_FIX = !!on; } // backtest switch
function setSeasonForReturners(on) { SEASON_FOR_RETURNERS = !!on; }
// Expected carries can lift a back's recent carries up to 5x (was 3x: a backup becoming the starter,
// Sean Tucker 2026 wk 15 1.4 -> 21). With the backfield top-up (lib/expected-targets.js), 2,227 RB
// games 2025-26: DK points missed 4.589 -> 4.551, rush yards 18.68 -> 18.52 (cap 3: 4.552 / 18.53).
let CARRY_CAP = 5;
function setCarryCap(c) { CARRY_CAP = c; } // backtest switch
// QB passing TDs: his season TDs per pass (real games only), pulled toward the league rate by 200
// passes, × his passes a game, × the team's implied points / 23 (clamped 0.75-1.3). It was his plain
// recent TD average (Stroud 3.3 a game over 4 games). 820 named-QB starts 2025-26, leak-free:
// TDs a game missed 1.032 -> 0.930 (bias +0.02), DK points 6.518 -> 6.352 (2025 6.469 -> 6.257,
// 2026 6.581 -> 6.476; 95% CI of the change -0.27 to -0.07). 100 / 400 passes: 6.361 / 6.350.
let KICKER_SEASON = true; const KICKER_K = 32;
function setKickerSeason(on) { KICKER_SEASON = !!on; } // backtest switch
let RETURN_SEASON_ROLE = false;
function setReturnSeasonRole(on) { RETURN_SEASON_ROLE = !!on; } // backtest switch
let RZ_SCALE_WITH_ROLE = false;
function setRzScaleWithRole(on) { RZ_SCALE_WITH_ROLE = !!on; } // backtest switch
let QB_TD_PULLBACK = true;
function setQbTdPullback(on) { QB_TD_PULLBACK = !!on; } // backtest switch

function createGameProjectors({ playerRowsAll, teamRows, implied, home, away, throughWeek, lastN, playerRowsFor, targetModels = null, redZone = null }) {
  // TDs adjusted for red-zone role (RBs); unchanged when there's no play-by-play.
  // roleScale: how much his carries are expected to grow (expected / recent), e.g. a backup
  // taking over for injured starters; his red-zone share grows with it when RZ_SCALE_WITH_ROLE.
  function tdWithRedZone(name, pos, team, tdCur, roleScale = 1) {
    if (!redZone || !RZ_TD_COEF[pos]) return tdCur;
    const rows = playerRowsFor(name, team);
    const id = rows.length ? rows[rows.length - 1].player_id : null;
    let share = id ? playerRedZoneShare(redZone, team, id) : null;
    if (share && RZ_SCALE_WITH_ROLE && roleScale > 1) share = { ...share, rzTouchShare: Math.min(1, (share.rzTouchShare || 0) * roleScale), inside10Share: Math.min(1, (share.inside10Share || 0) * roleScale) };
    return redZoneTds(pos, tdCur, share, implied[team]);
  }
  // Expected targets (lib/expected-targets.js: snap share, depth chart, teammates out) as a
  // multiple of the targets the recent window alone implies; 1 when there's no model for him.
  function targetFactor(name, team, recentTargetsPerGame, teamTargetsPerGame) {
    const m = targetModels && targetModels[team];
    const e = m ? m(name, teamTargetsPerGame) : null;
    if (!e || !(recentTargetsPerGame > 0.3)) return { factor: 1, expected: e };
    return { factor: Math.max(0.3, Math.min(3, e.targets / recentTargetsPerGame)), expected: e };
  }
  function rowsFor(name, team, posFilter) {
    const cand = playerRowsFor(name, team).filter(r => r.team === team && r.season_type === 'REG' && (!posFilter || r.position === posFilter));
    return recentGames(cand, throughWeek, lastN);
  }
  // A player who missed his team's latest game (back from injury) is projected from his season:
  // the recent window can hold just one or two games from before the absence (Mike Evans, week 11
  // 2026: projected 8.7 off one 5-target game, scored 25.9; season usage gives ~15).
  const teamLastWeek = {};
  for (const r of playerRowsAll) if (r.season_type === 'REG' && Number(r.week) <= throughWeek) teamLastWeek[r.team] = Math.max(teamLastWeek[r.team] || 0, Number(r.week));
  function windowFor(name, team) {
    if (!SEASON_FOR_RETURNERS || throughWeek < 1) return lastN;
    const mine = playerRowsFor(name, team).filter(r => r.team === team && r.season_type === 'REG' && Number(r.week) <= throughWeek);
    if (!mine.length) return lastN;
    return Math.max(...mine.map(r => Number(r.week))) < (teamLastWeek[team] || 0) ? 18 : lastN;
  }
  function avg(rows, field) {
    if (!rows.length) return 0;
    return rows.reduce((s, r) => s + (parseFloat(r[field]) || 0), 0) / rows.length;
  }

  let lgPass = null;
  function leaguePassRates() {
    if (lgPass) return lgPass;
    const t = teamRows.filter(r => r.season_type === 'REG' && Number(r.week) <= throughWeek);
    const sum = f => t.reduce((x, r) => x + (parseFloat(r[f]) || 0), 0), att = sum('attempts') || 1;
    lgPass = { ypa: sum('passing_yards') / att, td: sum('passing_tds') / att, int: sum('passing_interceptions') / att };
    return lgPass;
  }
  function projectQB(name, team, oppAbbr, { starter = true } = {}) {
    const rawRows = playerRowsFor(name, team);
    // A backup coming in may have no games in the recent window: his whole season instead (flagged).
    let usage = computePassUsage(rawRows, realName(rawRows, name), team, throughWeek, lastN), staleSample = false;
    if (!usage) { usage = computePassUsage(rawRows, realName(rawRows, name), team, throughWeek, 18); staleSample = !!usage; }
    const defAllowed = computePassDefenseAllowed(teamRows, oppAbbr, throughWeek, lastN, toNflverseAbbr);
    let rows = realQbGames(rowsFor(name, team, 'QB'));
    if (!rows.length) rows = recentGames(realQbGames(playerRowsFor(name, team).filter(r => r.team === team && r.season_type === 'REG' && r.position === 'QB' && Number(r.week) <= throughWeek)), throughWeek, 18);
    // A backup taking over: his games are mop-up snaps (Mason Rudolph 2026: 3 and 15 passes), so
    // his passing scales up to the team's season passes a game, keeping his per-pass rates.
    const teamAtt = (() => { const t = teamRows.filter(r => r.team === team && r.season_type === 'REG' && Number(r.week) <= throughWeek); return t.length ? t.reduce((x, r) => x + (parseFloat(r.attempts) || 0), 0) / t.length : null; })();
    const myAtt = avg(rows, 'attempts');
    // The passes he hasn't had a chance to throw are priced at league-average rates (his own tiny
    // sample per pass is too noisy to scale up).
    // Only this week's starter, and only one who has thrown passes for this team (a backup with no
    // history stays at zero; one who isn't starting isn't scaled up).
    const extraAtt = QB_VOLUME_FIX && starter && teamAtt && myAtt > 0 && myAtt < 0.7 * teamAtt ? QB_EXTRA_SHARE * (teamAtt - myAtt) : 0;
    const lg = leaguePassRates();
    const proj = usage ? projectPassYards(usage, defAllowed, implied[team], {}) : null;
    let passTds = avg(rows, 'passing_tds') + extraAtt * lg.td;
    if (QB_TD_PULLBACK && rows.length) {
      const season = realQbGames(playerRowsFor(name, team).filter(r => r.team === team && r.season_type === 'REG' && r.position === 'QB' && Number(r.week) <= throughWeek));
      passTds = projectPassTds({ seasonRows: season, attPerGame: myAtt + extraAtt, lgTdRate: lg.td, implied: implied[team] }) ?? passTds;
    }
    return {
      passYds: (proj ? proj.projected : avg(rows, 'passing_yards')) + extraAtt * lg.ypa,
      passTds,
      ints: avg(rows, 'passing_interceptions') + extraAtt * lg.int,
      extraAtt,
      rushYds: avg(rows, 'rushing_yards'),
      games: rows.length,
      modelUsed: !!proj, staleSample,
      // QBs get no share-based buffering the way RB/WR/TE usage does (there's normally one
      // starter, so there's no "team total" to anchor against) — a mid-season QB change (the
      // new starter's own history is a handful of mop-up snaps behind the old starter, not a
      // real sample of starter-level volume) is exactly the case a thin-sample flag is for.
      ci: usage ? getPassCI(usage.attempts) : { tier: 'low' },
    };
  }
  function projectRusher(name, team, oppAbbr) {
    const rawRows = playerRowsFor(name, team);
    // Full dataset (not rawRows) so computeRushUsage can sum every RB teammate's carries per
    // week to compute this player's share — rawRows only resolves the real nflverse name.
    // Back from an absence (no games in the window): his season instead, like projectQB.
    const usage = computeRushUsage(playerRowsAll, realName(rawRows, name), team, throughWeek, windowFor(name, team))
      || computeRushUsage(playerRowsAll, realName(rawRows, name), team, throughWeek, 18);
    if (!usage) return null;
    const defAllowed = computeRushDefenseAllowed(teamRows, oppAbbr, throughWeek, lastN, toNflverseAbbr);
    // Expected carries (snap share, depth chart, backs out) as a multiple of the recent share.
    const cm = targetModels && targetModels[team] && targetModels[team].carries;
    const e = cm && usage.recentShare > 0 && usage.teamWeightedCarriesPerGame ? cm(realName(rawRows, name)) : null;
    const carryFactor = e ? Math.max(0.3, Math.min(CARRY_CAP, e.targets / (usage.recentShare * usage.teamWeightedCarriesPerGame))) : 1;
    const proj = projectRushYards(carryFactor !== 1 ? { ...usage, recentShare: usage.recentShare * carryFactor } : usage, defAllowed, implied[team]);
    const fumPerGame = avg(rowsFor(name, team, 'RB'), 'rushing_fumbles_lost');
    return { rushYds: proj.projected, fumbles: fumPerGame, games: usage.games, ci: getRushCI(usage.carries), carryFactor, expectedCarries: e ? +(usage.recentShare * usage.teamWeightedCarriesPerGame * carryFactor).toFixed(1) : null, role: e ? roleText(e, 'RB', usage.carries / usage.games, usage.recentShare * usage.teamWeightedCarriesPerGame * carryFactor, 'carries') : '', roleRows: roleRows(e, 'RB', usage.carries / usage.games, usage.recentShare * usage.teamWeightedCarriesPerGame * carryFactor, 'carries') };
  }
  function projectReceiver(name, team, oppAbbr) {
    const rawRows = playerRowsFor(name, team);
    // Full dataset (not rawRows) so computeRecUsage can sum every teammate's targets per week
    // to compute this player's share — rawRows only resolves the real nflverse name.
    const usage = computeRecUsage(playerRowsAll, realName(rawRows, name), team, throughWeek, windowFor(name, team))
      || computeRecUsage(playerRowsAll, realName(rawRows, name), team, throughWeek, 18);
    if (!usage) return null;
    const defAllowed = computeRecDefenseAllowed(teamRows, oppAbbr, throughWeek, lastN, toNflverseAbbr);
    const T = usage.teamWeightedTargetsPerGame;
    const base = usage.recentShare != null && T ? usage.recentShare * T : usage.targets / usage.games;
    const { factor, expected } = targetFactor(realName(rawRows, name), team, base, T || undefined);
    const proj = projectRecYards(factor !== 1 && usage.recentShare != null ? { ...usage, recentShare: usage.recentShare * factor } : usage, defAllowed, implied[team]);
    const fumPerGame = avg(rowsFor(name, team, usage.position), 'receiving_fumbles_lost');
    // Receptions and TDs scale from his raw targets a game to the expected targets (the share-based
    // count above can differ from the raw one when the window is weighted).
    const rawPerGame = usage.targets / usage.games;
    const rawFactor = factor !== 1 && rawPerGame > 0 ? (base * factor) / rawPerGame : 1;
    return { recYds: proj.projected, receptions: usage.receptions / usage.games * rawFactor, fumbles: fumPerGame, games: usage.games, ci: getRecCI(usage.targets), targetFactor: rawFactor, expectedTargets: expected ? +(base * factor).toFixed(1) : null, role: expected ? roleText(expected, usage.position, rawPerGame, base * factor, 'targets') : '', roleRows: roleRows(expected, usage.position, rawPerGame, base * factor, 'targets') };
  }
  function projectTdLegs(name, position, team) {
    const rawRows = playerRowsFor(name, team);
    const usage = computePlayerUsage(rawRows, realName(rawRows, name), throughWeek, windowFor(name, team))
      || computePlayerUsage(rawRows, realName(rawRows, name), throughWeek, 18);
    const anchors = TD_LG[position];
    if (!usage || !anchors) return { rushTds: 0, recTds: 0 };
    let rushTds = 0, recTds = 0;
    if (position === 'RB' || position === 'QB') {
      const carriesPerGame = usage.carries / usage.games;
      const tdPerCarry = regress(usage.rushTds / Math.max(usage.carries, 1), anchors.tdPerCarry, usage.carries, anchors.k);
      rushTds = carriesPerGame * tdPerCarry;
    }
    if (position !== 'QB') {
      const targetsPerGame = usage.targets / usage.games;
      const kRec = anchors.kRec ?? anchors.k;
      const tdPerTarget = regress(usage.recTds / Math.max(usage.targets, 1), anchors.tdPerTarget, usage.targets, kRec);
      recTds = targetsPerGame * tdPerTarget;
    }
    return { rushTds, recTds };
  }
  // DST: the team's season averages, with defensive / fumble-return TDs at the league rate (they're
  // mostly luck). The last-5-games average let one game swing it (PIT 2026 wk 12: two defensive
  // TDs = +2.6 projected points the next week). On 2025-26 games (DK DST points, other inputs the
  // same): average miss 4.30 → 4.18 (both seasons), after a TD-heavy stretch 4.78 → 4.06.
  const regTeamRows = teamRows.filter(r => r.season_type === 'REG' && Number(r.week) <= throughWeek);
  const lgDefTds = regTeamRows.length ? regTeamRows.reduce((x, r) => x + (parseFloat(r.def_tds) || 0) + (parseFloat(r.fumble_recovery_tds) || 0), 0) / regTeamRows.length : 0.06;
  function projectDst(teamAbbr, oppAbbr) {
    const rows = recentGames(teamRows.filter(r => r.team === teamAbbr && r.season_type === 'REG'), throughWeek, 18);
    return {
      sacks: avg(rows, 'def_sacks'), ints: avg(rows, 'def_interceptions'),
      fumRec: avg(rows, 'fumble_recovery_opp'),
      defTds: lgDefTds,
      safeties: avg(rows, 'def_safeties'),
      blocks: avg(rows, 'def_punt_blocks') + avg(rows, 'def_pat_blocks') + avg(rows, 'def_fg_blocks'),
      pointsAllowed: implied[oppAbbr],
    };
  }
  // Kicking: the team's season FG (by distance) and XP rates, each pulled toward the league's by
  // KICKER_K games (lib/kicker-scoring.js uses the same weight). 864 team-games 2025-26, DK kicker
  // points missed, fit on one season and tested on the other: the recent-games average 3.935 / 4.272,
  // a flat league average 3.667 / 3.850, this 3.659 / 3.827. XPs scaled by implied points: no gain.
  function projectKicker(teamAbbr) {
    const reg = teamRows.filter(r => r.season_type === 'REG' && Number(r.week) <= throughWeek);
    const mine = KICKER_SEASON ? reg.filter(r => r.team === teamAbbr) : recentGames(teamRows.filter(r => r.team === teamAbbr && r.season_type === 'REG'), throughWeek, lastN);
    const f = field => {
      const own = avg(mine, field);
      if (!KICKER_SEASON || !reg.length) return own;
      return (own * mine.length + avg(reg, field) * KICKER_K) / (mine.length + KICKER_K);
    };
    return {
      fg019: f('fg_made_0_19'), fg2029: f('fg_made_20_29'),
      fg3039: f('fg_made_30_39'), fg4049: f('fg_made_40_49'),
      fg50: f('fg_made_50_59') + f('fg_made_60_'),
      patMade: f('pat_made'),
    };
  }

  return { rowsFor, avg, projectQB, projectRusher, projectReceiver, projectTdLegs, projectDst, projectKicker, targetFactor, tdWithRedZone };
}

// Builds the two staleness checks the main loop needs, SLATE-WIDE (every team in the upload,
// not just one game's two teams) — a team only ever appears in one game per week, so there's no
// risk of the same team's players being checked against two different "this week's active
// starter" baselines.
function buildStalenessChecks({ uploadedPlayers, playerRowsAll, throughWeek, playerRowsFor, starters = new Map() }) {
  // A team occasionally still carries a backup QB who played real snaps earlier this season
  // (injury relief, a since-resolved competition) on the uploaded slate alongside the actual
  // current starter. That backup's own historical rate stats still look like normal QB
  // production, with nothing to flag that the opportunity is gone — so without this check, the
  // model (and the optimizer built on it) would treat both as independently valuable and could
  // roster both into the same lineup, when in reality only one is actually going to play
  // meaningful snaps. Mirrors the lastWeekPlayed-over-raw-volume fix already applied to starter
  // selection elsewhere (lib/roster-pool.js etc.): whoever played the team's QB position most
  // recently is presumed the active starter; a teammate strictly behind that is presumed
  // benched, unless both played in the exact same most recent week (a real timeshare the data
  // can't resolve, so left alone rather than guessed at).
  //
  // The "most recent starter" bar is built ONLY from this week's uploaded, currently-active QBs
  // (status not OUT/IR/Doubtful/Suspended) — never from the full historical dataset blind to
  // this week's availability. Otherwise the exact case this is meant to handle backfires: if
  // the historically-most-recent QB is OUT this week, using his last game as the bar would
  // wrongly bench the guy replacing him too (he "loses" to a game played by someone who isn't
  // even playing), leaving the team with no viable QB in the pool at all instead of one.
  const activeQbLastWeekByTeam = {};
  for (const r of uploadedPlayers) {
    if (r.position !== 'QB') continue;
    const rStatus = (r.status || '').trim();
    if (rStatus === 'OUT' || rStatus === 'IR' || rStatus === 'Doubtful' || rStatus === 'Suspended') continue;
    const rTeam = toNflverseAbbr(r.teamAbbrev);
    const rRows = playerRowsFor(r.name, rTeam).filter(row => row.position === 'QB' && row.season_type === 'REG' && row.team === rTeam && Number(row.week) <= throughWeek);
    if (!rRows.length) continue;
    const lastWeek = Math.max(...rRows.map(row => Number(row.week)));
    if (!activeQbLastWeekByTeam[rTeam] || lastWeek > activeQbLastWeekByTeam[rTeam]) activeQbLastWeekByTeam[rTeam] = lastWeek;
  }
  function benchedQbNote(name, team) {
    // This week's starter from data (lib/qb-starter: nflverse's named QB unless ESPN's injury report
    // rules him out) decides first; the most-recent-starter rule below is the fallback.
    const st = starters.get(team);
    if (st?.name && st.source !== 'unverified') return same(st.name, name) ? null : `not this week's starter: ${st.note || `${st.name} starts`}. Lock them in if you know otherwise`;
    const teamMaxWeek = activeQbLastWeekByTeam[team];
    if (teamMaxWeek == null) return null;
    const rawRows = playerRowsFor(name, team).filter(r => r.position === 'QB' && r.season_type === 'REG' && r.team === team && Number(r.week) <= throughWeek);
    if (!rawRows.length) return null; // no data at all — the normal "no usage data" fallback below handles this
    const ownLastWeek = Math.max(...rawRows.map(r => Number(r.week)));
    return ownLastWeek < teamMaxWeek
      ? `not this team's most recent active starting QB (last played week ${ownLastWeek}, this week's presumed starter has played as recently as week ${teamMaxWeek}) — likely benched this week; lock them in if you know otherwise`
      : null;
  }

  // Same bug class as the QB check above, generalized to RB/WR/TE: a committee back or
  // receiver who started while the real lead was hurt still has rush/rec rate stats that look
  // like normal production, with nothing in computeRushUsage/computeRecUsage flagging that the
  // role is gone now that the starter is back. The signal here is the plainest available: did
  // this player record any stat line at all in the TEAM's own most recent completed game at
  // this position? A real rotational role shows up in that file even on a bad game (a token
  // carry/target); a scratch/demotion shows no row whatsoever.
  const mostRecentTeamWeekAtPos = {}; // "team|position" -> most recent week ANY teammate at that position recorded a stat
  for (const r of playerRowsAll) {
    if (r.season_type !== 'REG' || Number(r.week) > throughWeek) continue;
    if (r.position !== 'RB' && r.position !== 'WR' && r.position !== 'TE') continue;
    const key = r.team + '|' + r.position;
    const wk = Number(r.week);
    if (!mostRecentTeamWeekAtPos[key] || wk > mostRecentTeamWeekAtPos[key]) mostRecentTeamWeekAtPos[key] = wk;
  }
  function staleRoleNote(name, team, pos) {
    const teamMostRecent = mostRecentTeamWeekAtPos[team + '|' + pos];
    if (teamMostRecent == null) return null;
    const rawRows = playerRowsFor(name, team).filter(r => r.position === pos && r.season_type === 'REG' && r.team === team && Number(r.week) <= throughWeek);
    if (!rawRows.length) return null; // no data at all — the normal "no usage data" fallback below handles this
    const ownLastWeek = Math.max(...rawRows.map(r => Number(r.week)));
    return ownLastWeek < teamMostRecent
      ? `no recorded snap in the team's most recent game at this position (week ${teamMostRecent}) — last real stat line was week ${ownLastWeek}; likely inactive or buried on the depth chart now, not still in that old role. Treat this projection as stale; lock them in if you know otherwise`
      : null;
  }

  // The exception to staleRoleNote: a player with a real role (RB 8+ touches a game, WR/TE 3+
  // targets a game, over the games he played in the recent window) who has no stat line in the
  // team's latest game almost always missed it hurt, or (a receiver) played and wasn't targeted:
  // the stats file has no row for a game with no targets or carries. If DK
  // lists him this week he's projected on that role with a warning, not zeroed: zeroing a
  // returning lead back silently removes him from every lineup.
  function returningRoleNote(name, team, pos) {
    const all = playerRowsFor(name, team).filter(r => r.position === pos && r.season_type === 'REG' && r.team === team && Number(r.week) <= throughWeek);
    let rows = recentGames(all, throughWeek, recencyWindow(throughWeek));
    if (!rows.length) rows = all; // back from a longer absence: his role over the season
    if (!rows.length) return null;
    const roleIn = rs => { const per = f => rs.reduce((x, r) => x + (parseFloat(r[f]) || 0), 0) / rs.length; return pos === 'RB' ? per('carries') + per('targets') >= 8 : per('targets') >= 3; };
    // His season counts too: a starter playing hurt before an absence (Dallas Goedert 2026: 1-2
    // targets in weeks 11-12, then out 13-15) had no "recent" role but a real one.
    const hasRole = roleIn(rows) || (RETURN_SEASON_ROLE && roleIn(all));
    if (!hasRole) return null;
    const last = Math.max(...rows.map(r => Number(r.week)));
    return `no stats in the team's last game (last stat line week ${last}); projected on his role before that. Confirm he's active`;
  }

  // Same real gap as the main app's prop tabs (lib/roster-pool.js's unmodeledRosterTeammates) —
  // a roster-active player with zero usage history anywhere this season (an IR activation, a
  // trade addition) doesn't get projected (nothing to build a number from), but nothing was
  // flagging that his TEAMMATES' projections — who DO get modeled normally — don't account for
  // him either. DFS doesn't fetch ESPN's live roster the way the prop tabs do, but it doesn't
  // need to: the uploaded salary file itself is the authoritative "who's playing this week" list
  // (DK removes IR/inactive players from a slate), so this scans `uploadedPlayers` instead,
  // same source the QB-benched check above already uses.
  const byTeamPos = {}; // "team|position" -> [{ name, hasHistory }]
  for (const r of uploadedPlayers) {
    if (!['QB', 'RB', 'WR', 'TE'].includes(r.position)) continue;
    const rStatus = (r.status || '').trim();
    if (rStatus === 'OUT' || rStatus === 'IR' || rStatus === 'Doubtful' || rStatus === 'Suspended') continue;
    const rTeam = toNflverseAbbr(r.teamAbbrev);
    const hasHistory = playerRowsFor(r.name, rTeam).some(row => row.team === rTeam && row.position === r.position && row.season_type === 'REG');
    const key = rTeam + '|' + r.position;
    if (!byTeamPos[key]) byTeamPos[key] = [];
    byTeamPos[key].push({ name: r.name, hasHistory });
  }
  const unmodeledByTeamPos = {};
  for (const [key, list] of Object.entries(byTeamPos)) {
    const unmodeled = list.filter(x => !x.hasHistory).map(x => x.name);
    if (unmodeled.length) unmodeledByTeamPos[key] = unmodeled;
  }
  function unmodeledTeammates(name, team, pos) {
    return (unmodeledByTeamPos[team + '|' + pos] || []).filter(n => n !== name);
  }

  return { benchedQbNote, staleRoleNote, returningRoleNote, unmodeledTeammates };
}

// A player's game-to-game spread in DK points: the standard deviation of his last 8 games,
// shrunk toward a position-wide default (4 games' weight). Checked on 2025-26 player-games: about
// 17% beat projection + spread, about what a calibrated one-spread band should give (16%).
const SPREAD_DEFAULT = { QB: 7.5, RB: 6.5, WR: 6.5, TE: 5, K: 3.5, DST: 5 };
function dkSpread(pos, hist) {
  const d = SPREAD_DEFAULT[pos] ?? 6, h = hist.slice(-8);
  if (!h.length) return d;
  const m = h.reduce((a, b) => a + b, 0) / h.length, v = h.reduce((a, b) => a + (b - m) ** 2, 0) / h.length;
  return (Math.sqrt(v) * h.length + d * 4) / (h.length + 4);
}

// Projects one uploaded row against the game it belongs to. `home`/`away` are THAT row's own
// matchup (not necessarily the only game in the slate).
function projectOneRow(row, { home, away, projectors, benchedQbNote, staleRoleNote, returningRoleNote = null, rosterNote = null, kickerNote = null, forceActive = null, unmodeledTeammates, cal = null, playerRowsFor = null, throughWeek = 0 }) {
  const name = row.name, pos = row.position, team = toNflverseAbbr(row.teamAbbrev);
  const oppAbbr = team === home ? away : home;
  const salary = Number(row.salary);
  const status = (row.status || '').trim();
  const base = { id: row.id, name, pos, team: row.teamAbbrev, salary, avgPointsPerGame: Number(row.avgPointsPerGame) || 0 };

  // A player the user locked in is playing as far as we're concerned: injury statuses lag (an IR
  // activation on game day), so the availability checks below don't zero him.
  const locked = !!(forceActive && forceActive.has(row.id));
  if (!locked && (status === 'OUT' || status === 'IR' || status === 'Doubtful' || status === 'Suspended')) {
    return { ...base, points: 0, note: status, modeled: false };
  }
  const offRoster = !locked && rosterNote ? rosterNote(name, row.teamAbbrev, pos) : null;
  if (offRoster) return { ...base, points: 0, note: offRoster, modeled: false };
  let benchNote = null, returnNote = null;
  if (pos === 'QB') benchNote = benchedQbNote(name, team);
  if (pos === 'RB' || pos === 'WR' || pos === 'TE') {
    const staleNote = staleRoleNote(name, team, pos);
    if (staleNote) {
      returnNote = returningRoleNote ? returningRoleNote(name, team, pos) : null;
      if (!returnNote && locked) returnNote = 'locked in; projected on his role this season';
      if (!returnNote) return { ...base, points: 0, note: staleNote, modeled: false };
    }
  }

  const { rowsFor, avg, projectQB, projectRusher, projectReceiver, projectTdLegs, projectDst, projectKicker, targetFactor, tdWithRedZone } = projectors;
  let points = 0, note = '', modeled = true, lowSample = false, role = [], stats = [];
  const f1 = v => v.toFixed(1), f0 = v => v.toFixed(0), f2 = v => v.toFixed(2);
  if (pos === 'QB') {
    const qb = projectQB(name, team, oppAbbr, { starter: !benchNote });
    const td = projectTdLegs(name, 'QB', team);
    points = dkPassPoints(qb.passYds, qb.passTds, qb.ints) + dkRushPoints(qb.rushYds, td.rushTds, 0);
    note = `pass ${qb.passYds.toFixed(0)}yd/${qb.passTds.toFixed(1)}TD, rush ${qb.rushYds.toFixed(0)}yd/${td.rushTds.toFixed(2)}TD`;
    stats = [['Pass yards', f0(qb.passYds)], ['Pass TDs', f1(qb.passTds)], ['Interceptions', f1(qb.ints)], ['Rush yards', f0(qb.rushYds)], ['Rush TDs', f2(td.rushTds)]];
    modeled = qb.modelUsed;
    lowSample = modeled && (qb.ci.tier === 'low' || qb.staleSample);
    if (qb.staleSample) note = `last played week ${Math.max(...playerRowsFor(name, team).filter(r => r.position === 'QB' && Number(r.week) <= throughWeek).map(r => Number(r.week)))}; season rates used — ${note}`;
  } else if (pos === 'RB') {
    const ru = projectRusher(name, team, oppAbbr);
    if (!ru) return { ...base, points: base.avgPointsPerGame, note: 'no recent usage data — using provided average', modeled: false };
    const td = projectTdLegs(name, 'RB', team);
    const rbRecRows = rowsFor(name, team, 'RB');
    const tf = targetFactor ? targetFactor(rbRecRows[0]?.player_display_name || name, team, avg(rbRecRows, 'targets')).factor : 1;
    const recYdsPerGame = avg(rbRecRows, 'receiving_yards') * tf;
    const receptionsPerGame = avg(rbRecRows, 'receptions') * tf;
    const recFumPerGame = avg(rbRecRows, 'receiving_fumbles_lost');
    let rushTds = td.rushTds * ru.carryFactor, recTds = td.recTds * tf;
    const tdCur = rushTds + recTds, tdRz = tdWithRedZone ? tdWithRedZone(name, 'RB', team, tdCur, ru.carryFactor) : tdCur;
    if (tdCur > 0) { rushTds *= tdRz / tdCur; recTds *= tdRz / tdCur; } else rushTds = tdRz;
    points = dkRushPoints(ru.rushYds, rushTds, ru.fumbles) + dkRecPoints(receptionsPerGame, recYdsPerGame, recTds, recFumPerGame);
    note = `${ru.role || ''}${ru.expectedCarries != null ? ru.expectedCarries.toFixed(1) + ' car, ' : ''}rush ${ru.rushYds.toFixed(0)}yd/${rushTds.toFixed(2)}TD, rec ${receptionsPerGame.toFixed(1)}rec/${recYdsPerGame.toFixed(0)}yd/${recTds.toFixed(2)}TD`;
    role = ru.roleRows || [];
    stats = [['Carries', ru.expectedCarries != null ? f1(ru.expectedCarries) : '—'], ['Rush yards', f0(ru.rushYds)], ['Rush TDs', f2(rushTds)], ['Receptions', f1(receptionsPerGame)], ['Rec yards', f0(recYdsPerGame)], ['Rec TDs', f2(recTds)]];
    lowSample = ru.ci.tier === 'low';
    // A receiving role is a real shared play with the QB (his catches are the QB's
    // completions) the same way a WR/TE's is — a committed between-the-tackles back isn't,
    // which is why Showdown correlation logic (buildCore(), lib/dfs-optimizer.js) otherwise
    // treats RBs as having no correlation partner. 2.5+ projected receptions/game is a
    // deliberately real bar (a true receiving-down back, not an occasional check-down) —
    // below it, forcing a QB pairing would fabricate a signal that isn't actually there.
    base.recRole = receptionsPerGame >= 2.5;
  } else if (pos === 'WR' || pos === 'TE') {
    const rec = projectReceiver(name, team, oppAbbr);
    if (!rec) return { ...base, points: base.avgPointsPerGame, note: 'no recent usage data — using provided average', modeled: false };
    const td = projectTdLegs(name, pos, team);
    const recTds = td.recTds * rec.targetFactor;
    points = dkRecPoints(rec.receptions, rec.recYds, recTds, rec.fumbles);
    note = `${rec.role || ''}${rec.expectedTargets != null ? rec.expectedTargets.toFixed(1) + ' tgt, ' : ''}rec ${rec.receptions.toFixed(1)}rec/${rec.recYds.toFixed(0)}yd/${recTds.toFixed(2)}TD`;
    if (rec.expectedTargets != null) base.expectedTargets = rec.expectedTargets;
    role = rec.roleRows || [];
    stats = [['Targets', rec.expectedTargets != null ? f1(rec.expectedTargets) : '—'], ['Receptions', f1(rec.receptions)], ['Rec yards', f0(rec.recYds)], ['Rec TDs', f2(recTds)]];
    lowSample = rec.ci.tier === 'low';
  } else if (pos === 'DST') {
    const d = projectDst(team, oppAbbr);
    points = dkDstPoints(d.sacks, d.ints, d.fumRec, d.defTds, d.safeties, d.blocks, d.pointsAllowed);
    note = `${d.sacks.toFixed(1)}sk/${d.ints.toFixed(1)}int, ~${d.pointsAllowed.toFixed(1)}pts allowed (model)`;
    stats = [['Sacks', f1(d.sacks)], ['Interceptions', f1(d.ints)], ['Fumble recoveries', f1(d.fumRec)], ['Opponent points', f1(d.pointsAllowed)]];
    modeled = false; // no dedicated DST model — recency averages + our implied-points estimate
  } else if (pos === 'K') {
    const notKicking = !locked && kickerNote ? kickerNote(name, row.teamAbbrev) : null;
    if (notKicking) return { ...base, points: 0, note: notKicking, modeled: false };
    const k = projectKicker(team);
    points = dkKickerPoints(k.fg019, k.fg2029, k.fg3039, k.fg4049, k.fg50, k.patMade);
    note = 'team FG/XP rate this season, pulled toward the league (no per-kicker split in the data)';
    stats = [['Field goals', f1(k.fg019 + k.fg2029 + k.fg3039 + k.fg4049 + k.fg50)], ['50+ yard FGs', f1(k.fg50)], ['Extra points', f1(k.patMade)]];
    modeled = false;
  } else {
    return { ...base, points: base.avgPointsPerGame, note: 'unrecognized position — using provided average', modeled: false };
  }
  // A thin sample isn't just a weaker number — it's a sign the model has barely any real
  // evidence of this player's CURRENT role (a new starter whose own history is a handful of
  // snaps behind the old one, a committee back who just saw his first real touches). Flagged
  // separately from modeled/EST so a confident-looking MODEL tag never hides "this is
  // basically a guess" the way it would have for a sudden starter change.
  if (lowSample) note = `⚠ limited sample behind this projection — ${note}`;
  // Backtest calibration (lib/backtest.js → nfl_calibration): a fitted line per position on the
  // model and his season DK average, only when it beat the raw model on held-out weeks.
  // Modeled QB/RB/WR/TE only (DST and K are plain recency averages with no model to correct).
  let rawPoints = null;
  if (cal && modeled && playerRowsFor && ['QB', 'RB', 'WR', 'TE'].includes(pos)) {
    const own = playerRowsFor(name, team).filter(r => r.position === pos && r.team === team && r.season_type === 'REG' && Number(r.week) <= throughWeek);
    const avgSoFar = seasonDkAverage(pos === 'QB' ? realQbGames(own) : own, team, throughWeek); // a QB's mop-up weeks don't count
    const adj = applyDfsCalibration(points, avgSoFar, pos, cal);
    if (adj !== points) { rawPoints = +points.toFixed(2); points = adj; }
  }
  const unmodeled = unmodeledTeammates(name, team, pos);
  if (unmodeled.length) note = `⚠ ${unmodeled.join(', ')} ${unmodeled.length > 1 ? 'are' : 'is'} active with no recorded usage this season, may take touches this doesn't account for — ${note}`;
  if (returnNote) { note = `⚠ ${returnNote} — ${note}`; base.missedLastGame = true; }
  // Game-to-game spread of his DK points (upside, for tournament lineups): see dkSpread.
  const hist = playerRowsFor ? playerRowsFor(name, team).filter(r => r.position === pos && r.team === team && r.season_type === 'REG' && Number(r.week) <= throughWeek).sort((a, b) => a.week - b.week).map(pos === 'K' ? dkKickerActual : dkActualPoints) : [];
  // (Kickers used dkActualPoints, which has no kicking: every kicker's spread read ~1 point, so the
  // simulation treated them as near-certain, e.g. Ka'imi Fairbairn 2026 wk 13 in 13-16 of 20.)
  base.sd = +dkSpread(pos, hist).toFixed(2);
  // The player panel: role rows, projected stat line, and short warnings.
  const flags = [];
  if (benchNote) flags.push(benchNote);
  if (returnNote) flags.push(returnNote);
  if (lowSample) flags.push('Limited track record behind this number');
  if (unmodeled.length) flags.push(`No stats yet for ${unmodeled.join(', ')}, who may take some of his work`);
  if (pos === 'K') flags.push('Kicking is projected from the team, not the kicker');
  base.breakdown = { role, stats, flags, ...(rawPoints != null ? { beforeCalibration: rawPoints } : {}) };
  if (benchNote) return { ...base, points: +points.toFixed(2), note: `⚠ ${benchNote}`, modeled, lowSample, benched: true };
  return { ...base, points: +points.toFixed(2), ...(rawPoints != null ? { rawPoints } : {}), note, modeled, lowSample, unmodeledTeammates: unmodeled };
}

// Builds a single game's context (team efficiency -> implied points -> win prob) from already-
// fetched teamRows. Shared by both entry points below.
// The full game context (lib/dfs-game-context.js): QB status, rest, weather, game calibration and
// the Vegas implied team totals, the same inputs the Slate tab uses.
async function buildGame(teamRows, awayAbbr, homeAbbr, throughWeek, lastN, { playerRowsAll = null, games = null, year = null, cal = null } = {}) {
  const away = toNflverseAbbr(awayAbbr), home = toNflverseAbbr(homeAbbr);
  const g = games ? games.find(x => Number(x.season) === Number(year) && Number(x.week) === throughWeek + 1 && x.home_team === home && x.away_team === away) : null;
  const weather = g ? await forecastWeather(g) : null;
  const leagueRoster = await fetchNflverseRoster(year).catch(() => null); // a released QB isn't the QB1 to measure against
  const departed = leagueRoster ? (name, team) => departedFrom(leagueRoster, name, team) : null;
  const { model, implied } = dfsGameContext({ teamRows, playerRows: playerRowsAll ? playerRowsAll.filter(r => Number(r.week) <= throughWeek) : null, games, season: year, week: throughWeek + 1, home, away, lastN, cal, weather, departed });
  return { away, home, model, implied };
}

// DK Showdown: one game, every uploaded FLEX-priced row plays in it. `uploadedPlayers` is the
// parsed salary-sheet rows for Roster Position === 'FLEX' only (one row per distinct player/
// DST/K — the CPT-priced duplicate rows are 1.5x salary for the same entity and aren't needed
// here, since CPT scoring/salary is always derivable as 1.5x of the FLEX projection).
async function buildDfsProjections({ uploadedPlayers, year, awayAbbr, homeAbbr, lockedIds = [] }) {
  const forceActive = new Set(lockedIds);
  const [playerRowsAll, teamRows, cal] = await Promise.all([
    fetchPlayerWeekStats(year),
    fetchTeamWeekStats(year),
    loadCalibration().then(withDefaultDfsCalibration),
  ]);
  if (!playerRowsAll?.length || !teamRows?.length) {
    throw new Error('Player or team stats unavailable from nflverse right now');
  }

  const away = toNflverseAbbr(awayAbbr), home = toNflverseAbbr(homeAbbr);
  const throughWeek = Math.min(lastCompletedWeek(playerRowsAll, away), lastCompletedWeek(playerRowsAll, home));
  const lastN = recencyWindow(throughWeek);

  const { byNormName, byNormNameNoSuffix } = buildNameIndex(playerRowsAll);
  const playerRowsFor = makePlayerRowsFor(byNormName, byNormNameNoSuffix);
  const games = await fetchGames().catch(() => null);
  const { model, implied } = await buildGame(teamRows, awayAbbr, homeAbbr, throughWeek, lastN, { playerRowsAll, games, year, cal });
  const rosterNote = await buildRosterNote(uploadedPlayers.map(r => r.teamAbbrev), year);
  const kickerNote = makeKickerNote({ uploadedPlayers, playerRowsAll, throughWeek, rosterNote, forceActive });
  const [targetModels, redZone] = await Promise.all([
    buildTargetModels({ uploadedPlayers, playerRowsAll, teams: [home, away], throughWeek, year, playerRowsFor, rosterNote, forceActive }),
    loadRedZone(year, throughWeek),
  ]);
  const projectors = createGameProjectors({ playerRowsAll, teamRows, implied, home, away, throughWeek, lastN, playerRowsFor, targetModels, redZone });
  const starters = await resolveStarters([[awayAbbr, homeAbbr]], year, throughWeek + 1, playerRowsAll);
  const { benchedQbNote, staleRoleNote, returningRoleNote, unmodeledTeammates } = buildStalenessChecks({ uploadedPlayers, playerRowsAll, throughWeek, playerRowsFor, starters });

  const results = uploadedPlayers.map(row => projectOneRow(row, { home, away, projectors, benchedQbNote, staleRoleNote, returningRoleNote, rosterNote, kickerNote, forceActive, unmodeledTeammates, cal, playerRowsFor, throughWeek }));

  return { week: throughWeek + 1, throughWeek, year, home, away, model, players: results, calibrated: dfsCalibrated(cal) };
}

// DK Classic: a full multi-game slate. `uploadedPlayers` rows must each carry their OWN
// `awayAbbr`/`homeAbbr` (parsed client-side from that row's Game Info cell — different rows can
// be different games, unlike Showdown where every row shares the one uploaded matchup).
async function buildClassicProjections({ uploadedPlayers, year, lockedIds = [] }) {
  const forceActive = new Set(lockedIds);
  const [playerRowsAll, teamRows, cal] = await Promise.all([
    fetchPlayerWeekStats(year),
    fetchTeamWeekStats(year),
    loadCalibration().then(withDefaultDfsCalibration),
  ]);
  if (!playerRowsAll?.length || !teamRows?.length) {
    throw new Error('Player or team stats unavailable from nflverse right now');
  }

  const byGame = {};
  for (const row of uploadedPlayers) {
    const key = row.awayAbbr + '@' + row.homeAbbr;
    if (!byGame[key]) byGame[key] = [];
    byGame[key].push(row);
  }

  // throughWeek is computed SLATE-WIDE (every team in the upload), not per game — every game in
  // a real Classic slate is from the same week, so this just needs one consistent answer, the
  // same reasoning buildDfsProjections already uses across its one game's two teams.
  const allAbbrs = [...new Set(uploadedPlayers.flatMap(r => [r.awayAbbr, r.homeAbbr]))].map(toNflverseAbbr);
  const throughWeek = allAbbrs.length ? Math.min(...allAbbrs.map(a => lastCompletedWeek(playerRowsAll, a))) : 0;
  const lastN = recencyWindow(throughWeek);

  const { byNormName, byNormNameNoSuffix } = buildNameIndex(playerRowsAll);
  const playerRowsFor = makePlayerRowsFor(byNormName, byNormNameNoSuffix);
  const starters = await resolveStarters(Object.keys(byGame).map(k => k.split('@')), year, throughWeek + 1, playerRowsAll);
  const { benchedQbNote, staleRoleNote, returningRoleNote, unmodeledTeammates } = buildStalenessChecks({ uploadedPlayers, playerRowsAll, throughWeek, playerRowsFor, starters });

  const rosterNote = await buildRosterNote(uploadedPlayers.map(r => r.teamAbbrev), year);
  const kickerNote = makeKickerNote({ uploadedPlayers, playerRowsAll, throughWeek, rosterNote, forceActive });
  const slateGames = await fetchGames().catch(() => null);
  const [targetModels, redZone] = await Promise.all([
    buildTargetModels({ uploadedPlayers, playerRowsAll, teams: allAbbrs, throughWeek, year, playerRowsFor, rosterNote, forceActive }),
    loadRedZone(year, throughWeek),
  ]);
  const results = [];
  const games = [];
  for (const [key, rowsForGame] of Object.entries(byGame)) {
    const [awayAbbr, homeAbbr] = key.split('@');
    const { away, home, model, implied } = await buildGame(teamRows, awayAbbr, homeAbbr, throughWeek, lastN, { playerRowsAll, games: slateGames, year, cal });
    games.push({ awayAbbr, homeAbbr, away, home, model });
    const projectors = createGameProjectors({ playerRowsAll, teamRows, implied, home, away, throughWeek, lastN, playerRowsFor, targetModels, redZone });
    for (const row of rowsForGame) {
      results.push(projectOneRow(row, { home, away, projectors, benchedQbNote, staleRoleNote, returningRoleNote, rosterNote, kickerNote, forceActive, unmodeledTeammates, cal, playerRowsFor, throughWeek }));
    }
  }

  return { week: throughWeek + 1, throughWeek, year, games, players: results, calibrated: dfsCalibrated(cal) };
}

// Which kicker kicks. Kicker projections come from the TEAM's field-goal / extra-point rates, so
// every K on a team got the same projection: 2026 wk 13 KC@LA, Joshua Karty (LA, listed K, no
// attempts all season) projected like Brandon McManus and both made lineups. A kicker projects
// only if he took kicks for this team in its last 3 games, or if no kicker who did is available
// (the regular is Out / off the roster and a new one is in). A lock overrides.
function makeKickerNote({ uploadedPlayers, playerRowsAll, throughWeek, rosterNote, forceActive }) {
  const kicks = r => (parseFloat(r.fg_att) || 0) + (parseFloat(r.pat_att) || 0);
  const bare = s => String(s || '').toLowerCase().replace(/[.'’]/g, '').replace(/\s+(jr|sr|ii|iii|iv|v)$/, '').replace(/\s+/g, ' ').trim();
  const recentKickers = {}; // dk team -> Set(bare name) with kicks in the team's last 3 games
  const teamOf = t => toNflverseAbbr(t);
  for (const t of new Set(uploadedPlayers.map(r => r.teamAbbrev))) {
    const rows = playerRowsAll.filter(r => r.team === teamOf(t) && r.season_type === 'REG' && Number(r.week) <= throughWeek);
    const weeks = [...new Set(rows.map(r => Number(r.week)))].sort((a, b) => a - b).slice(-3);
    recentKickers[t] = new Set(rows.filter(r => r.position === 'K' && weeks.includes(Number(r.week)) && kicks(r) > 0).map(r => bare(r.player_display_name)));
  }
  const available = r => forceActive.has(r.id) || (!['OUT', 'IR', 'Doubtful', 'Suspended'].includes((r.status || '').trim()) && !(rosterNote && rosterNote(r.name, r.teamAbbrev, 'K')));
  return (name, dkTeam) => {
    const recent = recentKickers[dkTeam];
    if (!recent || !recent.size || recent.has(bare(name))) return null;
    const regularAvailable = uploadedPlayers.some(r => r.position === 'K' && r.teamAbbrev === dkTeam && recent.has(bare(r.name)) && available(r));
    return regularAvailable ? `hasn't kicked for ${dkTeam} in its last 3 games. Lock him in if he's kicking` : null;
  };
}

// Red-zone shares from this season's play-by-play through the last completed week; null when the
// file can't be had (then TDs use the per-carry/target rates alone).
async function loadRedZone(year, throughWeek) {
  try { const rows = await fetchPbp(year); return rows && rows.length ? computeRedZoneStats(rows, throughWeek) : null; }
  catch { return null; }
}

// Expected-target models per team (lib/expected-targets.js). A teammate counts as out when the
// upload marks him Out / IR / Doubtful / Suspended, the roster checks rule him out, or he isn't in
// the upload at all; a locked player is never out. No snap data → no models (recent share as before).
async function buildTargetModels({ uploadedPlayers, playerRowsAll, teams, throughWeek, year, playerRowsFor, rosterNote, forceActive }) {
  const [snaps, depth] = await Promise.all([fetchSnapIndex(year).catch(() => null), fetchDepthIndex(year).catch(() => null)]);
  if (!snaps) return null;
  const available = new Set();
  for (const r of uploadedPlayers) {
    const team = toNflverseAbbr(r.teamAbbrev);
    const rows = playerRowsFor(r.name, team);
    const nfl = rows.length ? rows[0].player_display_name : r.name;
    const st = (r.status || '').trim();
    const out = !forceActive.has(r.id) && (['OUT', 'IR', 'Doubtful', 'Suspended'].includes(st) || (rosterNote && rosterNote(r.name, r.teamAbbrev, r.position)));
    if (!out) available.add(team + '|' + nfl);
  }
  const models = {};
  for (const team of teams) {
    const isOut = n => !available.has(team + '|' + n);
    models[team] = teamTargetModel({ rows: playerRowsAll, team, throughWeek, snaps, depth, isOut });
    models[team].carries = teamTargetModel({ rows: playerRowsAll, team, throughWeek, snaps, depth, isOut, field: 'carries' });
  }
  return models;
}

// DK lists players who can't play: its salary file keeps practice-squad players and has no usable
// status column. ESPN's team roster is the check: it leaves practice-squad players off and marks
// Out / IR. Returns rosterNote(name, dkTeamAbbr, pos) → why he's unavailable, or null. A roster
// that didn't load (or looks incomplete) checks nothing, so a network problem never zeroes a team.
const DK_TO_ESPN = { WAS: 'WSH', JAC: 'JAX', LVR: 'LV' };
function findOnRoster(roster, name, pos) {
  const exact = getRosterEntry(roster, name);
  if (exact) return exact;
  // Nicknames ("Gabe" / "Gabriel"): same last name, first initial and position, when unique.
  const parts = rosterName(name).replace(/\s+(jr|sr|ii|iii|iv|v)$/, '').split(' ');
  if (parts.length < 2) return null;
  const initial = parts[0][0], last = parts.slice(1).join(' ');
  const hits = Object.entries(roster).filter(([k, e]) => { const kp = k.replace(/\s+(jr|sr|ii|iii|iv|v)$/, '').split(' '); return e.position === pos && kp[0][0] === initial && kp.slice(1).join(' ') === last; });
  return hits.length === 1 ? hits[0][1] : null;
}
// league: nflverse's roster index (lib/nflverse-roster.js), a second check for practice-squad
// moves ESPN hasn't caught up with.
function makeRosterNote(rosters, league = null) {
  return (name, dkTeam, pos) => {
    if (!['QB', 'RB', 'WR', 'TE', 'K'].includes(pos)) return null;
    const roster = rosters[dkTeam];
    if (roster && Object.keys(roster).length >= 30) {
      const entry = findOnRoster(roster, name, pos);
      if (!entry) return 'not on the active roster (practice squad, released or moved). Lock him in if you know otherwise';
      if (entry.definitelyOut) return `${entry.injuryStatus || 'Out'} this week`;
    }
    const why = league ? nflverseRosterNote(league, name, dkTeam) : null;
    return why ? `${why} per the league's roster. Lock him in if he's been called up` : null;
  };
}
async function buildRosterNote(dkTeams, season = null) {
  const rosters = {};
  const [league] = await Promise.all([
    season ? fetchNflverseRoster(season).catch(() => null) : null,
    ...[...new Set(dkTeams.filter(Boolean))].map(async t => { rosters[t] = await fetchTeamRoster(DK_TO_ESPN[t] || t).catch(() => null); }),
  ]);
  return makeRosterNote(rosters, league);
}

// This week's starting QB per team (lib/qb-starter), for every game in the upload: nflverse's
// named starter unless ESPN's injury report rules him out. Network trouble → an empty map, and the
// most-recent-starter rule in buildStalenessChecks applies as before.
async function resolveStarters(pairs, year, week, playerRowsAll) {
  const out = new Map();
  try {
    const games = await fetchGames().catch(() => null);
    await Promise.all(pairs.map(async ([awayAbbr, homeAbbr]) => {
      const m = games ? getMarketContext(games, year, week, awayAbbr, homeAbbr) : {};
      await Promise.all([[awayAbbr, m.awayQbName], [homeAbbr, m.homeQbName]].map(async ([abbr, named]) => {
        const r = await resolveStarter({ teamAbbr: abbr, namedQb: named || null, playerRows: playerRowsAll }).catch(() => null);
        if (r) out.set(toNflverseAbbr(abbr), r);
      }));
    }));
  } catch { /* fall back to the recency rule */ }
  return out;
}

// Which positions' DFS points the saved calibration changes (for the UI note).
function dfsCalibrated(cal) {
  return ['QB', 'RB', 'WR', 'TE'].filter(p => !!cal?.['dfs_' + p.toLowerCase()]?.line);
}

module.exports = {
  buildDfsProjections, buildClassicProjections, normalizeName,
  // for lib/backtest.js, which replays past weeks through the same projectors
  setQbVolumeFix, setQbTdPullback, setReturnSeasonRole, setRzScaleWithRole, setKickerSeason, setCarryCap, makeKickerNote, createGameProjectors, projectOneRow, buildNameIndex, makePlayerRowsFor, dkActualPoints, seasonDkAverage, redZoneTds,
  buildStalenessChecks, makeRosterNote, setSeasonForReturners, // tests / backtest
};
