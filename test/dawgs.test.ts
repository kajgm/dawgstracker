import { test } from 'node:test';
import assert from 'node:assert/strict';
import { extract, type Match, type Participant } from '../src/extract.ts';
import { openDb, resetIfPlayersChanged, saveMatch, stats } from '../src/db.ts';

const us = new Map(['a', 'b', 'c', 'd', 'e', 'f'].map((p) => [p, `${p.toUpperCase()}#NA1`]));

const p = (puuid: string, teamId: number, extra: Partial<Participant> = {}): Participant => ({
  puuid, teamId, win: teamId === 100, championName: 'Ahri', kills: 2, deaths: 1, assists: 3,
  totalDamageDealtToChampions: 1000, goldEarned: 500, totalMinionsKilled: 10, neutralMinionsKilled: 2, visionScore: 5,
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

test('arena counts each all-listed duo, top 4 is a win', () => {
  const duo = (a: string, b: string, sub: number, placement: number) =>
    [a, b].map((x) => p(x, 0, { playerSubteamId: sub, placement }));
  const ex = extract(match([...duo('a', 'b', 1, 2), ...duo('c', 'x1', 2, 1), ...duo('d', 'e', 3, 6)], 1700, 30), us)!;
  assert.deepEqual(ex.teams.map((t) => [t.team, t.win, t.placement, t.towers]), [['s1', 1, 2, null], ['s3', 0, 6, null]]);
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
  const a = all.players.find((x) => x.player === 'A#NA1')!;
  assert.equal(a.games, 2);
  assert.equal(a.kp, 0.5); // (2+3)/10 team kills per game
  assert.equal(a.cspm, 12 * 2 * 60 / 3600);
  assert.equal(all.recent.length, 2);
  assert.equal(all.recent[0].players.length, 5);
  assert.deepEqual(all.queues.map((q) => q.queue).sort(), [440, 450]);

  assert.equal(stats(db, 450).team.games, 1);
  assert.equal(stats(db, 450).team.wins, 0);

  assert.equal(resetIfPlayersChanged(db, ['B#NA1', 'A#NA1']), true);
  assert.equal(stats(db, null).team.games, 0);
});
