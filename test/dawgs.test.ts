import { test } from 'node:test';
import assert from 'node:assert/strict';
import { extract, type Match, type Participant } from '../src/extract.ts';
import { deathMap, isSeen, openDb, resetIfPlayersChanged, saveGain, saveMatch, saveTimeline, stackedRanked, stats, tiltedIn, timelineTodo } from '../src/db.ts';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const us = new Map(['a', 'b', 'c', 'd', 'e', 'f'].map((p) => [p, `${p.toUpperCase()}#NA1`]));

const p = (puuid: string, teamId: number, extra: Partial<Participant> = {}): Participant => ({
  puuid, teamId, win: teamId === 100, championName: 'Ahri', profileIcon: 29, kills: 2, deaths: 1, assists: 3,
  totalDamageDealtToChampions: 1000, goldEarned: 500, totalMinionsKilled: 10, neutralMinionsKilled: 2, visionScore: 5,
  totalDamageTaken: 900, damageDealtToObjectives: 3000, damageDealtToTurrets: 1500, wardsPlaced: 8, wardsKilled: 2, visionWardsBoughtInGame: 1,
  ...extra,
});

const match = (ps: Participant[], queueId = 440, mapId = 11): Match => ({
  metadata: { matchId: 'NA1_1' },
  info: {
    queueId, mapId, gameStartTimestamp: 1_700_000_000_000, gameDuration: 1800, participants: ps,
    teams: [{ teamId: 100, objectives: { tower: { kills: 9 }, dragon: { kills: 3 }, baron: { kills: 1 } } }, { teamId: 200 }],
  },
});

const sr = (team: string[]) => match([...team.map((x) => p(x, 100)), ...['x1', 'x2', 'x3', 'x4', 'x5'].map((x) => p(x, 200))]);

test('a five-stack of listed players counts', () => {
  const ex = extract(sr(['a', 'b', 'c', 'd', 'e']), us)!;
  assert.equal(ex.teams.length, 1);
  assert.deepEqual(ex.teams[0], {
    team: '100', win: 1, placement: null, kills: 10, deaths: 5, assists: 15, damage: 5000, gold: 2500,
    towers: 9, dragons: 3, barons: 1,
  });
  assert.equal(ex.rows.length, 5);
  assert.equal(ex.rows[0].cs, 12);
  assert.equal(ex.rows[0].towerDamage, 1500);
});

test('a team with anyone not listed does not count', () => {
  assert.equal(extract(sr(['a', 'b', 'c', 'd', 'x9']), us), null);
});

test('remakes and customs do not count', () => {
  const remake = sr(['a', 'b', 'c', 'd', 'e']);
  remake.info.participants[0].gameEndedInEarlySurrender = true;
  assert.equal(extract(remake, us), null);
  const custom = sr(['a', 'b', 'c', 'd', 'e']);
  custom.info.queueId = 0;
  assert.equal(extract(custom, us), null);
});

test('arena counts each all-listed team of three, top half of the teams is a win', () => {
  const trio = (ids: string[], sub: number, placement: number) => ids.map((x) => p(x, 0, { playerSubteamId: sub, placement }));
  // Six teams of three: places 1 to 3 win, 4 to 6 lose.
  const ex = extract(match([
    ...trio(['a', 'b', 'c'], 1, 3), ...trio(['x1', 'x11', 'x12'], 2, 1), ...trio(['d', 'e', 'f'], 3, 4),
    ...trio(['x2', 'x3', 'x4'], 4, 2), ...trio(['x5', 'x6', 'x7'], 5, 5), ...trio(['x8', 'x9', 'x10'], 6, 6),
  ], 1700, 30), us)!;
  assert.deepEqual(ex.teams.map((t) => [t.team, t.win, t.placement, t.towers]), [['s1', 1, 3, null], ['s3', 0, 4, null]]);
  assert.equal(ex.rows.filter((r) => r.team === 's1').length, 3);
});

