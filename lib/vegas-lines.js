// lib/vegas-lines.js — real market lines (spread/total/moneyline), real rest days, and
// stadium roof/surface, all from nflverse's schedules release (same file lib/nflverse-games.js
// already fetches for grading, so this adds no new fetch cost).
//
// VERIFIED live against the real file: betting columns (spread_line/total_line/moneylines)
// are populated roughly from the current week through ~1 week out, and genuinely blank for
// games further in the future — that's the file reflecting real market reality (no book has
// posted a number yet), not a parsing bug. away_rest/home_rest and roof/surface are populated
// for every week, including far-future ones, since those come from the schedule itself.
//
// SIGN CONVENTION (derived from real rows, since nflverse's own docs are easy to misread):
// spread_line is the AWAY team's spread as a bettor would write it — negative means the away
// team is favored by that many points, positive means the away team is the underdog (i.e. the
// home team is favored). Verified against two real 2026 rows:
//   2026_04_PIT_CLE: spread_line=-2.5, away(PIT) moneyline=-148 (favorite)   → away favored ✓.
//   2026_04_NE_BUF:  spread_line=7,    away(NE)  moneyline=+275 (underdog)  → away underdog ✓.
const { fetchGames } = require('./nflverse-games.js');
const { toNflverseAbbr } = require('./nflverse.js');

function num(v) {
  const n = parseFloat(v);
  return Number.isFinite(n) ? n : null;
}

function findGameRow(games, season, week, awayAbbr, homeAbbr) {
  const away = toNflverseAbbr(awayAbbr), home = toNflverseAbbr(homeAbbr);
  return games.find(g =>
    Number(g.season) === Number(season) &&
    Number(g.week) === Number(week) &&
    g.game_type === 'REG' &&
    g.away_team === away && g.home_team === home
  ) || null;
}

// Classic NFL margin-distribution clusters (3 and 7 dominate; 6/10/4/1/14 cover most of the
// rest of the long tail). A line sitting within half a point of one of these means a single
// score swings the bet across the number — real "hook" risk, independent of which side you're
// on.
const KEY_NUMBERS = [3, 7, 6, 10, 4, 1, 14];
function nearestKeyNumber(absMargin) {
  let nearest = null, dist = Infinity;
  for (const k of KEY_NUMBERS) {
    const d = Math.abs(absMargin - k);
    if (d < dist) { dist = d; nearest = k; }
  }
  return { nearestKeyNumber: nearest, distance: +dist.toFixed(1) };
}
function keyNumberRisk(spreadLine) {
  if (spreadLine == null) return null;
  const { nearestKeyNumber: k, distance } = nearestKeyNumber(Math.abs(spreadLine));
  return { nearestKeyNumber: k, distance, onHook: distance <= 0.5 };
}

// A standard 6-point teaser moves the line 6 points in the bettor's favor on each leg. If that
// shift carries the spread across (not just near) a key number, the teaser is "crossing" one of
// the real clusters where margins pile up — the entire reason teasers built around 3-and-7
// crossings are a known structural edge rather than just free points.
const TEASER_POINTS = 6;
// The teaser leg that has paid: the underdog at +1.5 to +2.5, teased 6 points to +7.5 to +8.5.
// Closing lines 2018-26 regular season: 298 of 385 won (77.4%), 79.0% of 324 with a total of 49 or
// less, above the 73.9% a 2-team teaser at -120 needs in 8 of 9 seasons. Favorites at -7.5 to -8.5
// (the other classic leg) won 69.8%, below break-even, so they aren't flagged.
// spreadLine: the home team's expected margin (nflverse); side 'home' | 'away'.
// Only with a total of 49 or less: with higher totals the same legs won 42 of 61 (68.9%).
function teaserLeg(spreadLine, totalLine) {
  if (spreadLine == null || totalLine == null || totalLine > 49) return null;
  const dogLine = Math.abs(spreadLine);
  if (dogLine < 1.5 || dogLine > 2.5) return null;
  return { side: spreadLine > 0 ? 'away' : 'home', line: dogLine, teased: dogLine + TEASER_POINTS, strong: totalLine != null && totalLine <= 49 };
}

