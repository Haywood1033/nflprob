// The Monday-night Vikings case: nflverse still names Kyler Murray, ESPN has him Out, and
// Carson Wentz (weeks 1-2 starter, no games since) starts.
const test = require('node:test');
const assert = require('node:assert');
const { resolveStarter } = require('../lib/qb-starter.js');
const { buildStalenessChecks, buildNameIndex, makePlayerRowsFor } = require('../lib/dfs-projections.js');

const row = (name, week, attempts) => ({ player_display_name: name, player_name: name, team: 'MIN', position: 'QB', season_type: 'REG', week: String(week), attempts: String(attempts) });
const rows = [row('Carson Wentz', 1, 19), row('Carson Wentz', 2, 20), ...[3, 4, 5, 6, 7, 8].map(w => row('Kyler Murray', w, 30)), row('Max Brosmer', 8, 3)];
const entry = (displayName, extra = {}) => ({ displayName, position: 'QB', injuryStatus: null, definitelyOut: false, ...extra });
const roster = {
  'kyler murray': entry('Kyler Murray', { injuryStatus: 'Out', definitelyOut: true }),
  'carson wentz': entry('Carson Wentz'),
  'max brosmer': entry('Max Brosmer'),
};

test('named QB ruled out → the healthy QB with the most starts', async () => {
  const r = await resolveStarter({ teamAbbr: 'MIN', namedQb: 'Kyler Murray', playerRows: rows, roster });
  assert.equal(r.name, 'Carson Wentz');
  assert.equal(r.source, 'injury');
  assert.match(r.note, /Kyler Murray is out/);
});

test('named QB healthy → stays the starter; Questionable stays too', async () => {
  const healthy = { ...roster, 'kyler murray': entry('Kyler Murray', { injuryStatus: 'Questionable' }) };
  const r = await resolveStarter({ teamAbbr: 'MIN', namedQb: 'Kyler Murray', playerRows: rows, roster: healthy });
  assert.deepEqual([r.name, r.source], ['Kyler Murray', 'nflverse']);
});

test('Doubtful counts as out; no roster → unverified, keep the named QB', async () => {
  const doubtful = { ...roster, 'kyler murray': entry('Kyler Murray', { injuryStatus: 'Doubtful' }) };
  assert.equal((await resolveStarter({ teamAbbr: 'MIN', namedQb: 'Kyler Murray', playerRows: rows, roster: doubtful })).name, 'Carson Wentz');
  assert.deepEqual(await resolveStarter({ teamAbbr: 'MIN', namedQb: 'Kyler Murray', playerRows: rows, roster: null }), { name: 'Kyler Murray', source: 'unverified' });
});

test('DFS: the resolved starter is not benched even though another QB played more recently', async () => {
  const { byNormName, byNormNameNoSuffix } = buildNameIndex(rows);
  const playerRowsFor = makePlayerRowsFor(byNormName, byNormNameNoSuffix);
  const uploadedPlayers = [{ name: 'Carson Wentz', position: 'QB', teamAbbrev: 'MIN' }, { name: 'Kyler Murray', position: 'QB', teamAbbrev: 'MIN', status: '' }];
  const args = { uploadedPlayers, playerRowsAll: rows, throughWeek: 8, playerRowsFor };
  // Without a starter: the old recency rule benches Wentz (Murray played week 8).
  assert.ok(buildStalenessChecks(args).benchedQbNote('Carson Wentz', 'MIN'));
  const starters = new Map([['MIN', await resolveStarter({ teamAbbr: 'MIN', namedQb: 'Kyler Murray', playerRows: rows, roster })]]);
  const { benchedQbNote } = buildStalenessChecks({ ...args, starters });
  assert.equal(benchedQbNote('Carson Wentz', 'MIN'), null);
  assert.match(benchedQbNote('Kyler Murray', 'MIN'), /Carson Wentz/);
});