test('an older schema is dropped and rebuilt', () => {
  const file = join(mkdtempSync(join(tmpdir(), 'dawgs-')), 'old.db');
  const old = new DatabaseSync(file);
  old.exec('CREATE TABLE stats (match_id TEXT); CREATE TABLE seen (match_id TEXT, qualifies INTEGER); INSERT INTO seen VALUES (\'NA1_9\', 0); PRAGMA user_version = 1;');
  old.close();
  const db = openDb(file);
  assert.equal(isSeen(db, 'NA1_9'), false); // re-synced from scratch
  saveMatch(db, 'NA1_1', extract(sr(['a', 'b', 'c', 'd', 'e']), us)); // new columns exist
  db.close();
});

test('stats aggregate per team game and per player, filtered by queue', () => {
  const db = openDb(':memory:');
  resetIfPlayersChanged(db, ['A#NA1']);
  saveMatch(db, 'NA1_1', extract(sr(['a', 'b', 'c', 'd', 'e']), us));
  saveMatch(db, 'NA1_2', extract(match([...['a', 'b', 'c', 'd', 'f'].map((x) => p(x, 200)), ...['x1', 'x2', 'x3', 'x4', 'x5'].map((x) => p(x, 100))], 450, 12), us));
  saveMatch(db, 'NA1_3', null);

  const all = stats(db, null);
  assert.equal(all.team.games, 2);
  assert.equal(all.team.wins, 1);
  assert.equal(all.team.towers, 9); // ARAM has no objectives, so only the SR game counts
  // Each five-player team points at its roster, so the page can find each lineup's streaks.
  assert.deepEqual(all.rosters, [['A#NA1', 'B#NA1', 'C#NA1', 'D#NA1', 'E#NA1'], ['A#NA1', 'B#NA1', 'C#NA1', 'D#NA1', 'F#NA1']]);
  assert.deepEqual(all.games.map((g) => g[3]), [0, 1]);
  const a = all.players.find((x) => x.player === 'A#NA1')!;
  assert.equal(a.games, 2);
  assert.equal(a.kp, 0.5); // (2+3)/10 team kills per game
  assert.equal(a.cspm, 12 * 2 * 60 / 3600);
  assert.equal(a.damage_share, 0.2); // equal stats on a five-player team
  assert.equal(a.tower_damage_avg, 1500);
  // NA1_1 won on blue (100); NA1_2 lost on red (200).
  assert.deepEqual(all.team.sides.map((s) => ({ ...s })), [{ side: '100', games: 1, wins: 1 }, { side: '200', games: 1, wins: 0 }]);
  const pair = (x: string, y: string) => all.pairs.find((r) => r.a === x && r.b === y);
  assert.deepEqual({ ...pair('A#NA1', 'B#NA1') }, { a: 'A#NA1', b: 'B#NA1', games: 2, wins: 1 });
  assert.deepEqual({ ...pair('A#NA1', 'E#NA1') }, { a: 'A#NA1', b: 'E#NA1', games: 1, wins: 1 });
  assert.equal(pair('E#NA1', 'F#NA1'), undefined);
  assert.equal(all.recent.length, 2);
  assert.equal(all.recent[0].players.length, 5);
  assert.equal(all.recent[0].players.filter((x) => x.mvp).length, 1); // one MVP a team
  assert.equal(all.recent[0].players[0].damage, undefined); // MVP inputs stay on the server
  assert.deepEqual(all.queues.map((q) => q.queue).sort(), [440, 450]);
  assert.equal(all.players.reduce((n, x) => n + (x.mvps as number), 0), 2); // one MVP a team game

  // Tilt: only Summoner's Rift games wait for a timeline; once read, every player of ours has a row.
  assert.deepEqual(timelineTodo(db, 10), ['NA1_1']);
  const lane = { samples: 13, allyNear: 4, enemyNear: 6, ganked: 2, gankKills: 1, top: null, mid: null, bot: null };
  saveTimeline(db, 'NA1_1', (pl) => ({
    tilt: pl === 'B#NA1' ? { score: 0.8, from: 12, to: 20, kills: 0, deaths: 5, assists: 1, gpmBefore: 400, gpmAfter: 150 } : null,
    jungle: pl === 'C#NA1' ? null : lane,
  }));
  assert.deepEqual(timelineTodo(db, 10), []);
  assert.deepEqual(tiltedIn(db, 'NA1_1').map((x) => [x.player, x.from_min, x.to_min]), [['B#NA1', 12, 20]]);
  const after = stats(db, null);
  const row = (id: string) => after.players.find((x) => x.player === id)!;
  assert.deepEqual([row('B#NA1').tilts, row('B#NA1').tilt_games, row('A#NA1').tilts, row('F#NA1').tilt_games], [1, 1, 0, 0]);
  const sr1 = after.recent.find((g) => g.id === 'NA1_1')!;
  assert.deepEqual(sr1.players.find((x) => x.player === 'B#NA1')!.tilt, { from: 12, to: 20, kills: 0, deaths: 5, assists: 1, gpmBefore: 400, gpmAfter: 150 });
  assert.equal(sr1.players.find((x) => x.player === 'A#NA1')!.tilt, null);
  // Jungle rows only where the timeline gave one; the fixture has no roles, so none count (the page groups by role).
  assert.equal(after.jungle.length, 0);
  assert.equal((db.prepare('SELECT COUNT(*) n FROM jungle').get() as { n: number }).n, 4);

  // The icon comes from the newest game in any mode, whatever the filter.
  const newer = match([p('a', 100, { profileIcon: 30 }), p('b', 100)], 420);
  newer.info.gameStartTimestamp += 1;
  saveMatch(db, 'NA1_4', extract(newer, us));
  assert.equal(stats(db, 440).players.find((x) => x.player === 'A#NA1')!.icon, 30);
  assert.equal(stats(db, 440).players.find((x) => x.player === 'B#NA1')!.icon, 29);

  assert.equal(stats(db, 450).team.games, 1);
  assert.equal(stats(db, 450).team.wins, 0);

  assert.equal(resetIfPlayersChanged(db, ['A#NA1', 'b#na1']), true); // a case-only edit re-syncs too
  assert.equal(resetIfPlayersChanged(db, ['b#na1', 'A#NA1']), false); // order doesn't matter
  assert.equal(resetIfPlayersChanged(db, ['B#NA1', 'A#NA1']), true);
  assert.equal(stats(db, null).team.games, 0);
});