function teaserCrossings(spreadLine, points = TEASER_POINTS) {
  if (spreadLine == null) return [];
  // Teasing always buys points toward the underdog side regardless of which team you bet, so
  // model it directionlessly: the number shifts by `points` away from zero on the favorite's
  // side. Concretely: shift the raw line by -points (bettor takes the favored side cheaper) AND
  // by +points (bettor takes the dog with more cushion), and report any key number strictly
  // between the pre- and post-tease line in either direction.
  const shifted = [spreadLine - points, spreadLine + points];
  const crossed = [];
  for (const end of shifted) {
    const lo = Math.min(spreadLine, end), hi = Math.max(spreadLine, end);
    for (const k of KEY_NUMBERS) {
      if ((k > lo && k < hi) || (-k > lo && -k < hi)) crossed.push(k);
    }
  }
  return [...new Set(crossed)].sort((a, b) => a - b);
}

// A double-digit market spread means the book itself expects a lopsided game — exactly when
// backup-tier usage (garbage-time receptions, mop-up carries) gets noisy relative to what the
// base model's usage-rate signals assume from a competitive-game sample. This is a confidence
// flag surfaced alongside a projection, not a change to the projection itself.
function blowoutRisk(spreadLine) {
  if (spreadLine == null) return null;
  const abs = Math.abs(spreadLine);
  if (abs >= 13.5) return 'high';
  if (abs >= 9.5) return 'moderate';
  return null;
}

// Model-vs-market edge. homeSpread is a bettor-style line (negative = home favored), so the
// home margin the market expects is -homeSpread and the edge is model.diff - (-homeSpread).
// Positive homeMarginEdge = the model likes the home team by more than the market does.
function marketEdge(model, market) {
  if (!market?.available) return null;
  return {
    homeMarginEdge: market.homeSpread != null ? +(model.diff + market.homeSpread).toFixed(1) : null,
    totalEdge: market.totalLine != null ? +(model.total - market.totalLine).toFixed(1) : null,
  };
}

// ESPN's current line for a game. details reads like "HOU -4.5" (the favorite and its spread),
// or "EVEN" / "PK" for a pick'em. Returns the home spread bettor-style (negative = home
// favored), the total and the moneylines; null fields where ESPN has nothing usable.
function parseEspnLine(odds, homeAbbr, awayAbbr) {
  if (!odds) return null;
  let homeSpread = null;
  const det = String(odds.details || '').trim();
  if (/^(EVEN|PK|PICK)/i.test(det)) homeSpread = 0;
  else {
    const m = det.match(/^([A-Z]{2,4})\s+([+-]?\d+(?:\.\d+)?)$/i);
    if (m) {
      const abbr = m[1].toUpperCase(), line = Number(m[2]);
      if (abbr === String(homeAbbr).toUpperCase()) homeSpread = line;
      else if (abbr === String(awayAbbr).toUpperCase()) homeSpread = -line;
    }
  }
  const totalLine = num(odds.overUnder);
  const homeMoneyline = num(odds.homeMoneyline), awayMoneyline = num(odds.awayMoneyline);
  if (homeSpread == null && totalLine == null) return null;
  return { homeSpread, totalLine, homeMoneyline, awayMoneyline, provider: odds.provider || null };
}

// The market context with ESPN's current line in place of nflverse's wherever ESPN has one.
// ESPN updates through the week; nflverse's file is refreshed less often, so it's the fallback.
function withEspnLine(market, odds, homeAbbr, awayAbbr) {
  const espn = parseEspnLine(odds, homeAbbr, awayAbbr);
  if (!espn) return { ...market, lineSource: market.available ? 'nflverse' : null };
  const homeSpread = espn.homeSpread ?? market.homeSpread ?? null;
  const spreadLine = homeSpread != null ? (homeSpread === 0 ? 0 : -homeSpread) : null;
  return {
    ...market,
    available: true,
    spreadLine, totalLine: espn.totalLine ?? market.totalLine ?? null,
    awaySpread: spreadLine, homeSpread,
    homeMoneyline: espn.homeMoneyline ?? market.homeMoneyline ?? null,
    awayMoneyline: espn.awayMoneyline ?? market.awayMoneyline ?? null,
    keyNumber: keyNumberRisk(spreadLine), blowoutRisk: blowoutRisk(spreadLine), teaserCrossings: teaserCrossings(spreadLine),
    teaserLeg: teaserLeg(spreadLine, espn.totalLine ?? market.totalLine ?? null),
    lineSource: 'ESPN', lineProvider: espn.provider,
  };
}