test('DFS: a lead back who missed the last game is projected with a warning; a buried back stays at zero', () => {
  const rb = (name, week, carries, targets) => ({ player_display_name: name, player_name: name, team: 'NYG', position: 'RB', season_type: 'REG', week: String(week), carries: String(carries), targets: String(targets) });
  const rbRows = [...[5, 6, 7, 8].map(w => rb('Lead Back', w, 17, 4)), ...[5, 6, 7, 8, 9].map(w => rb('Other Back', w, 9, 2)), rb('Buried Back', 6, 2, 0), rb('Buried Back', 7, 1, 1)];
  const { byNormName, byNormNameNoSuffix } = buildNameIndex(rbRows);
  const playerRowsFor = makePlayerRowsFor(byNormName, byNormNameNoSuffix);
  const { staleRoleNote, returningRoleNote } = buildStalenessChecks({ uploadedPlayers: [], playerRowsAll: rbRows, throughWeek: 9, playerRowsFor });
  assert.ok(staleRoleNote('Lead Back', 'NYG', 'RB'));
  assert.match(returningRoleNote("Lead Back", "NYG", "RB"), /last stat line week 8/);
  assert.ok(staleRoleNote('Buried Back', 'NYG', 'RB'));
  assert.equal(returningRoleNote('Buried Back', 'NYG', 'RB'), null);
  assert.equal(staleRoleNote('Other Back', 'NYG', 'RB'), null);
});

test('DFS: a player missing from the ESPN roster (practice squad) or listed Out projects zero', () => {
  const { makeRosterNote } = require('../lib/dfs-projections.js');
  const e = (displayName, position, extra = {}) => ({ displayName, position, definitelyOut: false, injuryStatus: null, ...extra });
  const full = {};
  for (let i = 0; i < 40; i++) full['filler ' + i] = e('Filler ' + i, 'LB');
  Object.assign(full, { 'james cook iii': e('James Cook III', 'RB'), 'gabriel davis': e('Gabriel Davis', 'WR'), 'dj moore': e('D.J. Moore', 'WR'), 'hurt guy': e('Hurt Guy', 'TE', { definitelyOut: true, injuryStatus: 'Out' }) });
  const note = makeRosterNote({ BUF: full, NYJ: null, TEN: { 'only one': e('Only One', 'QB') } });
  assert.match(note('Brandon Johnson', 'BUF', 'WR'), /not on the active roster/);
  assert.equal(note('James Cook', 'BUF', 'RB'), null);      // suffix
  assert.equal(note('Gabe Davis', 'BUF', 'WR'), null);      // nickname
  assert.equal(note('DJ Moore', 'BUF', 'WR'), null);        // punctuation
  assert.equal(note('Hurt Guy', 'BUF', 'TE'), 'Out this week');
  assert.equal(note('Bills', 'BUF', 'DST'), null);
  assert.equal(note('Anyone', 'NYJ', 'WR'), null);          // roster didn't load: no check
  assert.equal(note('Anyone', 'TEN', 'WR'), null);          // roster looks incomplete: no check
});