test('champion duos and trios rank by win rate, whoever played them, from 3 games', () => {
  const db = openDb(':memory:');
  resetIfPlayersChanged(db, ['A#NA1']);
  const champs = (names: string[], win: boolean, n: number) => {
    const m = sr(['a', 'b', 'c', 'd', 'e']);
    m.metadata.matchId = `NA1_${n}`;
    m.info.participants.forEach((x, i) => { x.championName = names[i] ?? `X${i}`; x.win = x.teamId === 100 ? win : !win; });
    return m;
  };
  // Ahri + Garen win all 3 of theirs; Jinx + Lux + Zed win 2 of 3; Ahri + Garen + Lux only meet twice.
  saveMatch(db, 'NA1_1', extract(champs(['Ahri', 'Garen', 'Lux', 'Jinx', 'Zed'], true, 1), us));
  saveMatch(db, 'NA1_2', extract(champs(['Garen', 'Ahri', 'Jinx', 'Lux', 'Zed'], true, 2), us));
  saveMatch(db, 'NA1_3', extract(champs(['Ahri', 'Annie', 'Brand', 'Corki', 'Garen'], true, 3), us));
  saveMatch(db, 'NA1_4', extract(champs(['Lux', 'Jinx', 'Zed', 'Annie', 'Brand'], false, 4), us));
  const { champions } = stats(db, null);
  assert.deepEqual(champions.duos[0], { champions: ['Ahri', 'Garen'], games: 3, wins: 3 });
  assert.ok(champions.duos.every((d) => (d.games as number) >= 3));
  assert.deepEqual(champions.trios, [{ champions: ['Jinx', 'Lux', 'Zed'], games: 3, wins: 2 }]);
});