function getMarketContext(games, season, week, awayAbbr, homeAbbr) {
  if (!games) return { available: false };
  const row = findGameRow(games, season, week, awayAbbr, homeAbbr);
  if (!row) return { available: false };

  const spreadLine = num(row.spread_line);
  const totalLine = num(row.total_line);

  return {
    available: spreadLine != null || totalLine != null,
    spreadLine, totalLine,
    awaySpread: spreadLine,
    homeSpread: spreadLine != null ? -spreadLine : null,
    awayMoneyline: num(row.away_moneyline),
    homeMoneyline: num(row.home_moneyline),
    awayRestDays: num(row.away_rest),
    homeRestDays: num(row.home_rest),
    divGame: row.div_game === '1',
    roof: row.roof || null,
    surface: row.surface || null,
    awayQbName: row.away_qb_name || null,
    homeQbName: row.home_qb_name || null,
    keyNumber: keyNumberRisk(spreadLine),
    blowoutRisk: blowoutRisk(spreadLine),
    teaserCrossings: teaserCrossings(spreadLine),
    teaserLeg: teaserLeg(spreadLine, totalLine),
  };
}

// The game numbers shown when a line exists: the Vegas implied team totals (spread + total) and the
// no-vig moneyline win chance (the spread's when there are no moneylines). The team model's own
// numbers ride along as teamModel. 436 games 2025-26 (week 3+, leak-free), the model alone vs Vegas:
// final margin missed 9.41 / 10.51 vs 8.83 / 10.08 (2026 / 2025), total 11.13 / 10.79 vs 10.19 /
// 10.13, winner 64.4% vs 65.6%; blend weights fit on one season and tested on the other came out at
// 90-100% Vegas (win chance 50% in one season, 100% in the other), so the line is used as is.
function withMarketGame(model, market, winProbFromDiff) {
  if (!model || !market || market.homeSpread == null || market.totalLine == null) return model;
  const homeImplied = +(market.totalLine / 2 - market.homeSpread / 2).toFixed(1);
  const awayImplied = +(market.totalLine / 2 + market.homeSpread / 2).toFixed(1);
  const total = +(homeImplied + awayImplied).toFixed(1), diff = +(homeImplied - awayImplied).toFixed(1);
  const p = a => (a == null ? null : a < 0 ? -a / (-a + 100) : 100 / (a + 100));
  const hp = p(market.homeMoneyline), ap = p(market.awayMoneyline);
  const homeWinProb = +((hp != null && ap != null ? hp / (hp + ap) : winProbFromDiff(diff)) * 100).toFixed(1);
  return {
    ...model, homeImplied, awayImplied, total, diff, homeWinProb, awayWinProb: +(100 - homeWinProb).toFixed(1),
    shootoutSignal: total >= 48, lowScoringSignal: total <= 40, source: 'vegas',
    teamModel: { homeImplied: model.homeImplied, awayImplied: model.awayImplied, total: model.total, diff: model.diff, homeWinProb: model.homeWinProb, awayWinProb: model.awayWinProb },
  };
}

// The props tabs' game model with this game's line in place (ESPN's current line, nflverse's as
// the fallback). Vegas implied totals beat the team model's for every prop, both seasons 2025-26
// (raw projections, leak-free): passing yards missed 67.97 -> 66.66 (852 QB games), rushing
// 19.89 -> 19.77 (2,373), receiving 19.17 -> 19.02 (5,816), anytime TD Brier 0.1447 -> 0.1432
// (8,211 player-games).
function propsGameModel(model, games, year, week, g) {
  if (!games && !g?.espnOdds) return model;
  const market = withEspnLine(games ? getMarketContext(games, year, week, g.awayAbbr, g.homeAbbr) : { available: false }, g.espnOdds, g.homeAbbr, g.awayAbbr);
  return withMarketGame(model, market, require('./team-scoring.js').winProbFromDiff);
}

module.exports = { teaserLeg, propsGameModel, withMarketGame, marketEdge, parseEspnLine, withEspnLine, fetchGames, getMarketContext, keyNumberRisk, blowoutRisk, teaserCrossings, findGameRow };
