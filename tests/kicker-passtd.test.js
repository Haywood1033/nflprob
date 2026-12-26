const test = require('node:test');
const assert = require('node:assert');
const { projectFgMade, fgOverChance, teamKicker } = require('../lib/kicker-scoring.js');
const { projectPassTds, passTdOverChance, poissonAtLeast, leagueTdRate } = require('../lib/pass-scoring.js');
const { marketOf } = require('../lib/espn-props.js');
const { priceCount } = require('../lib/prop-ev.js');

const teamWeek = (team, week, fg) => ({ team, week: String(week), season_type: 'REG', fg_made: String(fg), fg_att: String(fg + 1), attempts: '30', passing_tds: '1.5' });

test('FG projection: season average pulled strongly toward the league', () => {
  const rows = [];
  for (let w = 1; w <= 10; w++) { rows.push(teamWeek('AAA', w, 3)); rows.push(teamWeek('BBB', w, 1)); }
  const a = projectFgMade(rows, 'AAA', 10), b = projectFgMade(rows, 'BBB', 10);
  assert.equal(a.leaguePerGame, 2);
  assert.ok(a.projected > 2 && a.projected < 2.3, a.projected); // 10 games vs 32 games of weight
  assert.ok(b.projected < 2 && b.projected > 1.7, b.projected);
  assert.ok(a.over['1.5'] > b.over['1.5']);
  assert.equal(projectFgMade(rows, 'AAA', 0), null);
});

test('FG over chances are Poisson', () => {
  assert.ok(Math.abs(fgOverChance(1.7, 1.5) - (1 - Math.exp(-1.7) * 2.7) * 100) < 0.1);
  assert.ok(fgOverChance(1.7, 0.5) > fgOverChance(1.7, 1.5));
});

test('team kicker: most recent K who is not ruled out', () => {
  const pr = [
    { team: 'AAA', position: 'K', season_type: 'REG', week: '3', player_display_name: 'Old Kicker', fg_att: '2', pat_att: '1' },
    { team: 'AAA', position: 'K', season_type: 'REG', week: '5', player_display_name: 'New Kicker', fg_att: '1', pat_att: '2' },
  ];
  const norm = s => s.toLowerCase();
  assert.equal(teamKicker(pr, 'AAA', 5, null, norm).name, 'New Kicker');
  const roster = {}; for (let i = 0; i < 40; i++) roster['p' + i] = { displayName: 'P' + i };
  roster['old kicker'] = { displayName: 'Old Kicker' }; roster['new kicker'] = { displayName: 'New Kicker', definitelyOut: true };
  assert.equal(teamKicker(pr, 'AAA', 5, roster, norm).name, 'Old Kicker');
});

test('passing TDs: pulled toward the league rate, scaled by implied points', () => {
  const lg = 0.045;
  const hot = Array.from({ length: 4 }, (_, i) => ({ week: String(i + 1), attempts: '30', passing_tds: '3' }));
  const base = projectPassTds({ seasonRows: hot, attPerGame: 30, lgTdRate: lg, implied: 23 });
  assert.ok(base < 3 && base > 30 * lg, base); // 0.1/pass over 120 passes, 200 passes of league weight
  assert.ok(projectPassTds({ seasonRows: hot, attPerGame: 30, lgTdRate: lg, implied: 30 }) > base);
  assert.equal(projectPassTds({ seasonRows: hot, attPerGame: 0, lgTdRate: lg, implied: 23 }), null);
  assert.ok(passTdOverChance(2.5, 1.5) < poissonAtLeast(2.5, 2)); // chances pulled toward the league's 1.5
  assert.ok(Math.abs(leagueTdRate([teamWeek('A', 1, 0)], 1) - 0.05) < 1e-9);
});

test('count markets parse and price', () => {
  assert.equal(marketOf('Passing Touchdowns'), 'pass_tds');
  assert.equal(marketOf('Total Field Goals Made'), 'fg_made');
  assert.equal(marketOf('Total Field Goals Made (incl. overtime)'), 'fg_made');
  assert.equal(marketOf('Longest Field Goal Made'), null);
  assert.equal(marketOf('Rushing Touchdowns'), null);
  assert.equal(marketOf('Anytime Touchdown Scorer'), 'anytime_td');
  const p = priceCount(1.8, x => passTdOverChance(1.8, x), { line: 1.5, overPrice: '+120', underPrice: '-150' });
  assert.equal(p.line, 1.5); assert.ok(p.modelOver > 40 && p.modelOver < 60); assert.ok(p.side === 'over' || p.side === 'under');
});

test('game card numbers come from the Vegas line when there is one', () => {
  const { withMarketGame } = require('../lib/vegas-lines.js');
  const { winProbFromDiff } = require('../lib/team-scoring.js');
  const model = { homeImplied: 23.5, awayImplied: 20.3, total: 43.8, diff: 3.2, homeWinProb: 60.2, awayWinProb: 39.8 };
  const g = withMarketGame(model, { homeSpread: 9.5, totalLine: 53.5, homeMoneyline: 358, awayMoneyline: -461 }, winProbFromDiff);
  assert.equal(g.homeImplied, 22); assert.equal(g.awayImplied, 31.5); assert.equal(g.total, 53.5);
  assert.ok(g.homeWinProb > 18 && g.homeWinProb < 24, g.homeWinProb);
  assert.equal(g.teamModel.homeImplied, 23.5); assert.equal(g.source, 'vegas');
  const noMl = withMarketGame(model, { homeSpread: -3, totalLine: 44 }, winProbFromDiff);
  assert.ok(noMl.homeWinProb > 50);
  assert.equal(withMarketGame(model, { homeSpread: null, totalLine: 44 }, winProbFromDiff), model);
});

test('teaser leg: underdogs of 1.5 to 2.5 only', () => {
  const { teaserLeg } = require('../lib/vegas-lines.js');
  assert.deepEqual(teaserLeg(2.5, 44), { side: 'away', line: 2.5, teased: 8.5, strong: true }); // home favored by 2.5: away dog
  assert.equal(teaserLeg(-1.5, 51), null); // high total: below break-even
  assert.deepEqual(teaserLeg(-1.5, 47), { side: 'home', line: 1.5, teased: 7.5, strong: true });
  assert.equal(teaserLeg(3, 44), null); assert.equal(teaserLeg(-7.5, 44), null); assert.equal(teaserLeg(1, 44), null); assert.equal(teaserLeg(null, 44), null);
});

test('nflverse schedule times convert from New York time', () => {
  const { easternToUtc } = require('../lib/schedule.js');
  assert.equal(easternToUtc('2026-12-27', '13:00'), '2026-12-27T18:00Z'); // EST
  assert.equal(easternToUtc('2026-09-13', '20:20'), '2026-09-14T00:20Z'); // EDT, next day in UTC
});