test('player trios, lineups with roles, single-game records and the game list', () => {
  const db = openDb(':memory:');
  resetIfPlayersChanged(db, ['A#NA1']);
  const ROLES = ['TOP', 'JUNGLE', 'MIDDLE', 'BOTTOM', 'UTILITY'];
  const game = (n: number, team: string[], win: boolean, swap = false, kills = 2) => {
    const m = sr(team);
    m.metadata.matchId = `NA1_${n}`;
    m.info.gameStartTimestamp += n;
    m.info.gameDuration = 1200 + n * 60;
    m.info.participants.forEach((x, i) => {
      x.win = x.teamId === 100 ? win : !win;
      x.teamPosition = ROLES[swap && i < 2 ? 1 - i : i % 5];
      if (x.puuid === 'a') x.kills = kills;
    });
    saveMatch(db, `NA1_${n}`, extract(m, us));
  };
  // a-e win 2 of 3 in fixed roles; once with a and b swapped (a different lineup); f subs in twice.
  game(1, ['a', 'b', 'c', 'd', 'e'], true);
  game(2, ['a', 'b', 'c', 'd', 'e'], true, false, 15);
  game(3, ['a', 'b', 'c', 'd', 'e'], false);
  game(4, ['a', 'b', 'c', 'd', 'e'], false, true);
  game(5, ['a', 'b', 'c', 'd', 'f'], true);
  const s = stats(db, null);
  assert.deepEqual({ ...s.trios[0] }, { a: 'A#NA1', b: 'B#NA1', c: 'C#NA1', games: 5, wins: 3 });
  assert.equal(s.lineups.length, 1);
  assert.equal(s.lineups[0].games, 3);
  assert.deepEqual(s.lineups[0].players.map((p) => p.role), ['TOP', 'JUNGLE', 'MIDDLE', 'BOTTOM', 'UTILITY']);
  assert.equal(s.records.kills!.player, 'A#NA1');
  assert.equal(s.records.kills!.value, 15);
  assert.equal(s.records.longest!.value, 1500);
  assert.equal(s.records.fastest!.value, -1260); // the quickest win, game 1
  assert.deepEqual(s.games.map((g) => g[2]), [1, 1, 0, 0, 1]);
});

test('LP: 5-stack ranked games are counted by when they ended, gains averaged per player per pass', () => {
  const db = openDb(':memory:');
  resetIfPlayersChanged(db, ['A#NA1']);
  const flex = sr(['a', 'b', 'c', 'd', 'e']); // queue 440, starts 1_700_000_000_000, 30 minutes long
  saveMatch(db, 'NA1_1', extract(flex, us));
  const end = 1_700_000_000_000 + 1800_000;
  assert.equal(stackedRanked(db, 'A#NA1', 440, end - 1, end), 1);
  assert.equal(stackedRanked(db, 'A#NA1', 710, end - 1, end), 0); // another ladder's games never count
  assert.equal(stackedRanked(db, 'A#NA1', 440, end, end + 1), 0); // ended before the window
  assert.equal(stackedRanked(db, 'F#NA1', 440, end - 1, end), 0);
  const now = Date.now();
  saveGain(db, 'A#NA1', 'RANKED_FLEX_SR', now - 1000, 20);
  saveGain(db, 'B#NA1', 'RANKED_FLEX_SR', now - 1000, 18);
  saveGain(db, 'A#NA1', 'RANKED_FLEX_SR', now, -15);
  saveGain(db, 'A#NA1', 'RANKED_FLEX_SR', now - 31 * 86_400_000, 99); // older than 30 days
  assert.deepEqual(stats(db, null).lp.map((r) => ({ ...r })), [{ at: now - 1000, gain: 19 }, { at: now, gain: -15 }]);
  resetIfPlayersChanged(db, ['B#NA1']);
  assert.equal(stats(db, null).lp.length, 0);
});

