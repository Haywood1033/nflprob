const { attachPropLines } = require('../lib/espn-props.js');
const { fetchWeekSchedule, seasonFromQuery } = require('../lib/schedule.js');
const { fetchTeamWeekStats, computeTeamEfficiency } = require('../lib/nflverse.js');
const { fetchPlayerWeekStats, toNflverseAbbr } = require('../lib/player-stats.js');
const { fetchGameWeather } = require('../lib/weather.js');
const { buildGameModel } = require('../lib/team-scoring.js');
const { computePassUsage, computePassDefenseAllowed, projectPassYards, getPassSignals, withoutMopUp, withTeamPassVolume, realQbGames, projectPassTds, leagueTdRate, passTdOverChance } = require('../lib/pass-scoring.js');
const { projectFgMade, fgOverChance, teamKicker } = require('../lib/kicker-scoring.js');
const { priceCount } = require('../lib/prop-ev.js');
const { normalizeName } = require('../lib/roster.js');
const { recencyWindow, recentGames } = require('../lib/recency-window.js');
const { fetchTeamRoster, isHealthy, getRosterEntry } = require('../lib/roster.js');
const { poolFromRoster } = require('../lib/roster-pool.js');
const { fetchGames, getMarketContext, propsGameModel } = require('../lib/vegas-lines.js');
const { pickConfirmedStarter } = require('../lib/qb-status.js');
const { resolveStarter, same } = require('../lib/qb-starter.js');

const { playerDetail } = require('../lib/player-detail.js');
const { loadCalibration, applyYardsCalibration, seasonAverage } = require('../lib/calibration.js');

let cache = { data: null, timestamp: null, key: null };
let kCache = { data: null, timestamp: null, key: null };
const CACHE_TTL = 30 * 60 * 1000;

// Recency-limited, same reasoning as poolFromRoster's fix: rank by who's actually throwing
// the ball lately, not by whoever accumulated the most attempts earlier in the season.
function starterQbForTeamFallback(playerRows, teamEspnAbbr, throughWeek) {
  const team = toNflverseAbbr(teamEspnAbbr);
  const lastN = recencyWindow(throughWeek);
  const teamRows = playerRows.filter(r => r.team === team && r.position === 'QB' && r.season_type === 'REG');

  const byName = {};
  for (const r of teamRows) {
    if (!byName[r.player_display_name]) byName[r.player_display_name] = [];
    byName[r.player_display_name].push(r);
  }
  return Object.entries(byName)
    .map(([name, rows]) => {
      const recent = recentGames(rows, throughWeek, lastN);
      const attempts = recent.reduce((s, r) => s + (parseFloat(r.attempts) || 0), 0);
      const lastWeekPlayed = recent.length ? Math.max(...recent.map(r => Number(r.week))) : -1;
      return { name, histTeam: team, volume: attempts, lastWeekPlayed };
    })
    // Who played most recently wins first — see lib/roster-pool.js's poolFromRoster for the
    // full reasoning (a QB benched after week 2 shouldn't keep outranking the guy who started
    // week 3 just because 2 games' attempts add up to more than 1 game's worth).
    .sort((a, b) => b.lastWeekPlayed - a.lastWeekPlayed || b.volume - a.volume);
}

