import { test } from 'node:test';
import assert from 'node:assert/strict';
import { gameEmbeds } from '../src/discord.ts';
import { mvpOf, mvpScore, roleNorms, type Extracted, type StatRow } from '../src/extract.ts';

// [kills, deaths, assists], then any other stats; the rest default to an even split.
const row = (player: string, champion: string, [kills, deaths, assists]: number[], more: Partial<StatRow> = {}): StatRow => ({
  player, team: '100', champion, role: null, icon: 0, kills, deaths, assists, damage: 20000, gold: 10000, cs: 150, vision: 25,
  taken: 20000, objDamage: 5000, towerDamage: 2000, wardsPlaced: 10, wardsKilled: 2, controlWards: 2, ...more,
});
const game = (rows: StatRow[], extra: Partial<Extracted> = {}) => ({
  queueId: 440, mapId: 11, start: 1_800_000_000_000, duration: 1925, foes: [], rows,
  teams: [{ team: '100', win: 1, placement: null, kills: 20, deaths: 12, assists: 30, damage: 0, gold: 0, towers: 9, dragons: 3, barons: 1 }],
  ...extra,
}) as Extracted;

test('a game embed names the result, mode, MVP and most deaths', () => {
  const ex = game([
    row('Kaj#NA1', 'Ahri', [8, 1, 6], { damage: 35000 }),
    row('Mr_Feeder#NA1', 'Yasuo', [2, 9, 1]),
    row('Rex#NA1', 'Thresh', [0, 2, 20], { cs: 30 }),
  ]);
  const [e] = gameEmbeds(ex);
  assert.equal(e.title, 'Victory · Ranked Flex');
  assert.equal(e.color, 0x3ba55d);
  assert.match(e.description, /\*\*Kaj\*\* Ahri 8\/1\/6/);
  assert.match(e.description, /Mr\\_Feeder/); // markdown escaped
  assert.deepEqual(e.fields.map((f) => f.value), ['Kaj, Ahri 8/1/6', 'Mr\\_Feeder, 9']);
  assert.equal(e.footer.text, '32:05 · team 20/12/30');
  assert.equal(e.timestamp, new Date(1_800_000_000_000 + 1925_000).toISOString());
});

test('a tilted player gets a line with when and how it went', () => {
  const ex = game([row('Kaj#NA1', 'Ahri', [8, 1, 6]), row('Rex#NA1', 'Thresh', [0, 7, 2])]);
  const [e] = gameEmbeds(ex, [{ player: 'Rex#NA1', from_min: 14, to_min: 22, kills: 0, deaths: 5, assists: 0 }]);
  assert.deepEqual(e.fields.at(-1), { name: 'Tilted', value: 'Rex from 14:00, 0/5/0 for 8 min', inline: false });
  assert.ok(!gameEmbeds(ex)[0].fields.some((f) => f.name === 'Tilted'));
});

test('MVP weighs the whole game, not KDA alone', () => {
  // A deathless support has the best KDA by far, but the carry leads damage, towers, objectives and CS.
  const carry = row('Carry#NA1', 'Jinx', [12, 3, 10], { damage: 45000, towerDamage: 9000, objDamage: 15000, cs: 280, vision: 15 });
  const support = row('Sup#NA1', 'Lulu', [0, 0, 14], { damage: 8000, towerDamage: 300, objDamage: 1000, cs: 30, vision: 80 });
  const team = [carry, support, row('A#NA1', 'Garen', [4, 5, 6]), row('B#NA1', 'Vi', [3, 4, 9]), row('C#NA1', 'Annie', [5, 4, 7])];
  assert.ok(mvpScore(carry, team) > mvpScore(support, team));
  // Shares sum to 1 across the team in every weighted stat, so the scores do too.
  assert.ok(Math.abs(team.reduce((s, r) => s + mvpScore(r, team), 0) - 1) < 1e-9);
  // A tank who soaked most of the damage and led objectives beats an even teammate with the same KDA.
  const tank = row('Tank#NA1', 'Ornn', [3, 4, 9], { taken: 60000, objDamage: 20000 });
  const even = [row('A#NA1', 'Garen', [3, 4, 9]), tank, row('C#NA1', 'Annie', [3, 4, 9])];
  assert.ok(mvpScore(tank, even) > mvpScore(even[0], even));
});

test('MVP counts tower damage once: objective damage already holds it', () => {
  // Equal in all else: one hit 4,000 into towers, the other 4,000 into dragons. Riot puts both in objective damage.
  const towers = row('T#NA1', 'Jinx', [3, 3, 3], { towerDamage: 4000, objDamage: 4000 });
  const dragons = row('D#NA1', 'Vi', [3, 3, 3], { towerDamage: 0, objDamage: 4000 });
  assert.ok(Math.abs(mvpScore(towers, [towers, dragons]) - mvpScore(dragons, [towers, dragons])) < 1e-9);
});

test('MVP is fair across roles: the player furthest above their usual role score wins', () => {
  // The jungler always takes the objectives, so their raw score is higher every game.
  const game = (jgDamage: number, midDamage: number) => [
    row('J#NA1', 'Vi', [3, 3, 3], { role: 'JUNGLE', objDamage: 20000, towerDamage: 0, damage: jgDamage }),
    row('M#NA1', 'Ahri', [3, 3, 3], { role: 'MIDDLE', objDamage: 2000, towerDamage: 0, damage: midDamage }),
  ];
  const usual = [game(20000, 20000), game(20000, 20000)];
  const big = game(15000, 30000); // the mid's best game, the jungler's worst
  assert.equal(mvpOf(big).player, 'J#NA1'); // raw: the jungler's objectives still win
  assert.equal(mvpOf(big, roleNorms([...usual, big])).player, 'M#NA1');
  assert.equal(mvpOf(usual[0], roleNorms(usual)).player, 'J#NA1'); // even game: a tie, first listed
  // No roles (ARAM, Arena): the raw score.
  const aram = big.map((r) => ({ ...r, role: null }));
  assert.equal(mvpOf(aram, roleNorms([...usual, big])).player, 'J#NA1');
});

test('arena shows the placement', () => {
  const ex = game([{ ...row('A#NA1', 'Ahri', [0, 0, 0]), team: 's1' }], {
    queueId: 1700, mapId: 30, start: 0, duration: 900,
    teams: [{ team: 's1', win: 0, placement: 5, kills: 0, deaths: 0, assists: 0, damage: 0, gold: 0, towers: null, dragons: null, barons: null }],
  });
  const [e] = gameEmbeds(ex);
  assert.equal(e.title, '#5 place · Arena');
  assert.equal(e.fields.length, 1); // nobody died: no "most deaths"
});