test('roles and counters: win rate per role, worst enemy champions overall, per lane and per player', () => {
  const db = openDb(':memory:');
  resetIfPlayersChanged(db, ['A#NA1']);
  const POS = ['TOP', 'JUNGLE', 'MIDDLE', 'BOTTOM', 'UTILITY'];
  // a to e play top to support against x1..x5 in the same order; `foes` names the enemy champions.
  const game = (n: number, win: boolean, foes: string[], swap = false) => {
    const m = sr(['a', 'b', 'c', 'd', 'e']);
    m.metadata.matchId = `NA1_${n}`;
    m.info.participants.forEach((x, i) => {
      x.teamPosition = POS[i % 5];
      x.win = x.teamId === 100 ? win : !win;
      if (x.teamId === 200) x.championName = foes[i % 5];
    });
    if (swap) [m.info.participants[0].teamPosition, m.info.participants[2].teamPosition] = ['MIDDLE', 'TOP']; // a and c swap lanes
    saveMatch(db, `NA1_${n}`, extract(m, us));
  };
  game(1, false, ['Darius', 'Lee', 'Zed', 'Jinx', 'Thresh']);
  game(2, false, ['Darius', 'Vi', 'Yasuo', 'Ashe', 'Leona']);
  game(3, true, ['Darius', 'Vi', 'Zed', 'Ashe', 'Thresh']);
  game(4, true, ['Garen', 'Vi', 'Zed', 'Jinx', 'Thresh'], true);
  const s = stats(db, null);
  const role = (p: string, r: string) => s.roles.find((x) => x.player === p && x.role === r);
  assert.deepEqual({ ...role('A#NA1', 'TOP') }, { player: 'A#NA1', role: 'TOP', games: 3, wins: 1 });
  assert.deepEqual({ ...role('A#NA1', 'MIDDLE') }, { player: 'A#NA1', role: 'MIDDLE', games: 1, wins: 1 });
  assert.equal(role('A#NA1', 'JUNGLE'), undefined);
  // Darius: 1 win in 3, the only champion under half with 3 games.
  assert.deepEqual(s.counters.team.map((r) => ({ ...r })), [{ k: '', champion: 'Darius', games: 3, wins: 1 }]);
  // Top lane: Darius 1/3. Zed is 2/3 at mid (a beat him once there), so not a counter.
  assert.deepEqual(s.counters.roles.filter((r) => r.k === 'TOP').map((r) => r.champion), ['Darius']);
  assert.equal(s.counters.roles.some((r) => r.champion === 'Zed'), false);
  // Per player: only the lane opponent counts, so A's Darius games are 3 and C never faced him.
  assert.deepEqual(s.counters.players.filter((r) => r.k === 'A#NA1').map((r) => ({ ...r })), [{ k: 'A#NA1', champion: 'Darius', games: 3, wins: 1 }]);
  assert.equal(s.counters.players.some((r) => r.k === 'C#NA1' && r.champion === 'Darius'), false);
  // ARAM has no roles.
  saveMatch(db, 'NA1_9', extract(match([...['a', 'b', 'c', 'd', 'e'].map((x) => p(x, 100, { teamPosition: '' })), ...['x1', 'x2'].map((x) => p(x, 200))], 450, 12), us));
  assert.equal(stats(db, 450).roles.length, 0);
});

