const test = require('node:test');
const assert = require('node:assert');
const { teamTargetModel, indexSnaps } = require('../lib/expected-targets.js');

const row = (name, pos, week, targets) => ({ player_display_name: name, player_id: name, position: pos, team: 'LV', week: String(week), season_type: 'REG', targets: String(targets) });
const rows = [], snapRows = [];
for (let w = 1; w <= 6; w++) {
  rows.push(row('Star Te', 'TE', w, 9), row('Backup Te', 'TE', w, 2), row('Wr One', 'WR', w, 8), row('Wr Two', 'WR', w, 6));
  snapRows.push({ week: w, team: 'LV', player: 'Star Te', offense_pct: '0.9', game_type: 'REG' }, { week: w, team: 'LV', player: 'Backup Te', offense_pct: '0.5', game_type: 'REG' },
    { week: w, team: 'LV', player: 'Wr One', offense_pct: '0.95', game_type: 'REG' }, { week: w, team: 'LV', player: 'Wr Two', offense_pct: '0.8', game_type: 'REG' });
}
const snaps = indexSnaps(snapRows);

test('expected targets: the backup gains when the starter at his position is out', () => {
  const healthy = teamTargetModel({ rows, team: 'LV', throughWeek: 6, snaps, depth: new Map([['LV|Backup Te', 2]]) });
  const starterOut = teamTargetModel({ rows, team: 'LV', throughWeek: 6, snaps, depth: new Map([['LV|Backup Te', 1]]), isOut: n => n === 'Star Te' });
  const a = healthy('Backup Te', 25), b = starterOut('Backup Te', 25);
  assert.ok(a && b);
  assert.equal(a.vacSame, 0);
  assert.ok(b.vacSame > 0.3);
  assert.ok(b.targets > a.targets);
});

test('expected targets: no snap data means no model', () => {
  assert.equal(teamTargetModel({ rows, team: 'LV', throughWeek: 6, snaps: new Map() })('Wr One'), null);
  assert.equal(teamTargetModel({ rows, team: 'LV', throughWeek: 6, snaps })('Nobody'), null);
});

test('DFS red zone: a bigger red-zone share means more expected TDs for a back', () => {
  const { redZoneTds } = require('../lib/dfs-projections.js');
  const low = redZoneTds('RB', 0.5, { rzTouchShare: 0.1, inside10Share: 0.1 }, 24);
  const high = redZoneTds('RB', 0.5, { rzTouchShare: 0.5, inside10Share: 0.5 }, 24);
  assert.ok(high > low + 0.3);
  assert.equal(redZoneTds('WR', 0.4, { rzTouchShare: 0.5 }, 24), 0.4); // WRs keep their rates
  assert.equal(redZoneTds('RB', 0.4, null, null), 0.4);               // no game context: unchanged
});