module.exports = async function handler(req, res) {
  if (req.method !== 'GET') return res.status(405).json({ error: 'GET only' });

  const week = req.query.week;
  const year = seasonFromQuery(req.query);
  if (!week) return res.status(400).json({ error: 'week query param required, e.g. ?week=1' });
  const cacheKey = `${year}|${week}`;

  // ?view=kickers: each team's kicker, projected field goals made (lib/kicker-scoring.js).
  if (req.query.view === 'kickers') return kickers(req, res, { week, year, cacheKey });

  const age = cache.timestamp ? Date.now() - cache.timestamp : Infinity;
  if (cache.key === cacheKey && age < CACHE_TTL && cache.data) {
    return res.status(200).json({ ...cache.data, cached: true });
  }

  const start = Date.now();
  const schedule = await fetchWeekSchedule(year, week);
  if (!schedule?.length) {
    // See api/team-model.js's identical fallback for the reasoning — a transient ESPN hiccup
    // shouldn't wipe out a session that already saw real data for this week.
    if (cache.key === cacheKey && cache.data) return res.status(200).json({ ...cache.data, cached: true, stale: true });
    return res.status(200).json({ week, players: [], error: 'No schedule found' });
  }

  const [teamRows, playerRows] = await Promise.all([
    fetchTeamWeekStats(year),
    fetchPlayerWeekStats(year),
  ]);
  if (!playerRows?.length) return res.status(200).json({ week, players: [], error: 'Player stats unavailable' });

  const distinctAbbrs = [...new Set(schedule.flatMap(g => [g.homeAbbr, g.awayAbbr]))];

  const [rosterEntries, marketGames] = await Promise.all([
    Promise.all(distinctAbbrs.map(async abbr => [abbr, await fetchTeamRoster(abbr)])),
    fetchGames().catch(() => null),
  ]);
  // Each game's own kickoff-hour forecast (see api/team-model.js).
  const weather = await fetchGameWeather(schedule.map(g => ({
    key: g.gameId, homeTeam: g.homeTeam, date: g.date, indoor: g.indoor, neutralSite: g.neutralSite,
    roof: getMarketContext(marketGames, year, week, g.awayAbbr, g.homeAbbr).roof,
  })));
  const rosterCache = Object.fromEntries(rosterEntries);

  const throughWeek = Number(week) - 1;
  const cal = await loadCalibration(); // backtest-fitted yardage calibration; none = the raw model
  const players = [];

  for (const g of schedule) {
    const homeEff = teamRows ? computeTeamEfficiency(teamRows, g.homeAbbr, throughWeek) : null;
    const awayEff = teamRows ? computeTeamEfficiency(teamRows, g.awayAbbr, throughWeek) : null;
    const model = propsGameModel(buildGameModel(homeEff, awayEff, { neutralSite: g.neutralSite }), marketGames, year, week, g); // Vegas implied totals when there's a line
    const gameWeather = weather[g.gameId] || {};

    const teamsInGame = [
      { abbr: g.homeAbbr, name: g.homeTeam, oppAbbr: g.awayAbbr, implied: model.homeImplied },
      { abbr: g.awayAbbr, name: g.awayTeam, oppAbbr: g.homeAbbr, implied: model.awayImplied },
    ];

    for (const t of teamsInGame) {
      const roster = rosterCache[t.abbr];

      const candidates = poolFromRoster(roster, playerRows, ['QB'], 'attempts', 3, throughWeek)
        || starterQbForTeamFallback(playerRows, t.abbr, throughWeek);
      if (!candidates?.length) continue;
      // nflverse's own confirmed-starter field (same one lib/qb-status.js uses) overrides the
      // lastWeekPlayed-based guess above whenever it's available — see pickConfirmedStarter's
      // comment in lib/qb-status.js for the real case (Lamar Jackson's return) this fixes.
      const market = getMarketContext(marketGames, year, week, g.awayAbbr, g.homeAbbr);
      // The starter: nflverse's named QB unless ESPN's injury report rules him out (lib/qb-starter).
      const resolved = await resolveStarter({ teamAbbr: t.abbr, namedQb: t.abbr === g.homeAbbr ? market.homeQbName : market.awayQbName, playerRows, roster });
      let starter = pickConfirmedStarter(candidates, resolved.name);
      // A backup coming in may have no games in the recent window, so he's not in the pool yet.
      if (resolved.name && !same(starter.name, resolved.name)) starter = { name: resolved.name, histTeam: toNflverseAbbr(t.abbr), position: 'QB' };

      // No games in the recent window (a backup who last played weeks ago): his whole season instead,
      // flagged as a thin, older sample rather than dropped.
      let usage = computePassUsage(playerRows, starter.name, starter.histTeam, throughWeek, recencyWindow(throughWeek)), staleSample = false;
      if (!usage) { usage = computePassUsage(playerRows, starter.name, starter.histTeam, throughWeek, 18); staleSample = !!usage; }
      if (!usage) continue;
      usage = withTeamPassVolume(usage, teamRows, toNflverseAbbr(t.abbr), throughWeek); // a short-sample starter: half the team's missing passes
      const defAllowed = computePassDefenseAllowed(teamRows, t.oppAbbr, throughWeek, recencyWindow(throughWeek), toNflverseAbbr);
      const rawProj = projectPassYards(usage, defAllowed, t.implied, { weather: gameWeather });
      if (!rawProj) continue;
      const sig = getPassSignals(usage, defAllowed, rawProj); // signal thresholds were set on the raw projection
      const proj = applyYardsCalibration(rawProj, seasonAverage(withoutMopUp(playerRows, starter.name, starter.histTeam), starter.name, starter.histTeam, throughWeek, 'passing_yards'), 'pass', cal);
      const rosterEntry = getRosterEntry(roster, starter.name);
      // Passing TDs (lib/pass-scoring.js projectPassTds; the same model DFS uses).
      const tdSeason = realQbGames(playerRows.filter(r => r.player_display_name === starter.name && r.team === starter.histTeam && r.position === 'QB' && r.season_type === 'REG' && Number(r.week) <= throughWeek));
      const projTds = projectPassTds({ seasonRows: tdSeason, attPerGame: usage.games ? usage.attempts / usage.games : null, lgTdRate: leagueTdRate(teamRows, throughWeek), implied: t.implied });
      const tdPct = line => (projTds == null ? null : +(passTdOverChance(projTds, line) * 100).toFixed(1));
      const seasonTds = tdSeason.length ? +(tdSeason.reduce((x, r) => x + (parseFloat(r.passing_tds) || 0), 0) / tdSeason.length).toFixed(2) : null;

      players.push({
        projTds: projTds == null ? null : +projTds.toFixed(2),
        tdOver: projTds == null ? null : { '0.5': tdPct(0.5), '1.5': tdPct(1.5), '2.5': tdPct(2.5) },
        seasonTds,
        name: starter.name,
        team: t.name,
        opponent: teamsInGame.find(x => x.abbr !== t.abbr).name,
        gameId: g.gameId,
        kickoff: g.date || null, // plays from a game that has kicked off leave the headline lists (app.html gameStarted)
        projected: proj.projected,
        floor: proj.floor,
        ceiling: proj.ceiling,
        attempts: usage.attempts,
        signals: sig.signals,
        signalCount: sig.count,
        badge: sig.badge,
        ci: sig.ci,
        injured: !isHealthy(roster, starter.name),
        starterNote: resolved.note || null, staleSample,
        injuryStatus: rosterEntry?.injuryStatus || null,
        detail: playerDetail(playerRows, { name: starter.name, team: starter.histTeam, position: 'QB', oppAbbr: toNflverseAbbr(t.oppAbbr), market: 'pass', throughWeek }),
      });
    }
  }

  players.sort((a, b) => b.projected - a.projected);
  // The book's pre-game line for each player (ESPN), priced against the model.
  const lineInfo = await attachPropLines(players, schedule, rosterCache, 'pass_yds');
  await attachPropLines(players, schedule, rosterCache, 'pass_tds', { field: 'tdLine', price: (p, l) => priceCount(p.projTds, x => passTdOverChance(p.projTds, x), l) });

  const data = { week, year, players, lines: lineInfo, timestamp: Date.now(), elapsed: Date.now() - start };
  cache = { data, timestamp: Date.now(), key: cacheKey };
  // Short CDN cache — see api/props.js for the reasoning (60s balances "tabs feel slow with
  // zero edge caching" against "a deploy looks broken for 30+ minutes," which the old
  // no-store/long-s-maxage extremes each hit).
  res.setHeader('Cache-Control', 's-maxage=60, stale-while-revalidate=30');
  return res.status(200).json(data);
};