test('counters weigh games played, and Arena lobbies are not counters', () => {
  const db = openDb(':memory:');
  resetIfPlayersChanged(db, ['A#NA1']);
  // One named enemy a game; the other four are new each game, so they never reach 3 games.
  const game = (n: number, win: boolean, foe: string) => {
    const m = sr(['a', 'b', 'c', 'd', 'e']);
    m.metadata.matchId = `NA1_${n}`;
    m.info.participants.forEach((x, i) => {
      x.win = x.teamId === 100 ? win : !win;
      if (x.teamId === 200) x.championName = i === 5 ? foe : `F${n}_${i}`;
    });
    saveMatch(db, `NA1_${n}`, extract(m, us));
  };
  // Darius: 0 wins in 3. Garen: 2 wins in 10, the surer counter, so it ranks worst.
  for (let n = 1; n <= 3; n++) game(n, false, 'Darius');
  for (let n = 4; n <= 13; n++) game(n, n <= 5, 'Garen');
  // Three Arena losses with Zed somewhere in the lobby.
  const duo = (ids: string[], sub: number, placement: number) => ids.map((x) => p(x, 0, { playerSubteamId: sub, placement }));
  for (let n = 20; n < 23; n++) {
    const m = match([...duo(['a', 'b'], 1, 8), ...duo(['x1', 'x2'], 2, 1), ...duo(['x3', 'x4'], 3, 2), ...duo(['x5', 'x6'], 4, 3)], 1700, 30);
    m.info.participants.forEach((x) => { if (x.puuid !== 'a' && x.puuid !== 'b') x.championName = x.puuid === 'x5' ? 'Zed' : `A${n}${x.puuid}`; });
    saveMatch(db, `NA1_${n}`, extract(m, us));
  }
  assert.equal(stats(db, 1700).team.games, 3);
  assert.deepEqual(stats(db, null).counters.team.map((r) => r.champion), ['Garen', 'Darius']);
  assert.equal(stats(db, 1700).counters.team.length, 0);
});

test('a schema bump from version 3 keeps the LP history and re-syncs the matches', () => {
  const file = join(mkdtempSync(join(tmpdir(), 'dawgs-')), 'v3.db');
  const old = new DatabaseSync(file);
  old.exec(`CREATE TABLE state (key TEXT PRIMARY KEY, value TEXT NOT NULL); CREATE TABLE seen (match_id TEXT PRIMARY KEY, qualifies INTEGER NOT NULL);
    CREATE TABLE lp (player TEXT NOT NULL, queue_type TEXT NOT NULL, at INTEGER NOT NULL, gain INTEGER NOT NULL);
    INSERT INTO state VALUES ('cursor', '123'), ('players', 'A#NA1'); INSERT INTO seen VALUES ('NA1_9', 1);
    INSERT INTO lp VALUES ('A#NA1', 'RANKED_FLEX_SR', ${Date.now()}, 20); PRAGMA user_version = 3;`);
  old.close();
  const db = openDb(file);
  assert.equal(isSeen(db, 'NA1_9'), false);
  assert.equal(stats(db, null).lp.length, 1);
  assert.equal(resetIfPlayersChanged(db, ['A#NA1']), false); // same list: no wipe
  assert.equal(stats(db, null).lp.length, 1);
  assert.equal(db.prepare("SELECT 1 FROM state WHERE key = 'cursor'").get(), undefined);
  db.close();
});

test('jungle presence adds up per player and role, with wins when out-pressured', () => {
  const db = openDb(':memory:');
  const roles = ['TOP', 'JUNGLE', 'MIDDLE', 'BOTTOM', 'UTILITY'];
  const game = (id: string, win: boolean) => {
    const m = match([...['a', 'b', 'c', 'd', 'e'].map((x, i) => p(x, 100, { teamPosition: roles[i], win })), ...['x1', 'x2', 'x3', 'x4', 'x5'].map((x) => p(x, 200))]);
    m.metadata.matchId = id;
    saveMatch(db, id, extract(m, us));
  };
  game('NA1_1', true);
  game('NA1_2', false);
  const lane = (enemyNear: number) => ({ samples: 12, allyNear: 3, enemyNear, ganked: 1, gankKills: 2, top: null, mid: null, bot: null });
  // Their jungler out-pressures top only in the loss.
  saveTimeline(db, 'NA1_1', (pl) => ({ tilt: null, jungle: pl === 'B#NA1' ? { ...lane(0), top: 5, mid: 2, bot: 4, ganked: null } : lane(1) }));
  saveTimeline(db, 'NA1_2', (pl) => ({ tilt: null, jungle: pl === 'B#NA1' ? { ...lane(0), top: 1, mid: 6, bot: 4, ganked: null } : lane(5) }));
  const rows = stats(db, null).jungle;
  const top = { ...rows.find((r) => r.role === 'TOP')! };
  assert.deepEqual(top, { player: 'A#NA1', role: 'TOP', games: 2, wins: 1, samples: 24, ally_near: 6, enemy_near: 6, ganked: 2, gank_kills: 4,
    top: null, mid: null, bot: null, pressed: 1, pressed_wins: 0 });
  const jg = rows.find((r) => r.role === 'JUNGLE')!;
  assert.deepEqual([jg.top, jg.mid, jg.bot], [6, 8, 8]);
  assert.equal(stats(db, 450).jungle.length, 0); // filtered by mode like everything else
});

