// lib/expected-targets.js — expected targets for WR / TE / RB: recent target share, adjusted for
// snap share, the depth chart and targets left behind by teammates who are out.
//
// Recent share alone misses role changes: a TE2 who plays most snaps while the TE1 is out (Michael
// Mayer with Brock Bowers out, 2026), or a WR4 with one big game on a low snap count. The model
// (coefficients in COEF, one set per position) predicts this game's targets from:
//   r5        target share, last 5 games he played for this team
//   season    target share over the season with this team
//   lastSnap  offensive snap share in his latest game; avgSnap3 the average of his last 3
//   vacSame   summed recent share of same-position teammates who are out this week (played in
//             one of the team's last 2 games with a 5%+ share); vacAll the same for every position
//   rank1/2   1st / 2nd on his position's depth chart (ESPN's, via nflverse) before the game
// Fitted (least absolute error) on 2025-26 player-games; tested on the other season, targets per
// game missed by 1.443 → 1.388 (WR 1.696 → 1.625, TE 1.340 → 1.284, RB 1.124 → 1.096), and by
// 1.741 → 1.652 when a same-position teammate was out. See CLAUDE.md.

const { parseCSV } = require('./player-stats.js');

// targets = c[0] + teamTargets × (c[1]·r5 + c[2]·season + c[3]·lastSnap + c[4]·avgSnap3
//   + c[5]·vacSame·lastSnap + c[6]·vacAll·lastSnap + c[7]·rank1 + c[8]·rank2
//   + c[9]·vacSame·rank1 + c[10]·vacSame·rank2)
const COEF_ALL = require('./expected-targets-coef.json');
const COEF = COEF_ALL.targets; // carries: COEF_ALL.carries (RB)