// Kickers: one per team this week, projected field goals made and the chance of 1+, 2+, 3+.
async function kickers(req, res, { week, year, cacheKey }) {
  const age = kCache.timestamp ? Date.now() - kCache.timestamp : Infinity;
  if (kCache.key === cacheKey && age < CACHE_TTL && kCache.data) return res.status(200).json({ ...kCache.data, cached: true });
  const schedule = await fetchWeekSchedule(year, week);
  if (!schedule?.length) {
    if (kCache.key === cacheKey && kCache.data) return res.status(200).json({ ...kCache.data, cached: true, stale: true });
    return res.status(200).json({ week, players: [], error: 'No schedule found' });
  }
  const [teamRows, playerRows] = await Promise.all([fetchTeamWeekStats(year), fetchPlayerWeekStats(year)]);
  if (!teamRows?.length) return res.status(200).json({ week, players: [], error: 'Team stats unavailable' });
  const throughWeek = Number(week) - 1;
  const abbrs = [...new Set(schedule.flatMap(g => [g.homeAbbr, g.awayAbbr]))];
  const rosterCache = Object.fromEntries(await Promise.all(abbrs.map(async a => [a, await fetchTeamRoster(a)])));
  const players = [];
  for (const g of schedule) {
    for (const [abbr, name, oppName] of [[g.homeAbbr, g.homeTeam, g.awayTeam], [g.awayAbbr, g.awayTeam, g.homeTeam]]) {
      const team = toNflverseAbbr(abbr);
      const proj = projectFgMade(teamRows, team, throughWeek);
      if (!proj) continue;
      const k = teamKicker(playerRows || [], team, throughWeek, rosterCache[abbr], normalizeName);
      players.push({
        name: k ? k.name : `${name} kicker`, newKicker: !!(k && !k.history),
        position: 'K', team: name, opponent: oppName, gameId: g.gameId, kickoff: g.date || null,
        ...proj,
      });
    }
  }
  players.sort((a, b) => b.projected - a.projected);
  const lines = await attachPropLines(players.filter(p => !/ kicker$/.test(p.name)), schedule, rosterCache, 'fg_made', { price: (p, l) => priceCount(p.projected, x => fgOverChance(p.projected, x) / 100, l) });
  const data = { week, year, players, lines, timestamp: Date.now() };
  kCache = { data, timestamp: Date.now(), key: cacheKey };
  res.setHeader('Cache-Control', 's-maxage=60, stale-while-revalidate=30');
  return res.status(200).json(data);
}