test('a timeline read before flow existed is read again; flow and deaths come back by mode', () => {
  const db = openDb(':memory:');
  saveMatch(db, 'NA1_1', extract(sr(['a', 'b', 'c', 'd', 'e']), us));
  // Read before flow existed: tilt rows only.
  db.prepare("INSERT INTO tilt (match_id, player, score) VALUES ('NA1_1', 'A#NA1', 0)").run();
  assert.deepEqual(timelineTodo(db, 10), ['NA1_1']);
  const gold = Array.from({ length: 20 }, (_, m) => m * 300); // +4,500 at 15:00
  saveTimeline(db, 'NA1_1', () => ({ tilt: null, jungle: null }), {
    gold, firsts: { blood: 1, tower: 0, dragon: 1, grubs: null, herald: null, baron: null },
    deaths: [{ player: 'A#NA1', at: 300, x: 100, y: 14800 }, { player: 'A#NA1', at: 1600, x: 14000, y: 200 }],
  });
  assert.deepEqual(timelineTodo(db, 10), []);
  const { flow } = stats(db, null);
  assert.deepEqual(flow.at15, { n: 1, avg: 4500 });
  assert.deepEqual(flow.throw, { n: 1, wins: 1 }); // ahead and won: not a throw
  assert.deepEqual(flow.firsts.find((f) => f.key === 'dragon'), { key: 'dragon', n: 1, took: 1, tookWins: 1, otherWins: 0 });
  // Deaths binned: top left early, bottom right late.
  assert.deepEqual(deathMap(db, null).bins.sort(), [['A#NA1', 0, 39, 0, 1], ['A#NA1', 37, 0, 2, 1]]);
  assert.deepEqual(deathMap(db, 450).bins, []);
  assert.equal(stats(db, null).form['A#NA1'].length, 1);
});

test('red-side deaths stored turned 180° are mirrored once, never twice', () => {
  const path = join(mkdtempSync(join(tmpdir(), 'dawgs-')), 'dawgs.db');
  let db = openDb(path);
  // Our five on red (200), blue all strangers; one death as the old code stored it, one blue-side game left alone.
  const m = match([...['x1', 'x2', 'x3', 'x4', 'x5'].map((x) => p(x, 100)), ...['a', 'b', 'c', 'd', 'e'].map((x) => p(x, 200))]);
  saveMatch(db, 'NA1_1', extract(m, us));
  saveMatch(db, 'NA1_2', extract(sr(['a', 'b', 'c', 'd', 'e']), us));
  const death = (id: string) => saveTimeline(db, id, () => ({ tilt: null, jungle: null }), {
    gold: [0], firsts: { blood: null, tower: null, dragon: null, grubs: null, herald: null, baron: null },
    deaths: [{ player: 'A#NA1', at: 60, x: 1000, y: 3000 }],
  });
  death('NA1_1');
  death('NA1_2');
  db.prepare("DELETE FROM settings WHERE key = 'deaths_mirrored'").run(); // as before the fix
  db.close();
  const xy = () => db.prepare('SELECT match_id, x, y FROM deaths ORDER BY match_id').all().map((r) => ({ ...r }));
  db = openDb(path);
  assert.deepEqual(xy(), [{ match_id: 'NA1_1', x: 3000, y: 1000 }, { match_id: 'NA1_2', x: 1000, y: 3000 }]);
  db.close();
  db = openDb(path); // a restart doesn't swap again
  assert.deepEqual(xy(), [{ match_id: 'NA1_1', x: 3000, y: 1000 }, { match_id: 'NA1_2', x: 1000, y: 3000 }]);
  db.close();
});