const norm = s => String(s || '').toLowerCase().replace(/[.'’]/g, '').replace(/\s+(jr|sr|ii|iii|iv|v)$/, '').replace(/\s+/g, ' ').trim();
const num = v => { const n = parseFloat(v); return Number.isFinite(n) ? n : 0; };
const SKILL = new Set(['WR', 'TE', 'RB']);
let BACKFIELD_TOPUP = 0.6; // see teamTargetModel; fit on each season, tested on the other (both picked 0.6)
function setBackfieldTopUp(a) { BACKFIELD_TOPUP = a; } // backtest switch
let RB_TARGET_TOPUP = 0; // the same top-up for RB targets (field 'targets'); see CLAUDE.md
function setRbTargetTopUp(a) { RB_TARGET_TOPUP = a; }

function features({ r5, season, lastSnap, avgSnap3, vacSame, vacAll, rank }) {
  const rank1 = rank === 1 ? 1 : 0, rank2 = rank === 2 ? 1 : 0;
  return [r5, season, lastSnap, avgSnap3, vacSame * lastSnap, vacAll * lastSnap, rank1, rank2, vacSame * rank1, vacSame * rank2];
}
function predictTargets(pos, f, teamTargets, field = 'targets') {
  const c = (field === 'targets' ? COEF : COEF_ALL[field] || {})[pos];
  if (!c) return null;
  const x = features(f);
  return Math.max(0, c[0] + teamTargets * x.reduce((s, v, i) => s + v * c[i + 1], 0));
}

// snapRows: nflverse snap_counts rows; returns (week, team, name) → offense share 0-1.
function indexSnaps(snapRows) {
  const m = new Map();
  for (const r of snapRows || []) if (r.game_type === 'REG' || !r.game_type) m.set(`${Number(r.week)}|${r.team}|${norm(r.player)}`, num(r.offense_pct));
  return m;
}

// depthRows: one nflverse depth_charts snapshot (or more; the latest per team is used). Returns
// (team, gsis id or name) → best pos_rank among WR/TE/RB slots.
function indexDepth(depthRows) {
  const latest = {};
  for (const r of depthRows || []) if (!latest[r.team] || r.dt > latest[r.team]) latest[r.team] = r.dt;
  const m = new Map();
  for (const r of depthRows || []) {
    if (r.dt !== latest[r.team] || !SKILL.has(r.pos_abb)) continue;
    const rank = Number(r.pos_rank) || 9;
    for (const k of [`${r.team}|${r.gsis_id}`, `${r.team}|n:${norm(r.player_name)}`]) if (!m.has(k) || rank < m.get(k)) m.set(k, rank);
  }
  return m;
}

// Expected targets for one team's game. rows: season player-week rows (REG); throughWeek: last
// completed week; isOut(name) → true for a teammate who won't play (injury report, roster).
// Returns expected(name) → { targets, share, r5, lastSnap, avgSnap3, depthRank, vacSame, vacAll } or
// null (no history with this team / no snap data).
// field 'carries' does the same for running backs' carries (team total = every carry).
function teamTargetModel({ rows, team, throughWeek, snaps, depth, isOut = () => false, field = 'targets' }) {
  const POS = field === 'carries' ? new Set(['RB', 'QB', 'WR']) : SKILL;
  if (!snaps || !snaps.size) return () => null;
  const mine = rows.filter(r => r.team === team && r.season_type === 'REG' && Number(r.week) <= throughWeek && POS.has(r.position));
  const teamTg = {};
  for (const r of mine) teamTg[r.week] = (teamTg[r.week] || 0) + num(r[field]);
  const weeks = Object.keys(teamTg).map(Number).filter(w => teamTg[w] > 0).sort((a, b) => a - b);
  const byPlayer = new Map();
  for (const r of mine) { const k = r.player_display_name; if (!byPlayer.has(k)) byPlayer.set(k, []); byPlayer.get(k).push(r); }
  for (const list of byPlayer.values()) list.sort((a, b) => a.week - b.week);
  const share = r => (teamTg[r.week] ? num(r[field]) / teamTg[r.week] : 0);
  const mean = a => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : 0);
  const r5Of = list => mean(list.slice(-5).map(share));

  // Targets left behind: teammates in the team's last 2 games with a 5%+ recent share who are out.
  const last2 = new Set(weeks.slice(-2).map(String));
  const vac = {};
  for (const [name, list] of byPlayer) {
    if (!list.some(r => last2.has(String(r.week)))) continue;
    const r5 = r5Of(list);
    if (r5 >= 0.05 && isOut(name)) vac[list[list.length - 1].position] = (vac[list[list.length - 1].position] || 0) + r5;
  }
  const vacAll = Object.values(vac).reduce((a, b) => a + b, 0);
  const teamPerGame = mean(weeks.slice(-5).map(w => teamTg[w]));

  // Backfield carries add up (field 'carries'): the healthy backs' expected carries are topped up by
  // BACKFIELD_TOPUP of the gap to the team's RB carries a game (last 5 team games), split in
  // proportion to each back's expectation. The model alone handed out only a slice of an injured
  // starter's carries: 58 games 2025-26 with backs holding half the recent share out, the backs who
  // played got 17.6 carries, projected 9.6 (Sean Tucker 1.4 -> 21). Fit on one season, tested on the
  // other: carries per back missed 3.563 -> 3.250 (2026), 3.457 -> 3.108 (2025); main backs out
  // 4.667 -> 4.225, 5.662 -> 4.052. Healthy = not out, played for the team in its last 5 games.
  let topUp = null;
  const backfieldTopUp = () => {
    if (topUp) return topUp;
    topUp = new Map();
    const alpha = field === 'carries' ? BACKFIELD_TOPUP : RB_TARGET_TOPUP;
    if (!alpha) return topUp;
    const recent = new Set(weeks.slice(-5).map(String));
    const rbWeekly = weeks.slice(-5).map(w => mine.filter(r => Number(r.week) === w && r.position === 'RB').reduce((x, r) => x + num(r[field]), 0));
    const teamRb = mean(rbWeekly);
    const healthy = [];
    for (const [nm, list] of byPlayer) {
      if (list[list.length - 1].position !== 'RB' || isOut(nm) || !list.some(r => recent.has(String(r.week)))) continue;
      const e = predict(nm, teamPerGame);
      if (e) healthy.push([nm, e.targets]);
    }
    const S = healthy.reduce((x, h) => x + h[1], 0), gap = teamRb - S;
    if (S > 0 && gap > 0) for (const [nm] of healthy) topUp.set(nm, 1 + alpha * gap / S);
    return topUp;
  };
  return (name, teamTargets = teamPerGame) => {
    const e = predict(name, teamTargets);
    if (!e) return e;
    const m = backfieldTopUp().get(name);
    if (!m) return e;
    const targets = e.targets * m;
    return { ...e, targets: +targets.toFixed(2), share: teamTargets ? targets / teamTargets : 0, backfieldTopUp: +m.toFixed(3) };
  };
  function predict(name, teamTargets) {
    const list = byPlayer.get(name);
    if (!list || !list.length) return null;
    const pos = list[list.length - 1].position;
    const snapList = list.map(r => snaps.get(`${Number(r.week)}|${team}|${norm(name)}`)).filter(v => v != null);
    if (!snapList.length) return null;
    const id = list[list.length - 1].player_id;
    const rank = (depth && (depth.get(`${team}|${id}`) ?? depth.get(`${team}|n:${norm(name)}`))) ?? 99;
    const f = { r5: r5Of(list), season: mean(list.map(share)), lastSnap: snapList[snapList.length - 1], avgSnap3: mean(snapList.slice(-3)), vacSame: vac[pos] || 0, vacAll, rank };
    const targets = predictTargets(pos, f, teamTargets, field);
    if (targets == null) return null;
    return { targets: +targets.toFixed(2), share: teamTargets ? targets / teamTargets : 0, ...f, depthRank: rank === 99 ? null : rank };
  }
}

// Who's out by ESPN's roster (lib/roster.js shape): off it, or ruled out. Names compared without
// suffixes/punctuation. A roster that didn't load rules no one out.
function outByRoster(roster) {
  if (!roster || Object.keys(roster).length < 30) return () => false;
  const active = new Set(Object.values(roster).filter(e => !e.definitelyOut).map(e => norm(e.displayName)));
  return name => !active.has(norm(name));
}

// ---- live data (nflverse release files; cached) ----
const CACHE_TTL = 60 * 60 * 1000;
const cache = {};
const BASE = 'https://github.com/nflverse/nflverse-data/releases/download';

async function fetchSnapIndex(season) {
  const k = 'snaps' + season, c = cache[k];
  if (c && Date.now() - c.t < CACHE_TTL) return c.v;
  try {
    const r = await fetch(`${BASE}/snap_counts/snap_counts_${season}.csv`, { headers: { 'User-Agent': 'Mozilla/5.0' } });
    if (!r.ok) return null;
    const v = indexSnaps(parseCSV(await r.text()));
    cache[k] = { v, t: Date.now() };
    return v;
  } catch (e) { console.warn('snap counts fetch failed:', e.message); return null; }
}

// The depth chart file is ~80 MB of daily snapshots, newest first: read only the newest one.
async function fetchDepthIndex(season) {
  const k = 'depth' + season, c = cache[k];
  if (c && Date.now() - c.t < CACHE_TTL) return c.v;
  try {
    const r = await fetch(`${BASE}/depth_charts/depth_charts_${season}.csv`, { headers: { 'User-Agent': 'Mozilla/5.0' } });
    if (!r.ok || !r.body) return null;
    const reader = r.body.getReader(), dec = new TextDecoder();
    let text = '', header = null, firstDay = null, done = false;
    const lines = [];
    while (!done) {
      const { value, done: end } = await reader.read();
      if (end) break;
      text += dec.decode(value, { stream: true });
      let i;
      while ((i = text.indexOf('\n')) >= 0) {
        const line = text.slice(0, i).replace(/\r$/, ''); text = text.slice(i + 1);
        if (!header) { header = line; continue; }
        const day = line.slice(0, 10);
        if (!firstDay) firstDay = day;
        if (day !== firstDay) { done = true; break; }
        lines.push(line);
      }
    }
    reader.cancel().catch(() => {});
    if (!header || !lines.length) return null;
    const v = indexDepth(parseCSV([header, ...lines].join('\n')));
    cache[k] = { v, t: Date.now() };
    return v;
  } catch (e) { console.warn('depth chart fetch failed:', e.message); return null; }
}

module.exports = { teamTargetModel, setBackfieldTopUp, setRbTargetTopUp, indexSnaps, indexDepth, fetchSnapIndex, fetchDepthIndex, predictTargets, features, COEF, COEF_ALL, outByRoster };