test('DFS: the league roster catches a practice-squad move ESPN missed', () => {
  const { makeRosterNote } = require('../lib/dfs-projections.js');
  const { indexRoster } = require('../lib/nflverse-roster.js');
  const rows = [];
  for (let i = 0; i < 45; i++) rows.push({ team: 'PHI', full_name: 'Filler ' + i, status: 'ACT', position: 'LB', week: '12' });
  rows.push({ team: 'PHI', full_name: 'Elijah Mitchell', status: 'ACT', position: 'RB', week: '9' });
  rows.push({ team: 'PHI', full_name: 'Elijah Mitchell', status: 'DEV', position: 'RB', week: '12' });
  rows.push({ team: 'PHI', full_name: 'Called Up', status: 'DEV', position: 'WR', week: '12' });
  rows.push({ team: 'PHI', full_name: 'Called Up', status: 'ACT', position: 'WR', week: '12' });
  rows.push({ team: 'PHI', full_name: 'Kenneth Walker', status: 'CUT', position: 'RB', week: '12' });
  const league = indexRoster(rows);
  const espn = {}; for (let i = 0; i < 40; i++) espn['x' + i] = { displayName: 'X' + i, position: 'LB' };
  Object.assign(espn, { 'elijah mitchell': { displayName: 'Elijah Mitchell', position: 'RB' }, 'called up': { displayName: 'Called Up', position: 'WR' } });
  const note = makeRosterNote({ PHI: espn }, league);
  assert.match(note('Elijah Mitchell', 'PHI', 'RB'), /practice squad/);
  assert.equal(note('Called Up', 'PHI', 'WR'), null);
  assert.match(makeRosterNote({}, league)('Kenneth Walker III', 'PHI', 'RB'), /released/); // suffix; ESPN didn't load
  assert.equal(makeRosterNote({ PHI: espn }, null)('Elijah Mitchell', 'PHI', 'RB'), null); // league file didn't load
  assert.equal(makeRosterNote({}, indexRoster(rows.slice(-3)))('Kenneth Walker', 'PHI', 'RB'), null); // thin listing
});

test('DFS: only the kicker who has been kicking gets the team kicker projection', () => {
  const { makeKickerNote } = require('../lib/dfs-projections.js');
  const rows = [];
  for (let w = 10; w <= 13; w++) {
    rows.push({ player_display_name: 'Brandon McManus', team: 'LA', position: 'K', week: String(w), season_type: 'REG', fg_att: '2', pat_att: '3' });
    rows.push({ player_display_name: 'Joshua Karty', team: 'LA', position: 'K', week: String(w), season_type: 'REG', fg_att: '0', pat_att: '0' });
    rows.push({ player_display_name: w === 13 ? 'Justin Tucker' : 'Harrison Butker', team: 'KC', position: 'K', week: String(w), season_type: 'REG', fg_att: '2', pat_att: '2' });
  }
  const up = [
    { id: '1', name: 'Brandon McManus', position: 'K', teamAbbrev: 'LAR', status: '' },
    { id: '2', name: 'Joshua Karty', position: 'K', teamAbbrev: 'LAR', status: '' },
    { id: '3', name: 'Harrison Butker', position: 'K', teamAbbrev: 'KC', status: 'OUT' },
    { id: '4', name: 'Justin Tucker', position: 'K', teamAbbrev: 'KC', status: '' },
    { id: '5', name: 'New Guy', position: 'K', teamAbbrev: 'KC', status: '' },
  ];
  const note = makeKickerNote({ uploadedPlayers: up, playerRowsAll: rows, throughWeek: 13, rosterNote: null, forceActive: new Set() });
  assert.equal(note('Brandon McManus', 'LAR'), null);
  assert.match(note('Joshua Karty', 'LAR'), /hasn't kicked/);
  assert.equal(note('Justin Tucker', 'KC'), null);          // kicked in the last 3 games
  assert.match(note('New Guy', 'KC'), /hasn't kicked/);      // Tucker is available
  const noRegular = makeKickerNote({ uploadedPlayers: up.filter(r => r.id !== '4'), playerRowsAll: rows.filter(r => r.player_display_name !== 'Justin Tucker'), throughWeek: 13, rosterNote: null, forceActive: new Set() });
  assert.equal(noRegular('New Guy', 'KC'), null);            // the regular (Butker) is out: the new kicker gets it
});

test('DFS: kicker spread comes from his kicking, not zeros', () => {
  const { projectOneRow } = require('../lib/dfs-projections.js');
  const rows = [3, 14, 7, 12, 2, 10].map((pts, i) => ({ player_display_name: 'Kick Er', team: 'HOU', position: 'K', season_type: 'REG', week: String(i + 1), fg_made_30_39: String(Math.floor(pts / 4)), pat_made: String(pts % 4) }));
  const projectors = { projectKicker: () => ({ fg019: 0, fg2029: 0.5, fg3039: 0.7, fg4049: 0.5, fg50: 0.3, patMade: 2.4 }) };
  const p = projectOneRow({ id: 'k', name: 'Kick Er', position: 'K', teamAbbrev: 'HOU', salary: 5000, status: '' },
    { home: 'HOU', away: 'PIT', projectors, benchedQbNote: () => null, staleRoleNote: () => null, unmodeledTeammates: () => [], playerRowsFor: () => rows, throughWeek: 6 });
  assert.ok(p.sd > 3, `kicker spread ${p.sd}`);
});

test('passing: mop-up games drop out, and a short-sample starter gets half the team\'s missing passes', () => {
  const { computePassUsage, withTeamPassVolume } = require('../lib/pass-scoring.js');
  const qb = (week, attempts, yards) => ({ player_display_name: 'New Starter', team: 'PIT', position: 'QB', season_type: 'REG', week: String(week), attempts: String(attempts), passing_yards: String(yards), completions: '0' });
  const rows = [qb(2, 1, 0), qb(5, 0, 0), qb(10, 3, 2), qb(12, 15, 142), qb(13, 29, 286)];
  const u = computePassUsage(rows, 'New Starter', 'PIT', 13, 5);
  assert.equal(u.games, 2);                       // weeks 12 and 13 only
  assert.equal(u.attempts, 44);
  const teamRows = [];
  for (let w = 1; w <= 13; w++) teamRows.push({ team: 'PIT', season_type: 'REG', week: String(w), attempts: '36', passing_yards: '250' });
  const v = withTeamPassVolume(u, teamRows, 'PIT', 13);
  assert.ok(v.weightedAttempts > u.weightedAttempts);
  const healthy = withTeamPassVolume({ ...u, attempts: 70, weightedAttempts: 70, games: 2, weightedGames: 2 }, teamRows, 'PIT', 13);
  assert.equal(healthy.volumeAdded, undefined);   // 35 a game: no change
});

test('QB status: a released QB1 drops out, so his replacement reads as the starter', () => {
  const { qbStatus } = require('../lib/qb-status.js');
  const { indexRoster, departedFrom } = require('../lib/nflverse-roster.js');
  const rows = [];
  for (let w = 1; w <= 11; w++) rows.push({ player_display_name: 'Aaron Rodgers', team: 'PIT', position: 'QB', season_type: 'REG', week: String(w), attempts: '35' });
  rows.push({ player_display_name: 'Mason Rudolph', team: 'PIT', position: 'QB', season_type: 'REG', week: '12', attempts: '15' });
  rows.push({ player_display_name: 'Mason Rudolph', team: 'PIT', position: 'QB', season_type: 'REG', week: '13', attempts: '29' });
  assert.equal(qbStatus('Mason Rudolph', rows, 'PIT'), 'backup');           // no roster: old behavior
  const roster = [];
  for (let i = 0; i < 45; i++) roster.push({ team: 'PIT', full_name: 'Filler ' + i, status: 'ACT', week: '14' });
  roster.push({ team: 'PIT', full_name: 'Aaron Rodgers', status: 'CUT', week: '12' }, { team: 'PIT', full_name: 'Mason Rudolph', status: 'ACT', week: '14' });
  const idx = indexRoster(roster);
  const departed = (n, t) => departedFrom(idx, n, t);
  assert.equal(qbStatus('Mason Rudolph', rows, 'PIT', departed), 'starter');
  // An injured QB1 still on the roster keeps the fill-in a backup.
  roster.find(r => r.full_name === 'Aaron Rodgers').status = 'RES';
  assert.equal(qbStatus('Mason Rudolph', rows, 'PIT', (n, t) => departedFrom(indexRoster(roster), n, t)), 'backup');
});
